<script setup lang="ts">
/**
 * Member detail page — replaces the old modal. Follows Paper design 33:
 * sticky sub-header (breadcrumb + prev/next + primary actions), a hero
 * card with avatar + standing + big owing amount on the right, and a
 * two-column body (payments table + communications/notes rail).
 *
 * The tabs land on Payments; Communications / Notes / Settings ship as
 * empty states until their backend briefs land.
 *
 * BEM block: `member-detail`.
 */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  members as membersApi,
  media as mediaApi,
  communications as communicationsApi,
  customFacets as customFacetsApi,
  ApiError,
  type RosterMember,
  type MemberRole,
  type MembershipStatus,
  type MembershipTierListItem,
  type PlayingLevel,
  type PositionGroup,
  type PreferredPosition,
  type UpdateMemberPatch,
  type UpdateMemberErrorCode,
  type MemberCommunication,
  type NoteType,
  type MemberPaymentRow,
  type MembershipSnapshot,
  type CustomFacet,
  type FacetValueInput,
} from '@torny/api-client'
import { useClubStore } from '@/stores/club'
import { useAuthStore } from '@/stores/auth'
import { useToast } from '@/composables/useToast'
import CrmModal from '@/components/modals/CrmModal.vue'
import CrmSpinner from '@/components/CrmSpinner.vue'
import LogNoteModal from '@/components/modals/LogNoteModal.vue'
import SendEmailModal from '@/components/modals/SendEmailModal.vue'
import CommunicationThreadView from '@/components/CommunicationThreadView.vue'
import RecordPaymentModal from '@/components/modals/RecordPaymentModal.vue'
import TornyDatePicker from '@/components/TornyDatePicker.vue'
import CrmSkeleton from '@/components/CrmSkeleton.vue'
import CrmEmptyState from '@/components/CrmEmptyState.vue'
import { RichTextEditor } from '@torny/content-blocks'
import { sanitizeEmailHtml } from '@/utils/sanitizeHtml'

/** TipTap emits `<p></p>` for an empty editor, so a trim-length check
 *  on the raw HTML always passes. Strip tags before measuring so the
 *  Save button on inline note-edit only enables once there's real text. */
function isBlankNoteHtml(html: string): boolean {
  return html.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').trim().length === 0
}

/** Historical notes are plain text (newlines, no tags); new notes are
 *  HTML from TipTap. Detect which shape we have and render accordingly
 *  — HTML passes through as-is, plain text gets HTML-escaped + nl2br so
 *  stray `<` / `&` never render as markup. */
function noteBodyHtml(raw: string | null | undefined): string {
  if (!raw) return ''
  if (/<\/(p|div|br|strong|em|ul|ol|li|a|h2|h3|u|span)\b/i.test(raw)) return raw
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\n/g, '<br>')
}

const route = useRoute()
const router = useRouter()
const clubStore = useClubStore()
const authStore = useAuthStore()
const toast = useToast()

type Tab = 'payments' | 'communications' | 'notes'
const TAB_KEYS: readonly Tab[] = ['payments', 'communications', 'notes'] as const
const DEFAULT_TAB: Tab = 'payments'
type StandingTone = 'paid' | 'due' | 'overdue' | 'waived' | 'partial' | 'invited' | 'lapsed' | 'prospect' | 'visitor' | 'none'
interface Standing { tone: StandingTone; label: string; sub: string }

const memberId = computed(() => Number(route.params.id ?? 0))

// ── Data ─────────────────────────────────────────────────────────
const roster = ref<RosterMember[]>([])
const rosterLoading = ref(false)
const rosterError = ref<string | null>(null)

/** Derived from the URL — /crm/members/:id/communications swaps to the
 *  Communications tab; /crm/members/:id lands on the default tab. The
 *  tab segment is validated against the TABS enum; anything else falls
 *  through to the default. Setting this ref pushes a new URL so the tab
 *  is bookmarkable + back-button friendly (brief 101 §4.2). */
const activeTab = computed<Tab>({
  get() {
    const raw = route.params.tab
    const str = Array.isArray(raw) ? raw[0] : raw
    if (!str) return DEFAULT_TAB
    return (TAB_KEYS as readonly string[]).includes(str) ? (str as Tab) : DEFAULT_TAB
  },
  set(next) {
    if (next === activeTab.value) return
    void router.push({
      name: 'member-detail',
      params: {
        id: String(memberId.value),
        tab: next === DEFAULT_TAB ? '' : next,
        commId: '',
      },
    })
  },
})

const member = computed<RosterMember | null>(() => {
  const id = memberId.value
  if (!id) return null
  return roster.value.find((m) => m.user_id === id) ?? null
})

const memberIndex = computed(() =>
  member.value ? roster.value.findIndex((m) => m.user_id === member.value!.user_id) : -1,
)
const prevMember = computed<RosterMember | null>(() => {
  if (memberIndex.value <= 0) return null
  return roster.value[memberIndex.value - 1] ?? null
})
const nextMember = computed<RosterMember | null>(() => {
  if (memberIndex.value < 0 || memberIndex.value >= roster.value.length - 1) return null
  return roster.value[memberIndex.value + 1] ?? null
})

/**
 * Loads the full roster so we can find the current member and compute
 * prev/next neighbours for keyboard nav. Pages through at the backend's
 * cap (200/page) because there's no single-member GET endpoint today —
 * clubs past 200 members would otherwise 404 the detail view for
 * anyone past position 200 (brief-143 pagination doesn't apply here;
 * this view is independent of the Members list's pager).
 *
 * For a 1000-member club this is ~5 round-trips on mount. Not ideal;
 * a dedicated `GET /clubs/:cid/members/:userId` endpoint would collapse
 * it to one call. Flagged for a future backend brief.
 */
async function loadRoster() {
  const cid = clubStore.current?.id
  if (cid == null) return
  rosterLoading.value = true
  rosterError.value = null
  try {
    const PAGE = 200
    const SAFETY_CAP = 50 // Hard upper bound of 10k members before we bail
    const acc: RosterMember[] = []
    let page = 1
    while (page <= SAFETY_CAP) {
      const res = await membersApi.listRoster(cid, {
        page,
        limit: PAGE,
        include_invites: false,
      })
      acc.push(...res.members)
      if (!res.pagination.has_next_page) break
      page++
    }
    roster.value = acc
  } catch (err) {
    rosterError.value = err instanceof Error ? err.message : 'Failed to load member'
  } finally {
    rosterLoading.value = false
  }
}

onMounted(loadRoster)
watch(() => clubStore.current?.id, loadRoster)

// ── Communications feed (notes + email history) ───────────────────
// Backend writes one row per note (POST .../communications) and one per
// successful email send (bulk-email handler side-effect), so this feed
// backs both the Notes and Communications tabs — just filtered.
const comms = ref<MemberCommunication[]>([])
const commsLoading = ref(false)
const commsError = ref<string | null>(null)

async function loadComms() {
  const cid = clubStore.current?.id
  const uid = memberId.value
  if (cid == null || !uid) {
    comms.value = []
    return
  }
  commsLoading.value = true
  commsError.value = null
  try {
    const res = await communicationsApi.listForMember(cid, uid, { limit: 100 })
    comms.value = res.communications
  } catch (err) {
    commsError.value = err instanceof Error ? err.message : 'Could not load communications.'
    comms.value = []
  } finally {
    commsLoading.value = false
  }
}

onMounted(loadComms)
watch(() => clubStore.current?.id, loadComms)
watch(memberId, loadComms)

const notesFeed = computed(() =>
  comms.value.filter((c) => c.channel === 'note'),
)
/** Combined email feed — outbound sends (brief 68/69) + inbound replies
 *  (brief 100). Rendered together so the admin sees the full conversation
 *  on the member's record without hopping between tabs. */
const emailsFeed = computed(() =>
  comms.value.filter((c) => c.channel === 'email' || c.channel === 'email_inbound'),
)

// ── Inbox grouping + filters (Paper 33a) ─────────────────────────

/** Visible inbox row — one per thread. Backend row metadata is folded
 *  into aggregates the Gmail-style list needs. */
interface InboxRow {
  /** Thread key — `thread_id` when backend provided it, else the
   *  message_id or communication_id of the standalone message. */
  key: string
  /** The latest message in the thread — this is what we open on click,
   *  and the row's subject/time/sender are derived from it. */
  latest: MemberCommunication
  /** Count of messages in the thread. 1 for standalone. */
  count: number
  /** True when the thread has at least one inbound message we haven't
   *  rendered as "opened". Backend doesn't track read-state yet; for
   *  now we treat recent inbound (<= 48h) as unread. */
  unread: boolean
  /** True when the member (or an unmatched external sender) contributed
   *  at least one message to the thread. Drives the "From <member>" filter. */
  hasInbound: boolean
  /** True when the club contributed at least one message to the thread. */
  hasOutbound: boolean
  /** Latest timestamp for sorting — received_at on inbound, sent_at on
   *  outbound, falling back to occurred_at. */
  latestAt: number
}

/** Stable thread key — falls back through thread_id → message_id → the
 *  row's own communication_id, so pre-feature rows still show up as
 *  single-message threads. */
function threadKeyFor(c: MemberCommunication): string {
  return c.thread_id ?? c.message_id ?? `c:${c.communication_id}`
}

function rowTimestamp(c: MemberCommunication): number {
  const iso = (c.channel === 'email_inbound' ? c.received_at ?? null : null) ?? c.occurred_at ?? c.sent_at
  if (!iso) return 0
  const t = new Date(iso).getTime()
  return Number.isNaN(t) ? 0 : t
}

const UNREAD_WINDOW_MS = 48 * 60 * 60 * 1000

/** Group `emailsFeed` by thread, pick the latest message per group as
 *  the row anchor. Threads sort newest-first by their latest timestamp. */
const inboxRows = computed<InboxRow[]>(() => {
  const groups = new Map<string, InboxRow>()
  for (const c of emailsFeed.value) {
    const key = threadKeyFor(c)
    const ts = rowTimestamp(c)
    const isInbound = c.channel === 'email_inbound'
    const existing = groups.get(key)
    if (!existing) {
      groups.set(key, {
        key,
        latest: c,
        count: 1,
        unread: isInbound && Date.now() - ts < UNREAD_WINDOW_MS,
        hasInbound: isInbound,
        hasOutbound: !isInbound,
        latestAt: ts,
      })
      continue
    }
    existing.count += 1
    existing.hasInbound ||= isInbound
    existing.hasOutbound ||= !isInbound
    existing.unread ||= isInbound && Date.now() - ts < UNREAD_WINDOW_MS
    if (ts > existing.latestAt) {
      existing.latest = c
      existing.latestAt = ts
    }
  }
  return Array.from(groups.values()).sort((a, b) => b.latestAt - a.latestAt)
})

type InboxFilter = 'all' | 'unread' | 'from-member' | 'from-club'
const inboxFilter = ref<InboxFilter>('all')
const inboxSearch = ref('')

const inboxCounts = computed(() => {
  const rows = inboxRows.value
  return {
    all: rows.length,
    unread: rows.filter((r) => r.unread).length,
    fromMember: rows.filter((r) => r.hasInbound).length,
    fromClub: rows.filter((r) => r.hasOutbound && !r.hasInbound).length,
  }
})

const visibleInboxRows = computed<InboxRow[]>(() => {
  const q = inboxSearch.value.trim().toLowerCase()
  return inboxRows.value.filter((r) => {
    if (inboxFilter.value === 'unread' && !r.unread) return false
    if (inboxFilter.value === 'from-member' && !r.hasInbound) return false
    if (inboxFilter.value === 'from-club' && !(r.hasOutbound && !r.hasInbound)) return false
    if (q) {
      const subject = (r.latest.subject ?? '').toLowerCase()
      const preview = inboxPreview(r.latest).toLowerCase()
      const sender = inboxSenderName(r).toLowerCase()
      if (!subject.includes(q) && !preview.includes(q) && !sender.includes(q)) return false
    }
    return true
  })
})

/** Strip HTML tags + collapse whitespace so previews render as a single
 *  clean line. Trims to ~160 chars so long paragraphs don't blow out the
 *  grid. */
function inboxPreview(c: MemberCommunication): string {
  const raw = c.body?.trim() || ''
  if (raw) return raw.replace(/\s+/g, ' ').slice(0, 180)
  const html = c.body_html?.trim() || ''
  if (!html) return ''
  const stripped = html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim()
  return stripped.slice(0, 180)
}

/** The display name for a row — matches the Paper 33a "Ruth, you"
 *  pattern when both sides contributed, otherwise just the latest
 *  message's sender. */
function inboxSenderName(r: InboxRow): string {
  if (r.hasInbound && r.hasOutbound) {
    const inboundName = r.latest.channel === 'email_inbound'
      ? r.latest.from_name || r.latest.from_email || member.value?.name || member.value?.email || ''
      : member.value?.name || ''
    return inboundName ? `${inboundName.split(/\s+/)[0]}, you` : 'You'
  }
  if (r.latest.channel === 'email_inbound') {
    return r.latest.from_name || r.latest.from_email || member.value?.name || member.value?.email || 'Unknown sender'
  }
  return r.latest.sent_by_name || 'Club'
}

function inboxSenderInitials(r: InboxRow): string {
  const name = r.latest.channel === 'email_inbound'
    ? r.latest.from_name || r.latest.from_email || member.value?.name || member.value?.email || '?'
    : r.latest.sent_by_name || 'Nev'
  return name
    .split(/\s+/)
    .map((p) => p[0] ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase() || '?'
}

const INBOX_DAY_FMT = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' })
const INBOX_TIME_FMT = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

/** Today → `13:52`. Otherwise `24 Oct`. Matches Gmail's compact slot. */
function inboxTime(r: InboxRow): string {
  if (!r.latestAt) return ''
  const d = new Date(r.latestAt)
  const now = new Date()
  const isToday = d.toDateString() === now.toDateString()
  return isToday ? INBOX_TIME_FMT.format(d) : INBOX_DAY_FMT.format(d)
}

/** Brief 101 — the Communications tab flips to the inline thread view
 *  when the admin clicks any email row. Derived from the URL
 *  (`/crm/members/:id/communications/:commId`) so the "new email"
 *  notification can deep-link straight into a thread. `null` = show
 *  the list. */
const expandedThreadCommId = computed<number | null>(() => {
  if (activeTab.value !== 'communications') return null
  const raw = route.params.commId
  const value = Array.isArray(raw) ? raw[0] : raw
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : null
})
function openThread(c: MemberCommunication) {
  if (c.channel !== 'email' && c.channel !== 'email_inbound') return
  void router.push({
    name: 'member-detail',
    params: {
      id: String(memberId.value),
      tab: 'communications',
      commId: String(c.communication_id),
    },
  })
}
function closeThread() {
  void router.push({
    name: 'member-detail',
    params: {
      id: String(memberId.value),
      tab: 'communications',
      commId: '',
    },
  })
  // Refresh the timeline so any reply we just sent is reflected.
  void loadComms()
}

function senderInitials(name: string | null | undefined): string {
  if (!name) return '—'
  const parts = name.trim().split(/\s+/).slice(0, 2)
  return parts.map((p) => p[0]?.toUpperCase() ?? '').join('') || '—'
}

// ── Notes filter + date formatting ────────────────────────────────
type NoteFilter = 'all' | NoteType
const NOTE_TYPE_FILTERS: { value: NoteType; label: string }[] = [
  { value: 'call',          label: 'Calls' },
  { value: 'meeting',       label: 'Meetings' },
  { value: 'visit',         label: 'Visits' },
  { value: 'text_whatsapp', label: 'Text / WA' },
  { value: 'general',       label: 'General' },
]
const noteFilter = ref<NoteFilter>('all')
const filteredNotes = computed(() => {
  if (noteFilter.value === 'all') return notesFeed.value
  return notesFeed.value.filter((c) => c.note_type === noteFilter.value)
})
const noteCounts = computed(() => {
  const base: Record<string, number> = { all: notesFeed.value.length }
  for (const t of NOTE_TYPE_FILTERS) {
    base[t.value] = notesFeed.value.filter((c) => c.note_type === t.value).length
  }
  return base as { all: number } & Record<NoteType, number>
})

const NOTE_DAY_FMT = new Intl.DateTimeFormat('en-NZ', { day: '2-digit', month: 'short' })
function noteDateDay(c: MemberCommunication): string {
  const iso = c.occurred_at ?? c.sent_at
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : NOTE_DAY_FMT.format(d)
}
function noteDateRel(c: MemberCommunication): string {
  const iso = c.occurred_at ?? c.sent_at
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  if (sameDay) return 'today'
  const diffDays = Math.floor((now.getTime() - d.getTime()) / 86400000)
  if (diffDays === 1) return 'yesterday'
  if (diffDays > 1 && diffDays < 7) return `${diffDays}d ago`
  if (diffDays >= 7 && diffDays < 30) return `${Math.floor(diffDays / 7)}w ago`
  return String(d.getFullYear())
}

const NOTE_TYPE_LABEL: Record<NoteType, string> = {
  call: 'Call',
  meeting: 'Meeting',
  visit: 'Visit',
  text_whatsapp: 'Text / WhatsApp',
  general: 'General',
}
function noteTypeLabel(t: NoteType | null): string {
  return t ? NOTE_TYPE_LABEL[t] : 'General'
}

const COMMS_TIME_FMT = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric', minute: '2-digit',
})
function commsTime(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : COMMS_TIME_FMT.format(d)
}

// Row-level edit / delete for notes. Admin or the original author.
const editingNoteId = ref<number | null>(null)
const editNoteBody = ref('')
const editNoteSaving = ref(false)
function startEditNote(c: MemberCommunication) {
  editingNoteId.value = c.communication_id
  editNoteBody.value = c.body ?? ''
}
function cancelEditNote() {
  editingNoteId.value = null
  editNoteBody.value = ''
}
async function saveEditNote(c: MemberCommunication) {
  const cid = clubStore.current?.id
  const uid = memberId.value
  if (cid == null || !uid) return
  const body = editNoteBody.value.trim()
  if (!body || isBlankNoteHtml(body)) {
    toast.info('Note body cannot be empty.')
    return
  }
  editNoteSaving.value = true
  try {
    await communicationsApi.patchCommunication(cid, uid, c.communication_id, { body })
    toast.success('Note updated.')
    cancelEditNote()
    await loadComms()
  } catch (err) {
    toast.error(err instanceof Error ? err.message : 'Could not update note.')
  } finally {
    editNoteSaving.value = false
  }
}
// Per-note delete confirmation. Uses a CrmModal rather than the native
// browser confirm() so it matches the rest of the CRM's dialog shell.
const deletingNoteId = ref<number | null>(null)
const confirmDeleteNote = ref<MemberCommunication | null>(null)

function askDeleteNote(c: MemberCommunication) {
  confirmDeleteNote.value = c
}
function cancelDeleteNote() {
  if (deletingNoteId.value != null) return
  confirmDeleteNote.value = null
}
async function doDeleteNote() {
  const note = confirmDeleteNote.value
  if (!note) return
  const cid = clubStore.current?.id
  const uid = memberId.value
  if (cid == null || !uid) return
  deletingNoteId.value = note.communication_id
  try {
    await communicationsApi.removeCommunication(cid, uid, note.communication_id)
    toast.success('Note deleted.')
    confirmDeleteNote.value = null
    await loadComms()
  } catch (err) {
    toast.error(err instanceof Error ? err.message : 'Could not delete note.')
  } finally {
    deletingNoteId.value = null
  }
}
function canEditNote(c: MemberCommunication): boolean {
  if (!callerCanEdit.value) {
    return c.sent_by != null && authStore.user?.id === c.sent_by
  }
  return true
}

// ── Derived member view fields ────────────────────────────────────
const initials = computed(() => {
  const name = member.value?.name ?? ''
  return name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase() || '?'
})
/** Cloudflare Images URLs look like
 *    https://imagedelivery.net/{account_hash}/{image_id}/{variant}
 *  — pull out the stable `image_id` so a logo served as `/public` matches
 *  an avatar served as `/thumbnail` of the same asset. */
function cfImageId(url: string | null | undefined): string | null {
  if (!url) return null
  const m = url.match(/imagedelivery\.net\/[^/]+\/([^/?#]+)/)
  return m?.[1] ?? null
}
/** CF Image IDs known to be baked-in defaults from the backend (pre-brief-53).
 *  Collapse this back to the raw `.includes('imagedelivery.net')` check once
 *  the brief 53 backfill has swept the old defaults out of users.avatar_url. */
const TORNY_DEFAULT_AVATAR_IDS = new Set<string>([
  'e6f09767-ae0b-49cd-825e-3e387f4d8600', // generic Torny placeholder
])
const hasRealAvatar = computed(() => {
  const url = member.value?.avatar_url
  if (!url) return false
  if (!url.includes('imagedelivery.net')) return false
  const avatarId = cfImageId(url)
  if (avatarId && TORNY_DEFAULT_AVATAR_IDS.has(avatarId)) return false
  const logoId = cfImageId(clubStore.current?.logoUrl)
  if (avatarId && logoId && avatarId === logoId) return false
  return true
})

const MONTH_YEAR = new Intl.DateTimeFormat(undefined, { month: 'short', year: 'numeric' })
const SHORT_DATE = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
function fmtShort(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : SHORT_DATE.format(d)
}
function fmtMonthYear(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : MONTH_YEAR.format(d)
}

const CADENCE_SUFFIX: Record<string, string> = { annual: '/yr', monthly: '/mo', season: '/season' }
const feeLabel = computed(() => {
  const m = member.value
  if (!m?.membership?.fee) return ''
  const suffix = m.membership.cadence ? CADENCE_SUFFIX[m.membership.cadence] : ''
  return suffix ? `$${m.membership.fee}${suffix}` : `$${m.membership.fee}`
})

const standing = computed<Standing>(() => {
  const m = member.value
  if (!m) return { tone: 'none', label: 'Unknown', sub: '' }
  // Brief 145 — leads (incl. legacy prospect/visitor rows pre-migration)
  // are non-paying. Short-circuit so we don't accidentally read a
  // payment_status that was never set.
  if (
    m.computed_status === 'lead'
    || m.computed_status === 'prospect'
    || m.computed_status === 'visitor'
  ) {
    const sub = m.source === 'enquiry'
      ? (m.source_ref_id != null ? `From enquiry #${m.source_ref_id}` : 'From enquiry')
      : 'No fees owing'
    return { tone: 'prospect', label: 'Lead', sub }
  }
  if (m.computed_status === 'lapsed') {
    const on = fmtShort(m.revoked_at)
    return { tone: 'lapsed', label: 'Lapsed', sub: on ? `Left ${on}` : 'No active membership' }
  }
  const p = m.membership?.payment_status
  if (m.computed_status === 'pending' && (p == null || p === 'unpaid')) {
    return { tone: 'invited', label: 'Invited', sub: 'Invite sent · not yet accepted' }
  }
  if (p === 'waived') return { tone: 'waived', label: 'Waived', sub: 'Fees waived' }
  if (p === 'overdue') {
    const since = fmtShort(m.membership?.payment_due_date)
    const fee = m.membership?.fee
    return {
      tone: 'overdue',
      label: fee != null ? `Overdue · $${fee}` : 'Overdue',
      sub: since ? `Due ${since} · overdue` : 'Payment overdue',
    }
  }
  if (p === 'partial') {
    const fee = m.membership?.fee ?? 0
    return {
      tone: 'partial',
      label: `Partial · $${fee}`,
      sub: 'Some payment recorded',
    }
  }
  if (p === 'paid') {
    const on = fmtShort(m.membership?.last_payment_date)
    const fee = m.membership?.fee
    return {
      tone: 'paid',
      label: fee != null ? `Paid · $${fee}` : 'Paid',
      sub: on ? `Last paid ${on}` : 'Up to date',
    }
  }
  if (p === 'unpaid') {
    const on = fmtShort(m.membership?.payment_due_date)
    const fee = m.membership?.fee
    return {
      tone: 'due',
      label: fee != null ? `Due · $${fee}` : 'Due',
      sub: on ? `Due ${on}` : 'Payment due',
    }
  }
  return { tone: 'none', label: 'No tier', sub: 'No membership assigned' }
})

const owingAmount = computed<number | null>(() => {
  const m = member.value?.membership
  if (!m) return null
  const status = m.payment_status
  if (status === 'waived' || status === 'paid') return 0
  // Prefer the server-computed balance so partial payments show the real
  // outstanding amount instead of the full fee.
  if (m.balance_owed != null) return m.balance_owed
  return m.fee ?? 0
})

// ── Navigation ────────────────────────────────────────────────────
function goToMember(id: number) {
  router.push({ name: 'member-detail', params: { id: String(id) } })
}
function goPrev() { if (prevMember.value) goToMember(prevMember.value.user_id) }
function goNext() { if (nextMember.value) goToMember(nextMember.value.user_id) }
function goBack() { router.push({ name: 'members' }) }

// ── Actions ───────────────────────────────────────────────────────
// Mark paid / + Record payment both open the Record Payment modal so
// admins can capture method (cash / card / bank transfer / cheque /
// other), reference, date, and notes — not hardcoded cash.
const recordPayOpen = ref(false)
function markPaid() {
  const m = member.value
  if (!m) return
  if (m.membership?.payment_status === 'paid' || m.membership?.payment_status === 'waived') {
    toast.info('Already paid up.')
    return
  }
  recordPayOpen.value = true
}

/** Patch the local roster row's membership block from a server-echoed
 *  snapshot (brief 68) so the hero + Payments tab update in place without
 *  a full roster reload. Only touches the four aggregate fields. */
function applyMembershipSnapshot(snapshot: MembershipSnapshot | null | undefined) {
  if (!snapshot) return
  const m = member.value
  if (!m?.membership) return
  m.membership.payment_status = snapshot.payment_status
  m.membership.total_paid_this_season = snapshot.total_paid_this_season
  m.membership.balance_owed = snapshot.balance_owed
  m.membership.last_payment_date = snapshot.last_payment_date
  m.membership.last_payment_amount = snapshot.last_payment_amount
  if (snapshot.fee != null) m.membership.fee = snapshot.fee
}

async function onPaymentRecorded(ev?: { membership?: MembershipSnapshot | null }) {
  // Refresh the per-member payments list so the new row renders inline.
  await loadPayments()
  if (ev?.membership) {
    applyMembershipSnapshot(ev.membership)
  } else {
    // Backend older than brief 68 — fall back to a roster reload.
    await loadRoster()
  }
}

// ── Remove member (soft-delete) ──────────────────────────────────
// Opens from the Edit modal footer — paired with Save so admins who are
// already editing can tombstone the row without a hunting trip. Soft
// delete: member moves to Lapsed; roster re-fetches afterwards.
const confirmRemoveOpen = ref(false)
const removing = ref(false)
function askRemoveMember() { confirmRemoveOpen.value = true }
function cancelRemoveMember() {
  if (removing.value) return
  confirmRemoveOpen.value = false
}
async function confirmRemoveMember() {
  const m = member.value
  const cid = clubStore.current?.id
  if (!m || cid == null) return
  removing.value = true
  try {
    await membersApi.remove(cid, m.user_id)
    toast.success(`${m.name} removed.`)
    confirmRemoveOpen.value = false
    editOpen.value = false
    router.push({ name: 'members' })
  } catch (err) {
    const msg = err instanceof ApiError
      ? err.code === 'owner_immutable'    ? "You can't remove the club owner. Transfer ownership first."
      : err.code === 'cannot_remove_self' ? "You can't remove yourself. Use the leave-club flow."
      : err.code === 'already_revoked'    ? 'They were already removed. Refreshing the roster.'
      : err.code === 'forbidden'          ? "You don't have permission to remove this member."
      : err.message
      : err instanceof Error ? err.message : 'Could not remove the member.'
    toast.error(msg)
  } finally {
    removing.value = false
  }
}

// Per-row delete (brief 68). Admin + owner only. Confirmation lives in a
// CrmModal so we match the rest of the CRM's dialog shell instead of the
// native browser alert.
const deletingPaymentId = ref<number | null>(null)
const confirmDeleteRow = ref<PaymentRow | null>(null)
function askDeletePayment(row: PaymentRow) {
  if (row.paymentId == null) return
  confirmDeleteRow.value = row
}
function cancelDeletePayment() {
  if (deletingPaymentId.value != null) return
  confirmDeleteRow.value = null
}
async function confirmDeletePayment() {
  const row = confirmDeleteRow.value
  if (!row || row.paymentId == null) return
  const cid = clubStore.current?.id
  const uid = memberId.value
  if (cid == null || !uid) return
  deletingPaymentId.value = row.paymentId
  try {
    const result = await membersApi.deletePayment(cid, uid, row.paymentId)
    applyMembershipSnapshot(result.membership)
    await loadPayments()
    toast.success('Payment deleted.')
    confirmDeleteRow.value = null
  } catch (err) {
    const msg = err instanceof ApiError
      ? err.code === 'payment_not_found'
        ? 'That payment was already deleted. Refresh to see the current state.'
        : err.message
      : err instanceof Error ? err.message : 'Could not delete the payment.'
    toast.error(msg)
  } finally {
    deletingPaymentId.value = null
  }
}

// Log note + Send email live in their own modals. Both refresh the comms
// feed on save so the Notes / Communications tab reflect the write.
const logNoteOpen = ref(false)
const sendEmailOpen = ref(false)
function logNote() {
  if (!member.value) return
  activeTab.value = 'notes'
  logNoteOpen.value = true
}
function sendEmail() {
  if (!member.value?.email) return
  sendEmailOpen.value = true
}
async function onNoteSaved() {
  await loadComms()
}
async function onEmailSent() {
  await loadComms()
}

// ── Payments history (from what the roster row exposes) ───────────
interface PaymentRow {
  id: string
  /** Real server-side id when the row is a persisted payment. Null for
   *  synthesized "upcoming due" or legacy roster-derived rows. */
  paymentId: number | null
  dateDay: string
  dateYear: string
  description: string
  sub: string
  amount: number
  status: 'paid' | 'due' | 'overdue' | 'waived' | 'partial'
  method?: string
  seasonKey: string
  seasonName: string
  seasonIsCurrent: boolean
}
const DAY_FMT = new Intl.DateTimeFormat('en-NZ', { day: '2-digit', month: 'short' })
const YEAR_FMT = new Intl.DateTimeFormat('en-NZ', { year: 'numeric' })
function splitDate(iso: string | null | undefined, fallback: string): { day: string; year: string } {
  if (!iso) return { day: fallback, year: '' }
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return { day: fallback, year: '' }
  return { day: DAY_FMT.format(d), year: YEAR_FMT.format(d) }
}

const METHOD_LABEL: Record<string, string> = {
  cash: 'Cash',
  card: 'Card',
  bank_transfer: 'Bank transfer',
  cheque: 'Cheque',
  other: 'Other',
  waived: 'Waived',
}

// ── Server-side payments list (brief 64 §3 / brief 68) ───────────
const paymentsList = ref<MemberPaymentRow[]>([])
const paymentsOutstanding = ref<{ season_id: number; season_name: string; fee: number; collected: number; balance: number } | null>(null)
const paymentsAllTime = ref<number>(0)
const paymentsLoading = ref(false)
const paymentsError = ref<string | null>(null)
/** True when the per-member payments endpoint responded with real rows. */
const paymentsListLoaded = computed(() => paymentsList.value.length > 0 || paymentsOutstanding.value != null)

async function loadPayments() {
  const cid = clubStore.current?.id
  const uid = memberId.value
  if (cid == null || !uid) {
    paymentsList.value = []
    paymentsOutstanding.value = null
    paymentsAllTime.value = 0
    return
  }
  paymentsLoading.value = true
  paymentsError.value = null
  try {
    const res = await membersApi.listPayments(cid, uid, { limit: 100 })
    paymentsList.value = res.payments
    paymentsOutstanding.value = res.outstanding
    paymentsAllTime.value = res.totals.all_time
  } catch (err) {
    // 404 fallback — the endpoint may not be enabled for this club yet.
    if (err instanceof ApiError && err.status === 404) {
      paymentsList.value = []
      paymentsOutstanding.value = null
    } else {
      paymentsError.value = err instanceof Error ? err.message : 'Could not load payments.'
    }
  } finally {
    paymentsLoading.value = false
  }
}

onMounted(loadPayments)
watch(() => clubStore.current?.id, loadPayments)
watch(memberId, loadPayments)

function paymentRowFromServer(p: MemberPaymentRow): PaymentRow {
  const parts = splitDate(p.payment_date, '—')
  const seasonKey = p.season_id != null ? `s${p.season_id}` : 'unknown'
  return {
    id: `p${p.payment_id}`,
    paymentId: p.payment_id,
    dateDay: parts.day,
    dateYear: parts.year,
    description: `${p.membership.type_name ?? 'Membership'} fee`,
    sub: p.payment_reference
      ? `Ref ${p.payment_reference}${p.recorded_by.name ? ` · by ${p.recorded_by.name}` : ''}`
      : p.recorded_by.name
        ? `Recorded by ${p.recorded_by.name}`
        : 'Recorded manually',
    amount: p.amount,
    status: p.payment_status === 'partial' ? 'partial'
      : p.payment_status === 'waived' ? 'waived'
      : p.payment_status === 'overdue' ? 'overdue'
      : p.payment_status === 'unpaid' ? 'due'
      : 'paid',
    method: p.payment_method ? METHOD_LABEL[p.payment_method] ?? p.payment_method : undefined,
    seasonKey,
    seasonName: p.season_name ?? 'Unknown season',
    seasonIsCurrent: false,
  }
}

const paymentHistory = computed<PaymentRow[]>(() => {
  const m = member.value
  if (!m?.membership) return []

  // ── Server list path: real rows + optional synthetic "due" tail ──
  if (paymentsListLoaded.value) {
    const rows = paymentsList.value.map(paymentRowFromServer)
    // Append a synthetic "due" row if the server reports outstanding balance.
    const o = paymentsOutstanding.value
    if (o && o.balance > 0) {
      const parts = splitDate(m.membership.payment_due_date, 'Current')
      rows.push({
        id: 'synth-due',
        paymentId: null,
        dateDay: parts.day,
        dateYear: parts.year,
        description: `${m.membership.type_name ?? 'Membership'} fee`,
        sub: o.collected > 0
          ? `Partial · $${o.collected} paid of $${o.fee}`
          : m.membership.payment_status === 'overdue'
            ? 'Payment overdue — follow up'
            : 'Upcoming — not yet paid',
        amount: o.balance,
        status: m.membership.payment_status === 'overdue' ? 'overdue' : 'due',
        seasonKey: `s${o.season_id}`,
        seasonName: o.season_name,
        seasonIsCurrent: true,
      })
    }
    return rows
  }

  // ── Fallback path: synthesize from the roster row ──
  const tier = m.membership.type_name ?? 'Membership'
  const rows: PaymentRow[] = []
  if (m.membership.last_payment_date && m.membership.last_payment_amount) {
    const parts = splitDate(m.membership.last_payment_date, 'Last payment')
    rows.push({
      id: 'last',
      paymentId: null,
      dateDay: parts.day,
      dateYear: parts.year,
      description: `${tier} fee`,
      sub: 'Recorded via Mark paid',
      amount: m.membership.last_payment_amount,
      status: 'paid',
      seasonKey: 'current',
      seasonName: 'Current season',
      seasonIsCurrent: true,
    })
  }
  if (
    m.membership.payment_status === 'unpaid' ||
    m.membership.payment_status === 'overdue' ||
    m.membership.payment_status === 'partial'
  ) {
    const parts = splitDate(m.membership.payment_due_date, 'Current')
    const isOverdue = m.membership.payment_status === 'overdue'
    const isPartial = m.membership.payment_status === 'partial'
    const fee = m.membership.fee ?? 0
    const paid = m.membership.total_paid_this_season ?? 0
    const balance = m.membership.balance_owed ?? (fee - paid)
    rows.push({
      id: 'current',
      paymentId: null,
      dateDay: parts.day,
      dateYear: parts.year,
      description: `${tier} fee`,
      sub: isPartial
        ? `Partial · $${paid} paid of $${fee}`
        : isOverdue
          ? 'Payment overdue — follow up'
          : 'Upcoming — not yet paid',
      amount: isPartial ? balance : fee,
      status: isOverdue ? 'overdue' : 'due',
      seasonKey: 'current',
      seasonName: 'Current season',
      seasonIsCurrent: true,
    })
  }
  return rows
})
const totalCollected = computed(() => {
  if (paymentsListLoaded.value) return paymentsAllTime.value
  return paymentHistory.value
    .filter((r) => r.status === 'paid' || r.status === 'partial' || r.status === 'waived')
    .reduce((sum, r) => sum + r.amount, 0)
})
/** Group payments by season — preserves server ordering (newest first). */
interface PaymentSeason {
  key: string
  title: string
  current: boolean
  collected: number
  owing: number
  rows: PaymentRow[]
}
const paymentSeasons = computed<PaymentSeason[]>(() => {
  const rows = paymentHistory.value
  if (rows.length === 0) return []
  const groups = new Map<string, PaymentSeason>()
  for (const r of rows) {
    let g = groups.get(r.seasonKey)
    if (!g) {
      g = {
        key: r.seasonKey,
        title: r.seasonName,
        current: r.seasonIsCurrent,
        collected: 0,
        owing: 0,
        rows: [],
      }
      groups.set(r.seasonKey, g)
    }
    g.current = g.current || r.seasonIsCurrent
    g.rows.push(r)
    if (r.status === 'paid' || r.status === 'partial' || r.status === 'waived') {
      g.collected += r.amount
    } else if (r.status === 'due' || r.status === 'overdue') {
      g.owing += r.amount
    }
  }
  return Array.from(groups.values())
})

// Position-group pill — surfaces the actual seat (Board / Committee /
// Coach / etc.). `player` and `member` are the catch-alls and stay
// hidden as noise. Brief 64 §4 asked for a derived `is_committee` flag;
// the position label is more informative, so we keep rendering that.
// Brief 146 — widened to match the new CRM position set.
const POSITION_LABELS: Record<PositionGroup, string> = {
  board: 'Board',
  committee: 'Committee',
  captain: 'Captain',
  coach: 'Coach',
  junior: 'Junior',
  volunteer: 'Volunteer',
  life: 'Life member',
  staff: 'Staff', // legacy
  player: 'Player',
  member: 'Member',
}
// Brief 146 — `player` and `member` are the catch-alls and hide as
// noise; every other value gets a chip.
const CHIP_POSITIONS = new Set<PositionGroup>([
  'board', 'committee', 'captain', 'coach', 'junior', 'volunteer', 'life', 'staff',
])
const positionBadge = computed<{ label: string } | null>(() => {
  const g = member.value?.position_group
  if (g && CHIP_POSITIONS.has(g)) return { label: POSITION_LABELS[g] }
  return null
})
/** Live-derived position pill the Edit modal echoes back to the admin. */
const editFormPositionBadge = computed<{ label: string } | null>(() => {
  const g = editForm.position_group
  if (CHIP_POSITIONS.has(g)) return { label: POSITION_LABELS[g] }
  return null
})

// ── Auth gating ───────────────────────────────────────────────────
const callerCanEdit = computed(() => {
  const cid = clubStore.current?.id
  if (cid == null) return false
  return authStore.user?.clubs?.some((c) => c.id === cid && (c.role === 'owner' || c.role === 'admin')) ?? false
})

const TABS: { value: Tab; label: string; count?: number }[] = [
  { value: 'payments', label: 'Payments' },
  { value: 'communications', label: 'Communications' },
  { value: 'notes', label: 'Notes' },
]

// ── Avatar upload / remove ────────────────────────────────────────
// Three-step dance per the "Member Avatars" brief: ask for a signed
// upload URL, POST the file to Cloudflare, then PATCH the member with
// the returned avatar URL. The backend auto-deletes the previously
// stored image when `avatar_url` changes, so no explicit cleanup call.
const avatarInputEl = ref<HTMLInputElement | null>(null)
const avatarBusy = ref(false)
function pickAvatar() {
  if (!callerCanEdit.value || avatarBusy.value) return
  avatarInputEl.value?.click()
}
async function onAvatarFile(ev: Event) {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  // Clear the input so re-picking the same file re-fires `change`.
  input.value = ''
  if (!file) return
  const m = member.value
  const cid = clubStore.current?.id
  if (!m || cid == null) return
  if (!file.type.startsWith('image/')) {
    toast.error('Pick an image file (JPEG, PNG, or WebP).')
    return
  }
  if (file.size > 10 * 1024 * 1024) {
    toast.error('Image is over 10 MB — pick something smaller.')
    return
  }
  avatarBusy.value = true
  try {
    const confirmed = await mediaApi.uploadMemberAvatar(m.user_id, file)
    await membersApi.patchMember(cid, m.user_id, { avatar_url: confirmed.avatar_url })
    await loadRoster()
    toast.success('Photo updated.')
  } catch (err) {
    toast.error(err instanceof Error ? err.message : 'Could not upload photo.')
  } finally {
    avatarBusy.value = false
  }
}

// ── Edit modal ────────────────────────────────────────────────────
// One PATCH posts the whole 12-field Member Detail form. Fields split
// into Identity (users), Roster (club_members), Billing (club_memberships).

const editOpen = ref(false)
const editSaving = ref(false)
const editErrorBanner = ref<string | null>(null)
/** Inline per-field errors — surfaced near each input on 400/409. */
const editFieldErrors = reactive<Record<string, string | null>>({
  email: null,
  dob: null,
  joined_date: null,
  payment_due_date: null,
})

const PREFERRED_POSITIONS: PreferredPosition[] = ['Lead', 'Second', 'Third', 'Skip', 'Singles']
const PLAYING_LEVELS: PlayingLevel[] = ['A', 'B', 'C']
// Labelled option arrays — API values stay lowercase to match the backend
// enum, but the UI shows capitalised, humanised labels in the dropdowns.
const POSITION_GROUP_OPTIONS: { value: PositionGroup; label: string }[] = [
  { value: 'board',     label: 'Board' },
  { value: 'staff',     label: 'Staff' },
  { value: 'committee', label: 'Committee' },
  { value: 'member',    label: 'Member' },
]
const MEMBERSHIP_STATUS_OPTIONS: { value: MembershipStatus; label: string }[] = [
  { value: 'active',          label: 'Active' },
  { value: 'inactive',        label: 'Inactive' },
  { value: 'suspended',       label: 'Suspended' },
  { value: 'expired',         label: 'Expired' },
  { value: 'pending_payment', label: 'Pending payment' },
]

const tiers = ref<MembershipTierListItem[]>([])
async function loadTiers() {
  const cid = clubStore.current?.id
  if (cid == null) { tiers.value = []; return }
  try {
    const res = await membersApi.listTiers(cid)
    tiers.value = res.tiers
  } catch {
    tiers.value = []
  }
}

interface EditForm {
  name: string
  email: string
  phone: string
  address: string
  dob: string
  role: MemberRole
  title: string
  position_group: PositionGroup
  public_visible: boolean
  bio: string
  preferred_position: PreferredPosition | ''
  playing_level: PlayingLevel | ''
  membership_type_id: number | null
  status: MembershipStatus | ''
  joined_date: string
  payment_due_date: string
}

const editForm = reactive<EditForm>({
  name: '', email: '', phone: '', address: '', dob: '',
  role: 'player', title: '', position_group: 'member', public_visible: true, bio: '',
  preferred_position: '', playing_level: '',
  membership_type_id: null, status: '', joined_date: '', payment_due_date: '',
})

/** Snapshot of the form at modal-open — used to compute the PATCH diff. */
let editOriginal: EditForm | null = null

// ── Custom facets (brief 148) ─────────────────────────────────
// The club's facet definitions load once per session and get reused
// across every member detail page. The Edit modal binds inputs to
// `editFacetValues` (scalar-or-array per slug) and we diff against
// `editFacetOriginal` on save to send only changed slugs in the PATCH.
const clubFacets = ref<CustomFacet[]>([])
const facetsLoading = ref(false)
const editFacetValues = reactive<Record<string, FacetValueInput>>({})
let editFacetOriginal: Record<string, FacetValueInput> = {}

async function loadClubFacets(): Promise<void> {
  const cid = clubStore.current?.id
  if (cid == null) return
  facetsLoading.value = true
  try {
    const list = await customFacetsApi.listFacets(cid)
    clubFacets.value = list.filter((f) => f.is_active)
  } catch {
    clubFacets.value = []
  } finally {
    facetsLoading.value = false
  }
}
onMounted(loadClubFacets)
watch(() => clubStore.current?.id, loadClubFacets)

/** Pull the current member's facet value for a slug. Handles scalar
 *  + array shapes defensively so the view-level state is always the
 *  right type for the input control. */
function readFacetValue(slug: string, inputType: CustomFacet['input_type']): FacetValueInput {
  const raw = member.value?.custom_facets?.[slug]
  if (raw == null) {
    return inputType === 'multi_select' || inputType === 'checkboxes' ? [] : ''
  }
  if (inputType === 'multi_select' || inputType === 'checkboxes') {
    return Array.isArray(raw) ? (raw as string[]) : [String(raw)]
  }
  if (inputType === 'boolean') return !!raw
  if (inputType === 'number') return typeof raw === 'number' ? raw : Number(raw)
  return String(raw)
}

/** Coerce a facet value to the primitive Vue's `:value` binding wants.
 *  Boolean inputs don't use this helper — they bind to `:checked`. */
function facetToInputValue(v: FacetValueInput | undefined): string {
  if (v == null || typeof v === 'boolean') return ''
  if (Array.isArray(v)) return v.join(',')
  return String(v)
}

/** Toggle a multi-select option in the facet-values ref. Writes an
 *  empty array rather than removing the key so the diff can detect
 *  "started with values, now has none" as a clear-this-field intent. */
function toggleFacetCheck(slug: string, value: string, checked: boolean): void {
  const raw = editFacetValues[slug]
  const list = Array.isArray(raw) ? [...(raw as string[])] : []
  const idx = list.indexOf(value)
  if (checked && idx === -1) list.push(value)
  else if (!checked && idx !== -1) list.splice(idx, 1)
  editFacetValues[slug] = list
}

/** True when two facet values differ in a way the backend would treat
 *  as a change — trimming scalar strings and comparing arrays by
 *  membership (order doesn't matter for multi-select). */
function facetValueChanged(a: FacetValueInput, b: FacetValueInput): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    const aa = (Array.isArray(a) ? a : a == null ? [] : [String(a)]).map(String).sort()
    const bb = (Array.isArray(b) ? b : b == null ? [] : [String(b)]).map(String).sort()
    if (aa.length !== bb.length) return true
    return aa.some((v, i) => v !== bb[i])
  }
  return (a ?? '') !== (b ?? '')
}

function toDateInput(iso: string | null | undefined): string {
  if (!iso) return ''
  // Backend returns full ISO ("1988-04-12T00:00:00.000Z") or `YYYY-MM-DD`.
  return iso.slice(0, 10)
}

function openEdit() {
  const m = member.value
  if (!m) return
  Object.assign(editForm, {
    name:               m.name,
    email:              m.email ?? '',
    phone:              m.phone ?? '',
    address:            m.address ?? '',
    dob:                toDateInput(m.dob),
    role:               m.club_role === 'owner' ? 'owner' : m.club_role,
    title:              m.title ?? '',
    position_group:     m.position_group ?? 'member',
    public_visible:     m.public_visible ?? true,
    bio:                m.bio ?? '',
    preferred_position: m.preferred_position ?? '',
    playing_level:      m.playing_level ?? '',
    membership_type_id: m.membership?.type_id ?? null,
    status:             m.membership?.status ?? '',
    joined_date:        toDateInput(m.joined_at),
    payment_due_date:   toDateInput(m.membership?.payment_due_date),
  })
  editOriginal = { ...editForm }
  editErrorBanner.value = null
  Object.keys(editFieldErrors).forEach((k) => { editFieldErrors[k] = null })
  if (tiers.value.length === 0) void loadTiers()

  // Brief 148 — hydrate facet inputs from the member's current values
  // and snapshot for the save-side diff. Any slug the member has no
  // value for falls back to the empty value for its input type.
  Object.keys(editFacetValues).forEach((k) => { delete editFacetValues[k] })
  for (const f of clubFacets.value) {
    editFacetValues[f.slug] = readFacetValue(f.slug, f.input_type)
  }
  editFacetOriginal = { ...editFacetValues }

  editOpen.value = true
}

function closeEdit() {
  editOpen.value = false
}

/** Diff + null-handling. Only sends fields the admin actually changed. */
function buildPatchDiff(): UpdateMemberPatch {
  if (!editOriginal) return {}
  const patch: UpdateMemberPatch = {}
  const o = editOriginal
  const f = editForm
  // Identity — empty string clears nullable fields; `name` + `email` can't be null
  if (f.name !== o.name) patch.name = f.name.trim()
  if (f.email !== o.email) patch.email = f.email.trim()
  if (f.phone !== o.phone) patch.phone = f.phone.trim() === '' ? null : f.phone.trim()
  if (f.address !== o.address) patch.address = f.address.trim() === '' ? null : f.address.trim()
  if (f.dob !== o.dob) patch.dob = f.dob === '' ? null : f.dob
  // Roster
  if (f.role !== o.role) patch.role = f.role
  if (f.title !== o.title) patch.title = f.title.trim() === '' ? null : f.title.trim()
  if (f.position_group !== o.position_group) patch.position_group = f.position_group
  if (f.public_visible !== o.public_visible) patch.public_visible = f.public_visible
  if (f.bio !== o.bio) patch.bio = f.bio.trim() === '' ? null : f.bio.trim()
  if (f.preferred_position !== o.preferred_position) {
    patch.preferred_position = f.preferred_position === '' ? null : f.preferred_position
  }
  if (f.playing_level !== o.playing_level) {
    patch.playing_level = f.playing_level === '' ? null : f.playing_level
  }
  // Billing
  if (f.membership_type_id !== o.membership_type_id) patch.membership_type_id = f.membership_type_id
  if (f.status !== o.status && f.status !== '') patch.status = f.status
  if (f.joined_date !== o.joined_date) patch.joined_date = f.joined_date === '' ? null : f.joined_date
  if (f.payment_due_date !== o.payment_due_date) patch.payment_due_date = f.payment_due_date === '' ? null : f.payment_due_date

  // Brief 148 — diff facet inputs against the snapshot. Only slugs
  // whose value actually changed go in the PATCH. Empty strings and
  // empty arrays become `null` on the wire so the backend clears the
  // stored value cleanly.
  const facetPatch: Record<string, FacetValueInput> = {}
  for (const facet of clubFacets.value) {
    const current = editFacetValues[facet.slug] ?? null
    const originalValue = editFacetOriginal[facet.slug] ?? null
    if (!facetValueChanged(current, originalValue)) continue
    if (current === '' || (Array.isArray(current) && current.length === 0)) {
      facetPatch[facet.slug] = null
    } else {
      facetPatch[facet.slug] = current
    }
  }
  if (Object.keys(facetPatch).length > 0) patch.custom_facets = facetPatch

  return patch
}

/** `no_membership_row` fires if we touch billing fields without an existing
 *  row and no `membership_type_id` to create one. Backfill the tier id if
 *  the user set it earlier via the dropdown but didn't change it this time. */
function ensureBillingHasTier(patch: UpdateMemberPatch) {
  const touchesBilling =
    patch.status !== undefined ||
    patch.joined_date !== undefined ||
    patch.payment_due_date !== undefined
  if (!touchesBilling) return
  const hasRow = member.value?.membership != null
  if (hasRow) return
  if (patch.membership_type_id == null && editForm.membership_type_id != null) {
    patch.membership_type_id = editForm.membership_type_id
  }
}

async function submitEdit() {
  const cid = clubStore.current?.id
  const uid = member.value?.user_id
  if (cid == null || uid == null) return
  const patch = buildPatchDiff()
  if (Object.keys(patch).length === 0) {
    closeEdit()
    return
  }
  ensureBillingHasTier(patch)
  editErrorBanner.value = null
  Object.keys(editFieldErrors).forEach((k) => { editFieldErrors[k] = null })
  editSaving.value = true
  try {
    await membersApi.patchMember(cid, uid, patch)
    // Pull the full roster back from the server so derived billing fields
    // (last payment, tier name, balance) stay accurate. The PATCH echo is
    // too shallow to merge safely — it drops the computed billing snapshot
    // that `paymentHistory` and the hero tier chip depend on.
    await loadRoster()
    toast.success('Member updated.')
    closeEdit()
  } catch (err) {
    // 404 — the PATCH endpoint can't find a `club_members` row for this
    // user. Happens for self-declared / pending roster entries that were
    // never formally added to the club, so re-sync the roster so the UI
    // reflects whatever the server actually has.
    if (err instanceof ApiError && err.status === 404) {
      editErrorBanner.value = "This member isn't linked to the club yet — add them from Members → Add member first."
      void loadRoster()
      return
    }
    const code = err instanceof ApiError ? (err.code as UpdateMemberErrorCode | undefined) : undefined
    switch (code) {
      case 'email_in_use':
        editFieldErrors.email = 'That email is already in use.'
        break
      case 'invalid_email':
        editFieldErrors.email = 'That email format is invalid.'
        break
      case 'invalid_dob':
        editFieldErrors.dob = 'Date of birth must be a valid date.'
        break
      case 'invalid_joined_date':
        editFieldErrors.joined_date = 'Joined date must be a valid date.'
        break
      case 'invalid_payment_due_date':
        editFieldErrors.payment_due_date = 'Payment due date must be a valid date.'
        break
      case 'no_membership_row':
        editErrorBanner.value = 'Pick a membership tier before setting status, join date, or payment due date.'
        break
      case 'owner_immutable':
        editErrorBanner.value = "The club owner's role can only be changed via Transfer ownership."
        break
      case 'member_revoked':
        editErrorBanner.value = 'This member has been removed from the club.'
        break
      // Brief 148 — custom-facet validation
      case 'invalid_facet_slug':
        editErrorBanner.value = 'One of the custom fields isn\'t configured for this club. Refresh and try again.'
        break
      case 'invalid_facet_value':
        editErrorBanner.value = 'One of the custom-field values isn\'t a valid option — pick again.'
        break
      default:
        editErrorBanner.value = err instanceof Error ? err.message : 'Could not save changes.'
    }
  } finally {
    editSaving.value = false
  }
}
</script>

<template>
  <div class="member-detail">
    <!-- Sub-header: breadcrumb + prev/next + primary actions. Sticky so
         it stays on top while the body scrolls. -->
    <header class="member-detail__topbar">
      <div class="member-detail__crumbs">
        <button type="button" class="member-detail__crumb-back" @click="goBack">Members</button>
        <span class="member-detail__crumb-divider" aria-hidden="true">/</span>
        <span class="member-detail__crumb-current">{{ member?.name ?? '…' }}</span>
      </div>
      <div class="member-detail__nav">
        <button
          type="button"
          class="member-detail__nav-btn"
          :disabled="!prevMember"
          aria-label="Previous member"
          @click="goPrev"
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
            <path d="M10 4l-4 4 4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
        <button
          type="button"
          class="member-detail__nav-btn"
          :disabled="!nextMember"
          aria-label="Next member"
          @click="goNext"
        >
          <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
            <path d="M6 4l4 4-4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </button>
        <span v-if="memberIndex >= 0 && roster.length > 0" class="member-detail__nav-pos">
          {{ memberIndex + 1 }} of {{ roster.length }}
        </span>
      </div>
      <div class="member-detail__actions">
        <button type="button" class="btn btn--ghost" @click="logNote">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 3h7l3 3v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M10 3v3h3" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
          Log note
        </button>
        <button type="button" class="btn btn--outline" :disabled="!member?.email" @click="sendEmail">
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="3.5" width="12" height="9" rx="1.5" stroke="currentColor" stroke-width="1.6"/><path d="M2.5 4.5 8 9l5.5-4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Send email
        </button>
        <button
          v-if="callerCanEdit"
          type="button"
          class="btn btn--outline"
          :disabled="!member"
          @click="openEdit"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M11 2.5l2.5 2.5-8 8-3 .5.5-3 8-8z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
          Edit
        </button>
        <button
          v-if="callerCanEdit"
          type="button"
          class="btn btn--primary"
          :disabled="!member?.membership?.fee"
          @click="markPaid"
        >
          Mark paid
        </button>
      </div>
    </header>

    <!-- Body: hero + two-column layout -->
    <div class="member-detail__body">
      <!-- Skeleton while loading -->
      <div v-if="rosterLoading && !member" class="member-detail__hero member-detail__hero--sk" aria-busy="true">
        <CrmSkeleton shape="circle" width="88px" height="88px" />
        <div class="member-detail__hero-body-sk">
          <CrmSkeleton shape="text" width="240px" height="26px" />
          <CrmSkeleton shape="text" width="60%" height="14px" />
          <CrmSkeleton shape="text" width="45%" height="14px" />
        </div>
      </div>

      <!-- Not found -->
      <CrmEmptyState
        v-else-if="!rosterLoading && !member"
        class="member-detail__nomatch"
        variant="empty"
        title="Member not found"
        :description="rosterError ?? 'They may have been removed or you have no access. Head back to the roster to try again.'"
        action-label="Back to members"
        @action="goBack"
      />

      <template v-else-if="member">
        <!-- Hero card -->
        <section class="member-detail__hero">
          <div class="member-detail__avatar-wrap">
            <button
              type="button"
              class="member-detail__avatar"
              :class="{ 'member-detail__avatar--image': hasRealAvatar, 'member-detail__avatar--editable': callerCanEdit, 'member-detail__avatar--busy': avatarBusy }"
              :disabled="!callerCanEdit || avatarBusy"
              :aria-label="hasRealAvatar ? 'Change photo' : 'Upload photo'"
              @click="pickAvatar"
            >
              <img v-if="hasRealAvatar" :src="member.avatar_url!" :alt="member.name" />
              <template v-else>{{ initials }}</template>
              <span v-if="avatarBusy" class="member-detail__avatar-spin" aria-hidden="true">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>
              </span>
              <span v-else-if="callerCanEdit" class="member-detail__avatar-camera" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
              </span>
            </button>
            <input
              ref="avatarInputEl"
              type="file"
              accept="image/jpeg,image/png,image/webp"
              class="member-detail__avatar-input"
              @change="onAvatarFile"
            />
          </div>
          <div class="member-detail__hero-body">
            <div class="member-detail__hero-line">
              <h1 class="member-detail__name">{{ member.name }}</h1>
              <span class="standing-pill" :class="`standing-pill--${standing.tone}`">{{ standing.label }}</span>
            </div>
            <div class="member-detail__hero-contact">
              <span v-if="member.email" class="member-detail__contact-item">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="3.5" width="12" height="9" rx="1.5" stroke="currentColor" stroke-width="1.6"/><path d="M2.5 4.5 8 9l5.5-4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
                <a :href="`mailto:${member.email}`">{{ member.email }}</a>
              </span>
              <span v-if="member.phone" class="member-detail__contact-item">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.5 2.5h2.5l1 3.5-1.5 1a8 8 0 0 0 3.5 3.5l1-1.5 3.5 1V13a1 1 0 0 1-1 1A11 11 0 0 1 2.5 3.5a1 1 0 0 1 1-1z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
                <a :href="`tel:${member.phone.replace(/\s+/g, '')}`">{{ member.phone }}</a>
              </span>
            </div>
            <div class="member-detail__hero-meta">
              <span v-if="member.membership?.type_name" class="member-detail__tier">{{ member.membership.type_name }}</span>
              <span v-if="positionBadge" class="committee-pill">{{ positionBadge.label }}</span>
              <template v-if="feeLabel">
                <span v-if="member.membership?.type_name" class="member-detail__meta-dot">·</span>
                <span class="member-detail__fee">{{ feeLabel }}</span>
              </template>
              <template v-if="member.joined_at">
                <span v-if="member.membership?.type_name || feeLabel" class="member-detail__meta-dot">·</span>
                <span>Joined {{ fmtMonthYear(member.joined_at) }}</span>
              </template>
              <template v-if="member.member_number != null">
                <span v-if="member.membership?.type_name || feeLabel || member.joined_at" class="member-detail__meta-dot">·</span>
                <span class="member-detail__member-no">#{{ member.member_number }}</span>
              </template>
            </div>
          </div>
          <div class="member-detail__owing" v-if="owingAmount != null">
            <div class="member-detail__owing-label">
              {{ owingAmount > 0 ? 'Owing' : 'Balance' }}
            </div>
            <div class="member-detail__owing-value" :class="{ 'member-detail__owing-value--danger': owingAmount > 0 && standing.tone === 'overdue' }">
              ${{ owingAmount }}
            </div>
            <div class="member-detail__owing-sub">{{ standing.sub }}</div>
          </div>
        </section>

        <!-- Owing banner — mobile only; pulls the primary action above the fold. -->
        <section v-if="owingAmount != null && owingAmount > 0" class="member-detail__owing-banner">
          <div class="owing-banner__col">
            <div class="owing-banner__label">Owing</div>
            <div class="owing-banner__value">${{ owingAmount }}</div>
            <div class="owing-banner__sub">{{ standing.sub }}</div>
          </div>
          <button
            v-if="callerCanEdit && member.membership?.fee"
            type="button"
            class="owing-banner__cta"
            @click="markPaid"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M13 4L6 11l-3-3" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
            Mark paid
          </button>
        </section>

        <!-- Two-column: main + rail -->
        <div class="member-detail__cols">
          <section class="member-detail__main">
            <nav class="member-detail__tabs" role="tablist">
              <button
                v-for="t in TABS"
                :key="t.value"
                role="tab"
                class="member-detail__tab"
                :class="{ 'is-active': activeTab === t.value }"
                :aria-selected="activeTab === t.value"
                @click="activeTab = t.value"
              >
                {{ t.label }}
              </button>
            </nav>

            <!-- Payments -->
            <article v-if="activeTab === 'payments'" class="member-detail__card">
              <header class="member-detail__card-head member-detail__card-head--stacked">
                <div class="member-detail__card-head-main">
                  <div class="member-detail__card-label">Payment history</div>
                  <div v-if="paymentSeasons.length > 0" class="pay-counts">
                    <span class="pay-counts__total">
                      ${{ totalCollected }}<span class="pay-counts__total-sub">· {{ paymentSeasons.length }} season{{ paymentSeasons.length === 1 ? '' : 's' }}</span>
                    </span>
                  </div>
                </div>
                <div class="pay-head-actions">
                  <button type="button" class="btn btn--outline btn--sm" disabled>Filter · All seasons</button>
                  <button
                    v-if="callerCanEdit && member.membership?.fee"
                    type="button"
                    class="btn btn--primary btn--sm"
                    @click="markPaid"
                  >
                    + Record payment
                  </button>
                </div>
              </header>

              <div v-if="paymentHistory.length === 0" class="member-detail__card-empty">
                <CrmEmptyState
                  v-if="member.computed_status === 'prospect' || member.computed_status === 'visitor'"
                  variant="empty"
                  :title="member.computed_status === 'visitor' ? 'Visitors don\'t have subs' : 'Prospects don\'t have subs'"
                  :description="member.computed_status === 'visitor'
                    ? 'Casual guests aren\'t billed. Promote them to a paying member if they want to join.'
                    : 'Leads aren\'t billed until they pick a tier. Promote them from the overflow menu when they\'re ready.'"
                />
                <CrmEmptyState
                  v-else
                  variant="empty"
                  title="No payments yet"
                  description="Once a payment is recorded it'll land here with the date, amount, and method."
                  :action-label="callerCanEdit && member.membership?.fee ? 'Record a payment' : null"
                  @action="markPaid"
                />
              </div>

              <div v-else class="pay-seasons">
                <section
                  v-for="group in paymentSeasons"
                  :key="group.key"
                  class="pay-season"
                  :class="{ 'pay-season--past': !group.current }"
                >
                  <header class="pay-season__head">
                    <div class="pay-season__title-row">
                      <h3 class="pay-season__title">{{ group.title }}</h3>
                      <span v-if="group.current" class="pay-season__pill">Current</span>
                    </div>
                    <div class="pay-season__meta">
                      <template v-if="group.collected > 0">${{ group.collected }} collected</template>
                      <template v-else>Nothing collected yet</template>
                      <template v-if="group.owing > 0"> · ${{ group.owing }} owing</template>
                      <template v-else-if="!group.current"> · settled</template>
                    </div>
                  </header>
                  <div
                    v-for="p in group.rows"
                    :key="p.id"
                    class="pay-row"
                  >
                    <div class="pay-row__date">
                      <div class="pay-row__date-day">{{ p.dateDay }}</div>
                      <div v-if="p.dateYear" class="pay-row__date-year">{{ p.dateYear }}</div>
                    </div>
                    <div class="pay-row__body">
                      <div class="pay-row__desc">{{ p.description }}</div>
                      <div class="pay-row__sub">{{ p.sub }}</div>
                    </div>
                    <div class="pay-row__amount">${{ p.amount.toFixed(2) }}</div>
                    <div class="pay-row__status">
                      <span
                        v-if="p.status === 'paid'"
                        class="pay-row__pill pay-row__pill--paid"
                      >
                        <svg width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M13 4L6 11l-3-3" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
                        Paid
                        <span v-if="p.method" class="pay-row__pill-method">· {{ p.method }}</span>
                      </span>
                      <span v-else-if="p.status === 'partial'" class="pay-row__pill pay-row__pill--partial">
                        <span class="pay-row__pill-dot"></span>
                        Partial
                        <span v-if="p.method" class="pay-row__pill-method">· {{ p.method }}</span>
                      </span>
                      <span v-else-if="p.status === 'overdue'" class="pay-row__pill pay-row__pill--overdue">
                        <span class="pay-row__pill-dot"></span>
                        Overdue
                      </span>
                      <span v-else-if="p.status === 'waived'" class="pay-row__pill pay-row__pill--waived">
                        Waived
                        <span v-if="p.method" class="pay-row__pill-method">· {{ p.method }}</span>
                      </span>
                      <span v-else class="pay-row__pill pay-row__pill--due">Due</span>
                    </div>
                    <template v-if="callerCanEdit">
                      <button
                        v-if="p.paymentId != null"
                        type="button"
                        class="pay-row__delete"
                        :disabled="deletingPaymentId === p.paymentId"
                        :aria-label="`Delete this $${p.amount.toFixed(2)} payment`"
                        @click="askDeletePayment(p)"
                      >
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                          <path d="M3 4h10M6 4V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1M5 4l1 9a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1l1-9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
                        </svg>
                      </button>
                      <span v-else class="pay-row__delete pay-row__delete--spacer" aria-hidden="true"></span>
                    </template>
                  </div>
                </section>
              </div>
            </article>

            <!-- Communications -->
            <article v-else-if="activeTab === 'communications'" class="member-detail__card">
              <!-- Brief 101 thread view — swaps in when the admin clicks
                   any email row. Hides the list + header while a
                   conversation is active. -->
              <CommunicationThreadView
                v-if="expandedThreadCommId != null && clubStore.current?.id"
                :club-id="clubStore.current.id"
                :comm-id="expandedThreadCommId"
                :member-name="member?.name ?? null"
                :member-email="member?.email ?? null"
                @close="closeThread"
              />
              <template v-else>
              <!-- Loading / error / empty — rendered before the toolbar
                   so the admin isn't filtering an empty inbox. -->
              <div v-if="commsLoading && emailsFeed.length === 0" class="member-detail__card-empty">
                <CrmSkeleton shape="text" width="80%" height="14px" />
                <CrmSkeleton shape="text" width="60%" height="14px" />
                <CrmSkeleton shape="text" width="70%" height="14px" />
              </div>
              <div v-else-if="commsError" class="member-detail__card-empty">
                <CrmEmptyState
                  variant="error"
                  title="Couldn't load communications"
                  :description="commsError"
                  action-label="Try again"
                  @action="loadComms"
                />
              </div>
              <div v-else-if="emailsFeed.length === 0" class="member-detail__card-empty">
                <CrmEmptyState
                  variant="empty"
                  title="No emails sent yet"
                  description="Emails sent via Send email or bulk send will appear here."
                  :action-label="member.email ? 'Send an email' : null"
                  @action="sendEmail"
                />
              </div>

              <!-- Inbox (Paper 33a) — toolbar + dense thread-grouped rows.
                   Replaces the previous card grammar; each row is a thread
                   that opens into the ThreadView on click. -->
              <template v-else>
                <div class="inbox-toolbar">
                  <label class="inbox-search">
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <circle cx="7" cy="7" r="5" stroke="currentColor" stroke-width="1.5" />
                      <path d="M11 11l3 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
                    </svg>
                    <input
                      v-model="inboxSearch"
                      type="search"
                      placeholder="Search in this thread…"
                    />
                  </label>
                  <div class="inbox-filters">
                    <button
                      type="button"
                      class="inbox-filter"
                      :class="{ 'is-active': inboxFilter === 'all' }"
                      @click="inboxFilter = 'all'"
                    >All <span class="inbox-filter__count">{{ inboxCounts.all }}</span></button>
                    <button
                      type="button"
                      class="inbox-filter"
                      :class="{ 'is-active': inboxFilter === 'unread' }"
                      @click="inboxFilter = 'unread'"
                    >Unread <span class="inbox-filter__count inbox-filter__count--accent">{{ inboxCounts.unread }}</span></button>
                    <button
                      type="button"
                      class="inbox-filter"
                      :class="{ 'is-active': inboxFilter === 'from-member' }"
                      @click="inboxFilter = 'from-member'"
                    >From {{ member.name?.split(' ')[0] || 'member' }} <span class="inbox-filter__count">{{ inboxCounts.fromMember }}</span></button>
                    <button
                      type="button"
                      class="inbox-filter"
                      :class="{ 'is-active': inboxFilter === 'from-club' }"
                      @click="inboxFilter = 'from-club'"
                    >From club <span class="inbox-filter__count">{{ inboxCounts.fromClub }}</span></button>
                  </div>
                  <div class="inbox-sort">
                    <span>Sort · newest first</span>
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                  </div>
                </div>

                <ul class="inbox">
                  <li
                    v-for="r in visibleInboxRows"
                    :key="r.key"
                    class="inbox-row"
                    :class="{ 'inbox-row--unread': r.unread }"
                    tabindex="0"
                    @click="openThread(r.latest)"
                    @keydown.enter="openThread(r.latest)"
                  >
                    <span class="inbox-row__star" aria-hidden="true">
                      <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                        <path d="M8 2l1.9 4 4.1.5-3 3 .8 4.3L8 11.7 4.2 13.8 5 9.5l-3-3L6.1 6z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
                      </svg>
                    </span>
                    <div class="inbox-row__sender">
                      <span
                        class="inbox-row__avatar"
                        :class="{ 'inbox-row__avatar--inbound': r.latest.channel === 'email_inbound' }"
                      >{{ inboxSenderInitials(r) }}</span>
                      <span class="inbox-row__name">{{ inboxSenderName(r) }}</span>
                      <span
                        v-if="r.count > 1"
                        class="inbox-row__count"
                        :class="{ 'inbox-row__count--accent': r.unread }"
                      >{{ r.count }}</span>
                    </div>
                    <div class="inbox-row__content">
                      <span class="inbox-row__subject">{{ r.latest.subject || '(no subject)' }}</span>
                      <span class="inbox-row__preview">— {{ inboxPreview(r.latest) }}</span>
                    </div>
                    <div class="inbox-row__time">
                      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                        <path d="M3 3h6l4 4v6H3z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" />
                        <path d="M9 3v4h4" stroke="currentColor" stroke-width="1.3" />
                      </svg>
                      <span>{{ inboxTime(r) }}</span>
                    </div>
                  </li>
                </ul>

                <div v-if="visibleInboxRows.length === 0" class="inbox-empty">
                  No threads match that filter or search.
                </div>
              </template>
              </template>
            </article>

            <!-- Notes -->
            <article v-else-if="activeTab === 'notes'" class="member-detail__card">
              <header class="member-detail__card-head member-detail__card-head--stacked">
                <div class="member-detail__card-head-main">
                  <div class="member-detail__card-label">Notes</div>
                  <div v-if="notesFeed.length > 0" class="pay-counts">
                    <span class="pay-counts__total">
                      {{ notesFeed.length }}<span class="pay-counts__total-sub">· logged</span>
                    </span>
                  </div>
                </div>
                <button
                  v-if="callerCanEdit"
                  type="button"
                  class="btn btn--primary btn--sm"
                  @click="logNote"
                >
                  + Log a note
                </button>
              </header>

              <div v-if="notesFeed.length > 0" class="notes-filters">
                <button
                  type="button"
                  class="notes-filter"
                  :class="{ 'notes-filter--active': noteFilter === 'all' }"
                  @click="noteFilter = 'all'"
                >All <span class="notes-filter__count">{{ noteCounts.all }}</span></button>
                <button
                  v-for="t in NOTE_TYPE_FILTERS"
                  :key="t.value"
                  type="button"
                  class="notes-filter"
                  :class="{ 'notes-filter--active': noteFilter === t.value }"
                  @click="noteFilter = t.value"
                >{{ t.label }} <span class="notes-filter__count">{{ noteCounts[t.value] }}</span></button>
              </div>

              <div v-if="commsLoading && notesFeed.length === 0" class="member-detail__card-empty">
                <CrmSkeleton shape="text" width="80%" height="14px" />
                <CrmSkeleton shape="text" width="60%" height="14px" />
                <CrmSkeleton shape="text" width="70%" height="14px" />
              </div>
              <div v-else-if="commsError" class="member-detail__card-empty">
                <CrmEmptyState
                  variant="error"
                  title="Couldn't load notes"
                  :description="commsError"
                  action-label="Try again"
                  @action="loadComms"
                />
              </div>
              <div v-else-if="filteredNotes.length === 0" class="member-detail__card-empty">
                <CrmEmptyState
                  variant="empty"
                  :title="noteFilter === 'all' ? 'No notes yet' : 'No notes in this filter'"
                  :description="noteFilter === 'all' ? 'Log a call, meeting, or context so the next admin doesn\'t have to guess.' : 'Switch to All to see every note.'"
                  :action-label="noteFilter === 'all' && callerCanEdit ? 'Log a note' : null"
                  @action="logNote"
                />
              </div>
              <ul v-else class="notes-feed">
                <li v-for="c in filteredNotes" :key="c.communication_id" class="notes-row">
                  <div class="notes-row__rail">
                    <div class="notes-row__date-day">{{ noteDateDay(c) }}</div>
                    <div class="notes-row__date-sub">{{ noteDateRel(c) }}</div>
                  </div>
                  <div class="notes-row__body">
                    <div class="notes-row__head">
                      <div v-if="c.sent_by_name" class="notes-row__author">
                        <div class="notes-row__avatar">{{ senderInitials(c.sent_by_name) }}</div>
                        <div class="notes-row__author-stack">
                          <div class="notes-row__author-line">
                            <span class="notes-row__author-name">{{ c.sent_by_name }}</span>
                            <span class="notes-row__author-time">· {{ commsTime(c.sent_at) }}</span>
                          </div>
                          <span
                            class="notes-row__pill"
                            :class="`notes-row__pill--${c.note_type ?? 'general'}`"
                          >{{ noteTypeLabel(c.note_type) }}</span>
                        </div>
                      </div>
                      <div v-if="canEditNote(c) && editingNoteId !== c.communication_id" class="notes-row__actions">
                        <button
                          type="button"
                          class="notes-row__action"
                          aria-label="Edit note"
                          @click="startEditNote(c)"
                        >
                          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M11 2.5l2.5 2.5-8 8-3 .5.5-3 8-8z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>
                          Edit
                        </button>
                        <button
                          type="button"
                          class="notes-row__action notes-row__action--danger"
                          aria-label="Delete note"
                          @click="askDeleteNote(c)"
                        >
                          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 4h10M6 4V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1M5 4l1 9a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1l1-9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
                          Delete
                        </button>
                      </div>
                    </div>
                    <template v-if="editingNoteId === c.communication_id">
                      <div class="notes-row__editor">
                        <RichTextEditor
                          v-model="editNoteBody"
                          size="sm"
                          placeholder="Update this note…"
                          hide-image
                        />
                      </div>
                      <div class="notes-row__edit-actions">
                        <button type="button" class="btn btn--outline btn--sm" :disabled="editNoteSaving" @click="cancelEditNote">Cancel</button>
                        <button type="button" class="btn btn--primary btn--sm" :disabled="editNoteSaving || isBlankNoteHtml(editNoteBody)" @click="saveEditNote(c)">
                          <CrmSpinner v-if="editNoteSaving" size="sm" label="Saving" />
                          <span>{{ editNoteSaving ? 'Saving…' : 'Save' }}</span>
                        </button>
                      </div>
                    </template>
                    <div v-else class="notes-row__text" v-html="sanitizeEmailHtml(noteBodyHtml(c.body))" />
                  </div>
                </li>
              </ul>
            </article>
          </section>

          <!-- Right rail — sticky Profile summary that travels with every tab. -->
          <aside class="member-detail__rail">
            <article class="member-detail__profile">
              <header class="member-detail__profile-head">
                <div class="member-detail__card-label">Profile</div>
                <button v-if="callerCanEdit" type="button" class="btn btn--outline btn--sm" @click="openEdit">Edit</button>
              </header>

              <div class="profile-group">
                <div class="profile-group__eyebrow">Identity</div>
                <dl class="profile-grid">
                  <div class="profile-cell">
                    <dt>Email</dt>
                    <dd>{{ member.email || '—' }}</dd>
                  </div>
                  <div class="profile-cell">
                    <dt>Phone</dt>
                    <dd>{{ member.phone || '—' }}</dd>
                  </div>
                  <div class="profile-cell">
                    <dt>Date of birth</dt>
                    <dd>{{ member.dob ? fmtShort(member.dob) : '—' }}</dd>
                  </div>
                  <div class="profile-cell">
                    <dt>Address</dt>
                    <dd>{{ member.address || '—' }}</dd>
                  </div>
                </dl>
              </div>

              <div class="profile-group">
                <div class="profile-group__eyebrow">Roster</div>
                <dl class="profile-grid">
                  <div v-if="positionBadge" class="profile-cell">
                    <dt>Seat</dt>
                    <dd class="profile-seat">
                      <span class="committee-pill committee-pill--inline">{{ positionBadge.label }}</span>
                      <template v-if="member.title"> · {{ member.title }}</template>
                    </dd>
                  </div>
                  <div class="profile-cell">
                    <dt>Role</dt>
                    <dd class="profile-cap">{{ member.club_role }}</dd>
                  </div>
                  <div class="profile-cell">
                    <dt>Title</dt>
                    <dd>{{ member.title || '—' }}</dd>
                  </div>
                  <div class="profile-cell">
                    <dt>Position group</dt>
                    <dd class="profile-cap">{{ member.position_group }}</dd>
                  </div>
                  <div class="profile-cell">
                    <dt>Playing level</dt>
                    <dd>{{ member.playing_level ? `Grade ${member.playing_level}` : '—' }}</dd>
                  </div>
                  <div class="profile-cell">
                    <dt>Preferred position</dt>
                    <dd>{{ member.preferred_position || '—' }}</dd>
                  </div>
                  <div class="profile-cell">
                    <dt>Public directory</dt>
                    <dd>
                      <span class="profile-chip" :class="member.public_visible ? 'profile-chip--on' : 'profile-chip--off'">
                        {{ member.public_visible ? 'Visible' : 'Hidden' }}
                      </span>
                    </dd>
                  </div>
                  <div v-if="member.bio" class="profile-cell profile-cell--full">
                    <dt>Bio</dt>
                    <dd class="profile-bio">{{ member.bio }}</dd>
                  </div>
                </dl>
              </div>

              <div class="profile-group">
                <div class="profile-group__eyebrow">Membership</div>
                <dl class="profile-grid">
                  <div class="profile-cell">
                    <dt>Tier</dt>
                    <dd>{{ member.membership?.type_name || '—' }}</dd>
                  </div>
                  <div class="profile-cell">
                    <dt>Status</dt>
                    <dd class="profile-cap">{{ member.membership?.status || '—' }}</dd>
                  </div>
                  <div class="profile-cell">
                    <dt>Joined date</dt>
                    <dd>{{ member.joined_at ? fmtShort(member.joined_at) : '—' }}</dd>
                  </div>
                  <div class="profile-cell">
                    <dt>Payment due</dt>
                    <dd>{{ member.membership?.payment_due_date ? fmtShort(member.membership.payment_due_date) : '—' }}</dd>
                  </div>
                  <div class="profile-cell">
                    <dt>Last payment</dt>
                    <dd>
                      <template v-if="member.membership?.last_payment_date">
                        {{ fmtShort(member.membership.last_payment_date) }}<template v-if="member.membership.last_payment_amount">
                          · ${{ member.membership.last_payment_amount }}</template>
                      </template>
                      <template v-else>—</template>
                    </dd>
                  </div>
                  <div class="profile-cell">
                    <dt>Payment status</dt>
                    <dd class="profile-cap">{{ member.membership?.payment_status || '—' }}</dd>
                  </div>
                </dl>
              </div>
            </article>
          </aside>
        </div>
      </template>
    </div>

    <CrmModal
      :open="editOpen"
      eyebrow="Edit member"
      :title="member?.name ?? 'Member'"
      width="lg"
      @close="closeEdit"
    >
      <div v-if="editErrorBanner" class="edit-banner">{{ editErrorBanner }}</div>

      <section class="edit-section">
        <div class="edit-section__eyebrow">IDENTITY</div>
        <div class="edit-section__grid">
          <label class="edit-field">
            <span class="edit-field__label">Full name</span>
            <input v-model="editForm.name" type="text" class="edit-field__input" placeholder="Lisa Bentham" />
          </label>
          <label class="edit-field">
            <span class="edit-field__label">Email</span>
            <input
              v-model="editForm.email"
              type="email"
              class="edit-field__input"
              :class="{ 'edit-field__input--error': editFieldErrors.email }"
              placeholder="lisa@example.com"
            />
            <div v-if="editFieldErrors.email" class="edit-field__error">{{ editFieldErrors.email }}</div>
          </label>
          <label class="edit-field">
            <span class="edit-field__label">Phone</span>
            <input v-model="editForm.phone" type="tel" class="edit-field__input" placeholder="+64 21 …" />
          </label>
          <div class="edit-field">
            <span class="edit-field__label">Date of birth</span>
            <TornyDatePicker
              v-model="editForm.dob"
              placeholder="Date of birth"
            />
            <div v-if="editFieldErrors.dob" class="edit-field__error">{{ editFieldErrors.dob }}</div>
          </div>
          <label class="edit-field edit-field--full">
            <span class="edit-field__label">Address</span>
            <input v-model="editForm.address" type="text" class="edit-field__input" placeholder="12 Main St, Wellington" />
          </label>
        </div>
      </section>

      <section class="edit-section">
        <div class="edit-section__eyebrow">ROSTER</div>
        <div class="edit-section__grid">
          <label class="edit-field">
            <span class="edit-field__label">Role</span>
            <select v-model="editForm.role" class="edit-field__input">
              <option value="player">Player</option>
              <option value="committee">Committee</option>
              <option value="admin">Admin</option>
            </select>
          </label>
          <label class="edit-field">
            <span class="edit-field__label">Title</span>
            <input v-model="editForm.title" type="text" class="edit-field__input" placeholder="Secretary" />
          </label>
          <label class="edit-field">
            <span class="edit-field__label">
              Position group
              <span
                v-if="editFormPositionBadge"
                class="committee-pill committee-pill--inline edit-field__label-pill"
              >{{ editFormPositionBadge.label }}</span>
            </span>
            <select v-model="editForm.position_group" class="edit-field__input">
              <option v-for="g in POSITION_GROUP_OPTIONS" :key="g.value" :value="g.value">{{ g.label }}</option>
            </select>
            <span class="edit-field__hint">
              <template v-if="editFormPositionBadge">{{ editFormPositionBadge.label }} seats appear on the roster list and the member record with a {{ editFormPositionBadge.label }} badge.</template>
              <template v-else>Member sits outside the committee. Pick Board, Committee, or Staff to flag them.</template>
            </span>
          </label>
          <label class="edit-field">
            <span class="edit-field__label">Playing level</span>
            <select v-model="editForm.playing_level" class="edit-field__input">
              <option value="">—</option>
              <option v-for="l in PLAYING_LEVELS" :key="l" :value="l">{{ l }}</option>
            </select>
          </label>
          <label class="edit-field">
            <span class="edit-field__label">Preferred position</span>
            <select v-model="editForm.preferred_position" class="edit-field__input">
              <option value="">—</option>
              <option v-for="p in PREFERRED_POSITIONS" :key="p" :value="p">{{ p }}</option>
            </select>
          </label>
          <label class="edit-field edit-check">
            <input v-model="editForm.public_visible" type="checkbox" />
            <span>Show on the public directory</span>
          </label>
          <label class="edit-field edit-field--full">
            <span class="edit-field__label">Bio</span>
            <textarea v-model="editForm.bio" class="edit-field__input edit-field__textarea" rows="3" maxlength="500" placeholder="Public bio shown on the player profile." />
          </label>
        </div>
      </section>

      <!-- Brief 148 — custom facets. Only renders when the club has at
           least one active facet; the admin is free to add + manage
           them in Settings → Custom fields. -->
      <section v-if="clubFacets.length > 0" class="edit-section">
        <div class="edit-section__eyebrow">CUSTOM FIELDS</div>
        <div class="edit-section__grid">
          <template v-for="facet in clubFacets" :key="facet.facet_id">
            <!-- Text / long text -->
            <label v-if="facet.input_type === 'text'" class="edit-field">
              <span class="edit-field__label">
                {{ facet.label }}<span v-if="facet.required" class="edit-field__req">*</span>
              </span>
              <input
                :value="facetToInputValue(editFacetValues[facet.slug])"
                type="text"
                maxlength="500"
                class="edit-field__input"
                @input="editFacetValues[facet.slug] = ($event.target as HTMLInputElement).value"
              />
              <span v-if="facet.helper_text" class="edit-field__hint">{{ facet.helper_text }}</span>
            </label>
            <label v-else-if="facet.input_type === 'long_text'" class="edit-field edit-field--full">
              <span class="edit-field__label">
                {{ facet.label }}<span v-if="facet.required" class="edit-field__req">*</span>
              </span>
              <textarea
                :value="facetToInputValue(editFacetValues[facet.slug])"
                maxlength="500"
                rows="3"
                class="edit-field__input edit-field__textarea"
                @input="editFacetValues[facet.slug] = ($event.target as HTMLTextAreaElement).value"
              />
              <span v-if="facet.helper_text" class="edit-field__hint">{{ facet.helper_text }}</span>
            </label>
            <!-- Select / radio — same single-value dropdown -->
            <label v-else-if="facet.input_type === 'select' || facet.input_type === 'radio'" class="edit-field">
              <span class="edit-field__label">
                {{ facet.label }}<span v-if="facet.required" class="edit-field__req">*</span>
              </span>
              <select
                :value="facetToInputValue(editFacetValues[facet.slug])"
                class="edit-field__input"
                @change="editFacetValues[facet.slug] = ($event.target as HTMLSelectElement).value"
              >
                <option value="">—</option>
                <option v-for="opt in facet.options" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
              </select>
              <span v-if="facet.helper_text" class="edit-field__hint">{{ facet.helper_text }}</span>
            </label>
            <!-- Multi-select / checkboxes — simple checkbox stack -->
            <div v-else-if="facet.input_type === 'multi_select' || facet.input_type === 'checkboxes'" class="edit-field edit-field--full">
              <span class="edit-field__label">
                {{ facet.label }}<span v-if="facet.required" class="edit-field__req">*</span>
              </span>
              <div class="edit-field__checks">
                <label v-for="opt in facet.options" :key="opt.value" class="edit-field__check">
                  <input
                    type="checkbox"
                    :value="opt.value"
                    :checked="Array.isArray(editFacetValues[facet.slug]) && (editFacetValues[facet.slug] as string[]).includes(opt.value)"
                    @change="toggleFacetCheck(facet.slug, opt.value, ($event.target as HTMLInputElement).checked)"
                  />
                  <span>{{ opt.label }}</span>
                </label>
              </div>
              <span v-if="facet.helper_text" class="edit-field__hint">{{ facet.helper_text }}</span>
            </div>
            <!-- Number -->
            <label v-else-if="facet.input_type === 'number'" class="edit-field">
              <span class="edit-field__label">
                {{ facet.label }}<span v-if="facet.required" class="edit-field__req">*</span>
              </span>
              <input
                :value="facetToInputValue(editFacetValues[facet.slug])"
                type="number"
                class="edit-field__input"
                @input="editFacetValues[facet.slug] = ($event.target as HTMLInputElement).value === '' ? '' : Number(($event.target as HTMLInputElement).value)"
              />
              <span v-if="facet.helper_text" class="edit-field__hint">{{ facet.helper_text }}</span>
            </label>
            <!-- Date -->
            <label v-else-if="facet.input_type === 'date'" class="edit-field">
              <span class="edit-field__label">
                {{ facet.label }}<span v-if="facet.required" class="edit-field__req">*</span>
              </span>
              <input
                :value="facetToInputValue(editFacetValues[facet.slug])"
                type="date"
                class="edit-field__input"
                @input="editFacetValues[facet.slug] = ($event.target as HTMLInputElement).value"
              />
              <span v-if="facet.helper_text" class="edit-field__hint">{{ facet.helper_text }}</span>
            </label>
            <!-- Boolean toggle -->
            <label v-else-if="facet.input_type === 'boolean'" class="edit-field edit-field--inline">
              <input
                type="checkbox"
                :checked="!!editFacetValues[facet.slug]"
                @change="editFacetValues[facet.slug] = ($event.target as HTMLInputElement).checked"
              />
              <span>
                {{ facet.label }}
                <span v-if="facet.required" class="edit-field__req">*</span>
              </span>
            </label>
          </template>
        </div>
      </section>

      <section class="edit-section">
        <div class="edit-section__eyebrow">BILLING</div>
        <div class="edit-section__grid">
          <label class="edit-field">
            <span class="edit-field__label">Membership tier</span>
            <select v-model.number="editForm.membership_type_id" class="edit-field__input">
              <option :value="null">No tier assigned</option>
              <option v-for="t in tiers" :key="t.id" :value="t.id">{{ t.type_name }}</option>
            </select>
          </label>
          <label class="edit-field">
            <span class="edit-field__label">Status</span>
            <select v-model="editForm.status" class="edit-field__input">
              <option value="">—</option>
              <option v-for="s in MEMBERSHIP_STATUS_OPTIONS" :key="s.value" :value="s.value">{{ s.label }}</option>
            </select>
          </label>
          <div class="edit-field">
            <span class="edit-field__label">Joined date</span>
            <TornyDatePicker
              v-model="editForm.joined_date"
              placeholder="Joined date"
            />
            <div v-if="editFieldErrors.joined_date" class="edit-field__error">{{ editFieldErrors.joined_date }}</div>
          </div>
          <div class="edit-field">
            <span class="edit-field__label">Payment due date</span>
            <TornyDatePicker
              v-model="editForm.payment_due_date"
              placeholder="Payment due date"
            />
            <div v-if="editFieldErrors.payment_due_date" class="edit-field__error">{{ editFieldErrors.payment_due_date }}</div>
          </div>
        </div>
      </section>

      <template #footer>
        <button
          v-if="callerCanEdit"
          type="button"
          class="btn btn--danger-ghost"
          :disabled="editSaving"
          @click="askRemoveMember"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3 4h10M6 4V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1M5 4l1 9a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1l1-9" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
          Remove member
        </button>
        <button type="button" class="btn btn--outline" :disabled="editSaving" @click="closeEdit">Cancel</button>
        <button type="button" class="btn btn--primary" :disabled="editSaving" @click="submitEdit">
          <CrmSpinner v-if="editSaving" size="sm" label="Saving" />
          <span>{{ editSaving ? 'Saving…' : 'Save changes' }}</span>
        </button>
      </template>
    </CrmModal>

    <LogNoteModal
      :open="logNoteOpen"
      :club-id="clubStore.current?.id ?? null"
      :member="member"
      @close="logNoteOpen = false"
      @saved="onNoteSaved"
    />

    <!-- Brief 131 — the member-record quick-reply flow sends in plain
         mode so the email arrives like a one-to-one Gmail reply (body +
         signature, no club chrome). MembersView's bulk compose and
         ComposeView stay branded by omitting template-mode. -->
    <SendEmailModal
      :open="sendEmailOpen"
      :club-id="clubStore.current?.id ?? null"
      :member="member"
      template-mode="plain"
      @close="sendEmailOpen = false"
      @sent="onEmailSent"
    />

    <RecordPaymentModal
      :open="recordPayOpen"
      :club-id="clubStore.current?.id ?? null"
      :member="member"
      @close="recordPayOpen = false"
      @recorded="onPaymentRecorded"
    />

    <CrmModal
      :open="confirmDeleteRow != null"
      eyebrow="Payment"
      title="Delete this payment?"
      width="sm"
      @close="cancelDeletePayment"
    >
      <p v-if="confirmDeleteRow" class="confirm-delete__body">
        <span class="confirm-delete__lead">${{ confirmDeleteRow.amount.toFixed(2) }}<template v-if="confirmDeleteRow.method"> · {{ confirmDeleteRow.method }}</template></span>
        <span v-if="confirmDeleteRow.dateDay" class="confirm-delete__date">{{ confirmDeleteRow.dateDay }}<template v-if="confirmDeleteRow.dateYear"> {{ confirmDeleteRow.dateYear }}</template></span>
      </p>
      <p class="confirm-delete__meta">
        <template v-if="confirmDeleteRow">The season total will drop by ${{ confirmDeleteRow.amount.toFixed(2) }} and the member's payment status will recalculate from the remaining rows.</template>
      </p>
      <p class="confirm-delete__meta confirm-delete__meta--muted">
        The payment stays in the audit log — it's soft-deleted, not permanently erased.
      </p>

      <template #footer>
        <button
          type="button"
          class="btn btn--outline"
          :disabled="deletingPaymentId != null"
          @click="cancelDeletePayment"
        >
          Cancel
        </button>
        <button
          type="button"
          class="btn btn--primary confirm-delete__danger"
          :disabled="deletingPaymentId != null"
          @click="confirmDeletePayment"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M3 4h10M6 4V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1M5 4l1 9a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1l1-9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          {{ deletingPaymentId != null ? 'Deleting…' : 'Delete payment' }}
        </button>
      </template>
    </CrmModal>

    <CrmModal
      :open="confirmDeleteNote != null"
      eyebrow="Note"
      title="Delete this note?"
      width="sm"
      @close="cancelDeleteNote"
    >
      <p v-if="confirmDeleteNote" class="confirm-delete__body">
        <span class="confirm-delete__lead">
          {{ confirmDeleteNote.note_type ? noteTypeLabel(confirmDeleteNote.note_type) : 'Note' }}
          <template v-if="confirmDeleteNote.sent_by_name"> · {{ confirmDeleteNote.sent_by_name }}</template>
        </span>
        <span class="confirm-delete__date">{{ commsTime(confirmDeleteNote.occurred_at ?? confirmDeleteNote.sent_at) }}</span>
      </p>
      <p v-if="confirmDeleteNote?.body" class="confirm-delete__meta">
        “{{ confirmDeleteNote.body.length > 160 ? confirmDeleteNote.body.slice(0, 160) + '…' : confirmDeleteNote.body }}”
      </p>
      <p class="confirm-delete__meta confirm-delete__meta--muted">
        The note disappears from this timeline. It's soft-deleted on the backend, so admins with database access can restore it if needed.
      </p>

      <template #footer>
        <button
          type="button"
          class="btn btn--outline"
          :disabled="deletingNoteId != null"
          @click="cancelDeleteNote"
        >
          Cancel
        </button>
        <button
          type="button"
          class="btn btn--primary confirm-delete__danger"
          :disabled="deletingNoteId != null"
          @click="doDeleteNote"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M3 4h10M6 4V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1M5 4l1 9a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1l1-9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          {{ deletingNoteId != null ? 'Deleting…' : 'Delete note' }}
        </button>
      </template>
    </CrmModal>

    <CrmModal
      :open="confirmRemoveOpen"
      eyebrow="Member"
      :title="`Remove ${member?.name ?? 'this member'}?`"
      width="sm"
      @close="cancelRemoveMember"
    >
      <p v-if="member" class="confirm-delete__body">
        <span class="confirm-delete__lead">{{ member.name }}</span>
        <span v-if="member.email" class="confirm-delete__date">{{ member.email }}</span>
      </p>
      <p class="confirm-delete__meta">
        They'll move to the Lapsed roster. Their payment history, notes, and communications stay for the audit trail — you can re-link them later from Members → Add if they come back.
      </p>
      <p class="confirm-delete__meta confirm-delete__meta--muted">
        Soft delete only. The member record isn't erased.
      </p>

      <template #footer>
        <button
          type="button"
          class="btn btn--outline"
          :disabled="removing"
          @click="cancelRemoveMember"
        >
          Cancel
        </button>
        <button
          type="button"
          class="btn btn--primary confirm-delete__danger"
          :disabled="removing"
          @click="confirmRemoveMember"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M3 4h10M6 4V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1M5 4l1 9a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1l1-9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          {{ removing ? 'Removing…' : 'Remove member' }}
        </button>
      </template>
    </CrmModal>
  </div>
</template>

<style scoped>
.member-detail { display: flex; flex-direction: column; width: 100%; max-width: 1280px; min-width: 0; }

/* Sub-header — sticky under the app shell topbar. */
.member-detail__topbar {
  position: sticky; top: 0; z-index: 4;
  display: flex; align-items: center; gap: 20px;
  padding: 14px 4px;
  border-bottom: 1px solid var(--color-hairline);
  background: var(--color-surface);
}
.member-detail__crumbs { display: flex; align-items: center; gap: 8px; font-family: var(--font-body); font-size: 11px; font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase; flex-shrink: 0; }
.member-detail__crumb-back { background: none; border: 0; color: var(--color-fog); cursor: pointer; font: inherit; letter-spacing: inherit; text-transform: inherit; padding: 0; }
.member-detail__crumb-back:hover { color: var(--color-ink); }
.member-detail__crumb-divider { color: var(--color-hairline); }
.member-detail__crumb-current { color: var(--color-ink); }

.member-detail__nav { display: flex; align-items: center; gap: 6px; }
.member-detail__nav-btn { width: 32px; height: 32px; border-radius: 8px; background: #fff; border: 1px solid var(--color-hairline); color: var(--color-ink); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; padding: 0; }
.member-detail__nav-btn:hover:not(:disabled) { background: var(--color-surface); }
.member-detail__nav-btn:disabled { opacity: 0.35; cursor: not-allowed; }
.member-detail__nav-pos { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); margin-left: 6px; }

.member-detail__actions { display: flex; align-items: center; gap: 8px; margin-left: auto; }
.btn { display: inline-flex; align-items: center; gap: 6px; padding: 8px 16px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; border: 0; white-space: nowrap; }
.btn--sm { padding: 6px 12px; font-size: 12px; }
.btn--ghost { background: #fff; color: var(--color-ink); border: 1px solid var(--color-hairline); }
.btn--ghost:hover:not(:disabled) { background: var(--color-surface); }
.btn--outline { background: #fff; color: var(--color-ink); border: 1px solid var(--color-hairline); }
.btn--outline:hover:not(:disabled) { background: var(--color-surface); }
.btn--outline:disabled { opacity: 0.5; cursor: not-allowed; }
.btn--primary { background: var(--color-ink); color: #fff; padding: 8px 16px; transition: background 0.15s ease; }
.btn--primary:hover:not(:disabled) { background: var(--color-graphite); }
.btn--primary:disabled { opacity: 0.5; cursor: not-allowed; }
.btn--danger-ghost { background: transparent; color: #991B1B; margin-right: auto; }
.btn--danger-ghost:hover:not(:disabled) { background: #FEE2E2; }
.btn--danger-ghost:disabled { opacity: 0.5; cursor: not-allowed; }

/* Body layout */
.member-detail__body { padding-top: 20px; display: flex; flex-direction: column; gap: 20px; }

/* Hero */
.member-detail__hero {
  display: flex; gap: 24px; align-items: flex-start;
  padding: 24px 28px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 16px;
}
.member-detail__avatar-wrap { display: flex; flex-direction: column; align-items: center; gap: 6px; flex-shrink: 0; }
.member-detail__avatar {
  position: relative;
  width: 88px; height: 88px; border-radius: 999px;
  background: var(--color-graphite); color: #fff;
  display: inline-flex; align-items: center; justify-content: center;
  font-family: var(--font-display); font-size: 28px; font-weight: 700; letter-spacing: -0.01em;
  flex-shrink: 0; overflow: hidden;
  border: 0; padding: 0; cursor: default;
}
.member-detail__avatar--editable { cursor: pointer; }
.member-detail__avatar--editable:hover .member-detail__avatar-camera { opacity: 1; }
.member-detail__avatar--busy { opacity: 0.6; cursor: wait; }
.member-detail__avatar--image { background: var(--color-surface); }
.member-detail__avatar img { width: 100%; height: 100%; object-fit: cover; display: block; }
.member-detail__avatar-camera {
  position: absolute; inset: 0;
  display: inline-flex; align-items: center; justify-content: center;
  background: rgba(10, 10, 11, 0.5); color: #fff;
  border-radius: 999px;
  opacity: 0; transition: opacity 0.15s ease;
}
.member-detail__avatar-spin {
  position: absolute; inset: 0;
  display: inline-flex; align-items: center; justify-content: center;
  background: rgba(10, 10, 11, 0.55); color: #fff;
  border-radius: 999px;
  animation: member-detail__avatar-spin 0.8s linear infinite;
}
@keyframes member-detail__avatar-spin {
  from { transform: rotate(0deg); }
  to   { transform: rotate(360deg); }
}
.member-detail__avatar-input { display: none; }

.member-detail__hero-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
.member-detail__hero-line { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.member-detail__name { font-family: var(--font-display); font-size: 32px; font-weight: 700; letter-spacing: -0.02em; color: var(--color-ink); margin: 0; line-height: 1.05; }

.member-detail__hero-contact { display: flex; gap: 20px; flex-wrap: wrap; font-family: var(--font-body); font-size: 13px; color: var(--color-fog); }
.member-detail__contact-item { display: inline-flex; align-items: center; gap: 6px; color: var(--color-fog); }
.member-detail__contact-item a { color: var(--color-ink); text-decoration: none; }
.member-detail__contact-item a:hover { text-decoration: underline; }

.member-detail__hero-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; font-family: var(--font-body); font-size: 12px; color: var(--color-fog); }
.member-detail__tier { padding: 3px 10px; border-radius: 999px; background: var(--color-accent-soft); color: var(--color-accent); font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; }
.member-detail__meta-dot { opacity: 0.5; }
.member-detail__fee { font-family: var(--font-mono); font-size: 11px; }
.member-detail__member-no { font-family: var(--font-mono); font-size: 11px; }

.member-detail__owing { text-align: right; flex-shrink: 0; min-width: 140px; padding-left: 12px; border-left: 1px solid var(--color-hairline); align-self: stretch; display: flex; flex-direction: column; justify-content: center; gap: 4px; }
.member-detail__owing-label { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); }
.member-detail__owing-value { font-family: var(--font-display); font-size: 40px; font-weight: 700; letter-spacing: -0.02em; color: var(--color-ink); line-height: 1; }
.member-detail__owing-value--danger { color: var(--color-danger); }
.member-detail__owing-sub { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); }

/* Standing pill (re-uses tokens from MembersView) */
.standing-pill { display: inline-block; padding: 3px 10px; border-radius: 999px; font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; white-space: nowrap; }
.committee-pill { display: inline-block; padding: 3px 10px; border-radius: 999px; background: var(--color-ink); color: #fff; font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; white-space: nowrap; }
.committee-pill--inline { margin-right: 4px; }
.standing-pill--paid    { background: #DCFCE7; color: #14532D; }
.standing-pill--due     { background: #FEF3C7; color: #92400E; }
.standing-pill--overdue { background: #FEE2E2; color: #991B1B; }
.standing-pill--waived  { background: var(--color-surface); color: var(--color-graphite); border: 1px solid var(--color-hairline); }
.standing-pill--partial { background: #FFEDD5; color: var(--color-feature-tangerine); }
.standing-pill--invited { background: var(--color-accent-soft); color: var(--color-accent); }
.standing-pill--lapsed  { background: var(--color-surface); color: var(--color-fog); border: 1px solid var(--color-hairline); }
.standing-pill--prospect { background: var(--color-surface); color: var(--color-graphite); border: 1px dashed var(--color-fog); }
.standing-pill--visitor { background: #FEF3C7; color: #78350F; }
.standing-pill--none    { background: var(--color-surface); color: var(--color-mute); border: 1px dashed var(--color-hairline); }

/* Body columns */
.member-detail__cols { display: grid; grid-template-columns: 2fr 1fr; gap: 20px; align-items: flex-start; min-width: 0; }
.member-detail__main { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.member-detail__rail { display: flex; flex-direction: column; gap: 16px; position: sticky; top: 96px; min-width: 0; }

/* Tabs */
.member-detail__tabs { display: inline-flex; align-items: center; gap: 2px; border-bottom: 1px solid var(--color-hairline); padding: 0 4px; }
.member-detail__tab { background: none; border: 0; padding: 12px 4px; margin-right: 20px; font-family: var(--font-body); font-size: 14px; font-weight: 500; color: var(--color-fog); cursor: pointer; border-bottom: 2px solid transparent; margin-bottom: -1px; }
.member-detail__tab:hover { color: var(--color-ink); }
.member-detail__tab.is-active { color: var(--color-ink); font-weight: 600; border-bottom-color: var(--color-ink); }

/* Card */
.member-detail__card { background: #fff; border: 1px solid var(--color-hairline); border-radius: 14px; padding: 20px 22px; overflow: hidden; }
.member-detail__card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 14px; }
.member-detail__card-label { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); }
.member-detail__card-hint { font-family: var(--font-body); font-size: 11px; color: var(--color-mute); font-style: italic; }
.member-detail__view-all { background: none; border: 0; color: var(--color-accent); font-family: var(--font-body); font-size: 12px; font-weight: 600; cursor: pointer; padding: 0; }
.member-detail__view-all:disabled { opacity: 0.5; cursor: not-allowed; }

.member-detail__card-empty { padding: 8px 0; }

/* Communications tab — stacked header with aggregate counts */
.member-detail__card-head--stacked { align-items: flex-start; }
.member-detail__card-head-main { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.comms-counts { display: flex; align-items: center; flex-wrap: wrap; gap: 14px; font-family: var(--font-body); font-size: 12px; color: var(--color-fog); }
.comms-counts__total { font-family: var(--font-display); font-size: 24px; font-weight: 600; letter-spacing: -0.02em; color: var(--color-ink); line-height: 1; }
.comms-counts__total-sub { color: var(--color-mute); font-weight: 400; font-size: 14px; letter-spacing: 0; }
.comms-counts__pip { display: inline-flex; align-items: center; gap: 6px; }
.comms-counts__dot { width: 6px; height: 6px; border-radius: 999px; background: currentColor; }
.comms-counts__pip--ok      { color: #2E5D3C; }
.comms-counts__pip--engaged { color: #1E40AF; }
.comms-counts__pip--mute    { color: var(--color-mute); }

/* Communications + notes feed */
.comms-feed { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
.comms-feed > li + li { border-top: 1px solid var(--color-hairline); }

/* Email row — Paper design 33b: avatar · subject + meta w/ delivery chips · chevron. */
.comms-row { display: flex; align-items: flex-start; gap: 14px; padding: 18px 0; cursor: pointer; transition: background 0.12s ease; }
.comms-row:hover,
.comms-row:focus-visible { outline: none; background: var(--color-surface); margin: 0 -24px; padding-left: 24px; padding-right: 24px; }
.comms-row__avatar { width: 36px; height: 36px; flex-shrink: 0; border-radius: 999px; background: #EDE9FE; color: #5B21B6; display: flex; align-items: center; justify-content: center; font-family: var(--font-display); font-size: 13px; font-weight: 600; letter-spacing: 0; }
.comms-row__avatar--fail   { background: #FEE2E2; color: #991B1B; }
.comms-row__avatar--system { background: #DCFCE7; color: #14532D; }
.comms-row__body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 6px; }
.comms-row__subject { font-family: var(--font-body); font-size: 15px; font-weight: 600; color: var(--color-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.comms-row__meta { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; font-family: var(--font-body); font-size: 11px; color: var(--color-fog); }
.comms-row__meta-text { display: inline-flex; align-items: center; gap: 6px; }
.comms-row__meta-dot { color: var(--color-mute); }
.comms-row__chips { display: inline-flex; align-items: center; gap: 10px; margin-left: auto; }
.comms-row__chevron { flex-shrink: 0; color: var(--color-mute); font-size: 18px; line-height: 36px; align-self: center; }

/* ── comms-card (brief 100 Paper redesign) ────────────────────
 * Grid: left date rail (90px) + body (1fr). Shared by outbound
 * (click-to-open) and inbound (expanded with body + Reply). */
.comms-card {
  display: grid;
  grid-template-columns: 90px 1fr;
  gap: 18px;
  padding: 18px 20px;
  margin: 0;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 12px;
  cursor: pointer;
  transition: border-color 0.12s ease, box-shadow 0.12s ease;
}
.comms-card:not(.comms-card--inbound):hover,
.comms-card:not(.comms-card--inbound):focus-visible {
  outline: none;
  border-color: var(--color-ink);
  box-shadow: 0 4px 12px -8px rgba(10, 10, 11, 0.15);
}
.comms-feed > li + li { margin-top: 10px; border-top: 0; }

.comms-card__rail { display: flex; flex-direction: column; gap: 2px; padding-top: 2px; }
.comms-card__day {
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 600;
  color: var(--color-ink);
}
.comms-card__rel {
  font-family: var(--font-body);
  font-size: 11px;
  color: var(--color-fog);
}
.comms-card__pill {
  margin-top: 8px;
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  width: fit-content;
  border-radius: 999px;
  font-family: var(--font-body);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.comms-card__pill--sent { background: #EDE9FE; color: #5B21B6; }
.comms-card__pill--inbound { background: #DBEAFE; color: #1E40AF; }
.comms-card__pill--meeting { background: #DCFCE7; color: #14532D; }

.comms-card__body { min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.comms-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}
.comms-card__sender {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-wrap: wrap;
}
.comms-card__avatar {
  width: 26px;
  height: 26px;
  flex-shrink: 0;
  border-radius: 999px;
  background: var(--color-ink);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-display);
  font-size: 10px;
  font-weight: 700;
}
.comms-card__avatar--inbound { background: var(--color-accent-soft, #DBEAFE); color: #1E40AF; }
.comms-card__avatar--fail { background: #FEE2E2; color: #991B1B; }
.comms-card__avatar--system { background: #DCFCE7; color: #14532D; }
.comms-card__sender-name {
  font-family: var(--font-body);
  font-size: 14px;
  font-weight: 600;
  color: var(--color-ink);
}
.comms-card__sender-email {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--color-fog);
}
.comms-card__matched {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 7px;
  border-radius: 999px;
  background: #fafaf7;
  border: 1px solid var(--color-hairline);
  font-family: var(--font-body);
  font-size: 10px;
  font-weight: 600;
  color: var(--color-fog);
}
.comms-card__reply {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.comms-card__chevron {
  flex-shrink: 0;
  color: var(--color-mute);
  font-size: 22px;
  line-height: 1;
  align-self: center;
}
.comms-card__subject {
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--color-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.comms-card__meta {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  font-family: var(--font-body);
  font-size: 11px;
  color: var(--color-fog);
}
.comms-card__meta-dot { color: var(--color-mute); }
.comms-card__meta-mono { font-family: var(--font-mono); }
.comms-card__chips { display: inline-flex; align-items: center; gap: 10px; }

/* Inbound card body preview — plain-text excerpt of the email. Kept
 * short so a long thread doesn't blow out the timeline. */
.comms-card--inbound {
  cursor: default;
  border-color: var(--color-ink);
  box-shadow: 0 8px 24px -14px rgba(10, 10, 11, 0.18);
}
.comms-card__content {
  margin-top: 4px;
  padding: 12px 14px;
  background: #fafaf7;
  border-radius: 10px;
  font-family: var(--font-body);
  font-size: 13px;
  line-height: 1.55;
  color: var(--color-graphite);
  white-space: pre-wrap;
  display: -webkit-box;
  -webkit-line-clamp: 6;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.comms-card__content--muted { color: var(--color-fog); font-style: italic; }
.comms-card--fail .comms-card__pill--sent { background: #FEE2E2; color: #991B1B; }

.comms-feed__chip { display: inline-flex; align-items: center; gap: 5px; font-family: var(--font-body); font-size: 11px; font-weight: 600; }
.comms-feed__chip--ok      { color: #14532D; }
.comms-feed__chip--engaged { color: #1E40AF; }
.comms-feed__chip--fail    { color: #991B1B; }
.comms-feed__chip--pending { color: var(--color-mute); }
.comms-feed__chip-time { font-family: var(--font-mono); font-weight: 500; letter-spacing: 0.02em; }
.comms-feed__chip-suffix { color: var(--color-fog); font-weight: 500; }

/* Notes feed — Paper design 33c */
.notes-filters { display: flex; align-items: center; gap: 8px; padding: 14px 0; border-top: 1px solid var(--color-hairline); border-bottom: 1px solid var(--color-hairline); margin: 0 0 4px; flex-wrap: wrap; }
.notes-filter { display: inline-flex; align-items: center; height: 26px; padding: 0 12px; border-radius: 999px; background: #fff; color: var(--color-ink); border: 1px solid var(--color-hairline); font-family: var(--font-body); font-size: 12px; font-weight: 500; cursor: pointer; }
.notes-filter:hover { background: var(--color-surface); }
.notes-filter--active { background: var(--color-ink); color: #fff; border-color: var(--color-ink); }
/* Hovering the already-selected filter flips to a white chip with ink
 * text — reads as a "click to switch" affordance and keeps the count
 * fully legible. */
.notes-filter--active:hover { background: #fff; color: var(--color-ink); border-color: var(--color-ink); }
.notes-filter__count { margin-left: 4px; color: var(--color-fog); }
.notes-filter--active .notes-filter__count { color: rgba(255,255,255,0.6); }
.notes-filter--active:hover .notes-filter__count { color: var(--color-ink); }

.notes-feed { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; }
.notes-feed > li + li { border-top: 1px solid var(--color-hairline); }
.notes-row { display: flex; gap: 16px; padding: 20px 0; }
.notes-row__rail { width: 76px; flex-shrink: 0; display: flex; flex-direction: column; gap: 4px; }
.notes-row__date-day { font-family: var(--font-mono); font-size: 11px; font-weight: 600; color: var(--color-ink); letter-spacing: 0.02em; }
.notes-row__date-sub { font-family: var(--font-mono); font-size: 10px; color: var(--color-fog); letter-spacing: 0.02em; }
.notes-row__pill { display: inline-flex; align-items: center; height: 18px; padding: 0 8px; border-radius: 999px; font-family: var(--font-body); font-size: 9px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; width: fit-content; white-space: nowrap; }
.notes-row__pill--call          { background: #F3E8FF; color: #5B21B6; }
.notes-row__pill--meeting       { background: #DCFCE7; color: #14532D; }
.notes-row__pill--visit         { background: #DBEAFE; color: #1E40AF; }
.notes-row__pill--text_whatsapp { background: #FFEDD5; color: #9A3412; }
.notes-row__pill--general       { background: var(--color-surface); color: var(--color-ink); border: 1px solid var(--color-hairline); }
.notes-row__body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 10px; }
.notes-row__head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.notes-row__author { display: inline-flex; align-items: flex-start; gap: 10px; font-family: var(--font-body); font-size: 13px; font-weight: 500; color: var(--color-ink); }
.notes-row__avatar { width: 24px; height: 24px; flex-shrink: 0; border-radius: 999px; background: #EDE9FE; color: #5B21B6; display: flex; align-items: center; justify-content: center; font-family: var(--font-display); font-size: 10px; font-weight: 600; margin-top: 1px; }
.notes-row__author-stack { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.notes-row__author-line { display: inline-flex; align-items: baseline; gap: 6px; }
.notes-row__author-name { font-weight: 600; }
.notes-row__author-time { color: var(--color-fog); font-weight: 400; font-size: 12px; }
.notes-row__actions { display: inline-flex; align-items: center; gap: 8px; margin-left: auto; }
.notes-row__action {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 12px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 999px;
  color: var(--color-ink);
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.notes-row__action:hover { background: var(--color-surface); border-color: var(--color-ink); }
.notes-row__action--danger { color: #991B1B; }
.notes-row__action--danger:hover { background: #FEE2E2; border-color: #991B1B; color: #991B1B; }
.notes-row__text { font-family: var(--font-body); font-size: 15px; line-height: 1.55; color: var(--color-ink); }
.notes-row__text :deep(p) { margin: 0 0 8px; font-size: 15px; line-height: 1.55; color: var(--color-ink); }
.notes-row__text :deep(p:last-child) { margin-bottom: 0; }
.notes-row__text :deep(a) { color: var(--color-accent, #2563eb); }
.notes-row__text :deep(ul),
.notes-row__text :deep(ol) { padding-left: 22px; margin: 0 0 8px; }
.notes-row__text :deep(li) { margin: 2px 0; }
.notes-row__text :deep(h2) { font-family: var(--font-display); font-size: 16px; margin: 6px 0; }
.notes-row__text :deep(h3) { font-family: var(--font-display); font-size: 14px; margin: 6px 0; }
.notes-row__editor {
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  background: #fff;
  overflow: hidden;
}
.notes-row__editor:focus-within { border-color: var(--color-ink); }
.notes-row__editor :deep(.rte__content) { min-height: 90px; }
.notes-row__edit-actions { display: flex; justify-content: flex-end; gap: 8px; }
.comms-feed__row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.comms-feed__pill { display: inline-flex; align-items: center; padding: 2px 10px; border-radius: 999px; font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
.comms-feed__pill--note { background: var(--color-surface); color: var(--color-ink); border: 1px solid var(--color-hairline); }
.comms-feed__pill--email { background: #EDE9FE; color: #5B21B6; }
.comms-feed__subject { font-family: var(--font-body); font-size: 14px; font-weight: 600; color: var(--color-ink); flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.comms-feed__status { display: inline-flex; align-items: center; padding: 2px 8px; border-radius: 999px; font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; }
.comms-feed__status--ok { background: #DCFCE7; color: #14532D; }
.comms-feed__status--fail { background: #FEE2E2; color: #991B1B; }
.comms-feed__meta { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.comms-feed__actions { display: inline-flex; align-items: center; gap: 10px; margin-left: auto; }
.comms-feed__action { background: none; border: 0; color: var(--color-accent); font-family: var(--font-body); font-size: 12px; font-weight: 600; cursor: pointer; padding: 0; }
.comms-feed__action:hover { text-decoration: underline; }
.comms-feed__action--danger { color: #991B1B; }
.comms-feed__body { font-family: var(--font-body); font-size: 14px; line-height: 1.5; color: var(--color-ink); margin: 0; white-space: pre-wrap; }
.comms-feed__textarea { width: 100%; min-height: 90px; padding: 10px 12px; border-radius: 10px; border: 1px solid var(--color-hairline); background: #fff; font-family: var(--font-body); font-size: 14px; line-height: 1.5; color: var(--color-ink); resize: vertical; }
.comms-feed__textarea:focus { outline: none; border-color: var(--color-ink); }
.comms-feed__edit-actions { display: flex; justify-content: flex-end; gap: 8px; }

/* Payment history — Paper design 33a */
.pay-counts { display: flex; align-items: baseline; gap: 12px; }
.pay-counts__total { font-family: var(--font-display); font-size: 28px; font-weight: 600; letter-spacing: -0.02em; color: var(--color-ink); line-height: 1; }
.pay-counts__total-sub { color: var(--color-mute); font-weight: 400; font-size: 14px; letter-spacing: 0; margin-left: 6px; }
.pay-head-actions { display: inline-flex; align-items: center; gap: 8px; }

.pay-seasons { margin: 0 -22px -20px; display: flex; flex-direction: column; border-top: 1px solid var(--color-hairline); }
.pay-season { display: flex; flex-direction: column; background: #fff; }
.pay-season + .pay-season { border-top: 1px solid var(--color-hairline); }
/* No background tint for past/settled seasons — the "Current" pill +
   "settled" meta text already signal the state. Keeps paid rows clean
   white to match the user's expectation that paid = done = clean. */
.pay-season--past { background: #fff; }
.pay-season__head { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; padding: 20px 24px 10px; flex-wrap: wrap; }
.pay-season__title-row { display: inline-flex; align-items: center; gap: 10px; }
.pay-season__title { font-family: var(--font-display); font-size: 18px; font-weight: 600; letter-spacing: -0.01em; color: var(--color-ink); margin: 0; line-height: 1.1; }
.pay-season__pill { display: inline-flex; align-items: center; padding: 2px 10px; border-radius: 999px; background: var(--color-ink); color: #fff; font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
.pay-season__meta { font-family: var(--font-mono); font-size: 12px; color: var(--color-fog); letter-spacing: 0.02em; }

.pay-row { display: flex; align-items: center; gap: 16px; padding: 14px 24px; border-top: 1px solid var(--color-hairline); }
.pay-row__date { width: 68px; flex-shrink: 0; display: flex; flex-direction: column; gap: 2px; }
.pay-row__date-day { font-family: var(--font-mono); font-size: 11px; font-weight: 600; color: var(--color-ink); letter-spacing: 0.02em; }
.pay-row__date-year { font-family: var(--font-mono); font-size: 10px; color: var(--color-fog); letter-spacing: 0.02em; }
.pay-row__body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.pay-row__desc { font-family: var(--font-body); font-size: 14px; font-weight: 500; color: var(--color-ink); }
.pay-row__sub { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); }
.pay-row__amount { width: 88px; flex-shrink: 0; text-align: right; font-family: var(--font-mono); font-size: 15px; font-weight: 600; color: var(--color-ink); letter-spacing: 0.01em; }
.pay-row__status { width: 160px; flex-shrink: 0; display: flex; align-items: center; justify-content: flex-end; }
.pay-row__pill { display: inline-flex; align-items: center; gap: 6px; height: 26px; padding: 0 12px; border-radius: 999px; font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; white-space: nowrap; }
.pay-row__pill--paid    { background: #DCFCE7; color: #14532D; }
.pay-row__pill--partial { background: #FEF3C7; color: #92400E; }
.pay-row__pill--due     { background: #FEF3C7; color: #92400E; }
.pay-row__pill--overdue { background: #FEE2E2; color: #991B1B; }
.pay-row__pill--waived  { background: var(--color-surface); color: var(--color-graphite); border: 1px solid var(--color-hairline); }
.pay-row__pill-dot { width: 6px; height: 6px; border-radius: 999px; background: currentColor; }
.pay-row__pill-method { opacity: 0.72; font-weight: 600; margin-left: 2px; }
.pay-row__delete {
  flex-shrink: 0;
  width: 32px;
  height: 32px;
  padding: 0;
  background: transparent;
  border: 0;
  border-radius: 999px;
  color: var(--color-mute);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background 0.12s ease, color 0.12s ease;
}
.pay-row__delete:hover:not(:disabled) { background: #FEE2E2; color: #991B1B; }
.pay-row__delete:disabled { opacity: 0.4; cursor: not-allowed; }
.pay-row__delete--spacer { background: transparent; pointer-events: none; cursor: default; }
.pay-row__delete--spacer:hover { background: transparent; color: var(--color-mute); }

/* Confirm-delete modal body */
.confirm-delete__body {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin: 0 0 14px;
  padding: 14px 16px;
  background: var(--color-surface);
  border-radius: 12px;
}
.confirm-delete__lead {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--color-ink);
}
.confirm-delete__date {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--color-fog);
}
.confirm-delete__meta {
  margin: 0 0 10px;
  font-family: var(--font-body);
  font-size: 13px;
  line-height: 1.5;
  color: var(--color-ink);
}
.confirm-delete__meta--muted { color: var(--color-fog); font-size: 12px; }
.confirm-delete__danger { background: #991B1B; color: #fff; }
.confirm-delete__danger:hover:not(:disabled) { background: #7F1D1D; }
.confirm-delete__danger:disabled { background: #991B1B; opacity: 0.6; cursor: not-allowed; }

/* Rail cards */
.member-detail__rail-empty { display: flex; flex-direction: column; gap: 6px; align-items: flex-start; padding: 6px 0 4px; }
.member-detail__rail-empty-icon { width: 36px; height: 36px; border-radius: 999px; background: var(--color-surface); color: var(--color-fog); display: inline-flex; align-items: center; justify-content: center; }
.member-detail__rail-empty-title { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); margin-top: 2px; }
.member-detail__rail-empty-sub { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); }

.member-detail__notes-empty { display: flex; flex-direction: column; gap: 12px; }
.member-detail__notes-empty-body { padding: 12px 14px; background: var(--color-surface); border: 1px dashed var(--color-hairline); border-radius: 10px; font-family: var(--font-body); font-size: 13px; color: var(--color-fog); line-height: 1.5; }
.member-detail__add-note { align-self: flex-end; background: none; border: 0; color: var(--color-accent); font-family: var(--font-body); font-size: 12px; font-weight: 600; cursor: pointer; padding: 0; }
.member-detail__add-note:disabled { opacity: 0.5; cursor: not-allowed; }

/* Skeleton hero */
.member-detail__hero--sk { align-items: center; }
.member-detail__hero-body-sk { flex: 1; display: flex; flex-direction: column; gap: 10px; }
.member-detail__hero-body-sk .crm-skeleton { display: block; }

.member-detail__nomatch { max-width: 480px; }

/* ── Owing banner (mobile) ───────────── */
.member-detail__owing-banner { display: none; }

/* Responsive */
@media (max-width: 1023px) {
  .member-detail__cols { grid-template-columns: 1fr; }
  /* Push the Profile summary above the Payments/Tabs column at narrow widths
     so it stays as a glance-away reference and doesn't drop to the bottom. */
  .member-detail__rail { position: static; top: auto; order: -1; }

  /* Tablet: the inline owing block in the hero gets cramped between the
     avatar + hero-body on anything narrower than a desktop (iPad portrait
     and up both fail here). Promote the dark owing banner below so the
     hero stays legible. Hero itself stays horizontal — the mobile
     treatment (vertical hero, smaller avatar) still kicks in at ≤767px. */
  .member-detail__owing { display: none; }
  .member-detail__owing-banner {
    display: flex; align-items: center; justify-content: space-between; gap: 16px;
    padding: 16px 20px;
    background: var(--color-ink); color: var(--color-ground);
    border-radius: 16px;
  }
  .owing-banner__col { display: flex; flex-direction: column; gap: 4px; }
  .owing-banner__label { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-mute); }
  .owing-banner__value { font-family: var(--font-display); font-size: 28px; font-weight: 700; letter-spacing: -0.01em; color: var(--color-ground); line-height: 1; }
  .owing-banner__sub { font-family: var(--font-body); font-size: 12px; color: var(--color-mute); }
  .owing-banner__cta {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 10px 16px; border: 0; border-radius: 999px;
    background: #16A34A; color: #fff;
    font-family: var(--font-body); font-size: 14px; font-weight: 600;
    cursor: pointer; white-space: nowrap; flex-shrink: 0;
  }
  .owing-banner__cta:hover:not(:disabled) { background: #15803D; }
  .owing-banner__cta:disabled { opacity: 0.6; cursor: not-allowed; }
}
@media (max-width: 767px) {
  .member-detail__topbar { flex-wrap: wrap; gap: 12px; padding: 12px 4px; }
  /* Hide the heavy actions row — Mark paid lives in the Owing banner,
     Edit lives in the Profile card header. Secondary actions move to
     a dedicated action sheet in a later pass. */
  .member-detail__actions { display: none; }

  .member-detail__hero { flex-direction: column; padding: 20px; gap: 14px; }
  /* Shrink the hero to match Paper design 33b — tighter avatar + name. */
  .member-detail__avatar { width: 56px; height: 56px; font-size: 20px; }
  .member-detail__hero-line { flex-direction: column; align-items: flex-start; gap: 8px; }
  .member-detail__name { font-size: 22px; }

  /* Owing banner base styles + children live in the 1023px block above
     so they also cover tablet widths. No mobile-specific banner tweaks
     needed today. */

  /* Tighter card padding on mobile so values aren't crammed against the edge. */
  .member-detail__profile { padding: 18px 18px; }
  .member-detail__card { padding: 18px 18px; }
  /* Let tabs scroll horizontally rather than pushing container width. */
  .member-detail__tabs { overflow-x: auto; flex-wrap: nowrap; scrollbar-width: none; }
  .member-detail__tabs::-webkit-scrollbar { display: none; }
  .member-detail__tab { flex-shrink: 0; }

  /* Payment history — collapse the right status lane under the amount on mobile. */
  .pay-row { flex-wrap: wrap; gap: 10px; padding: 14px 18px; }
  .pay-row__date { width: 60px; }
  .pay-row__amount { width: auto; margin-left: auto; }
  .pay-row__status { width: auto; }
  .pay-season__head { padding: 16px 18px 8px; }
  .pay-seasons { margin: 0 -18px -18px; }
}

/* ── Member profile card (rail) ──────────────────────────────── */
.member-detail__profile {
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 14px;
  padding: 20px 22px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.member-detail__profile-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.profile-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 16px;
  border-top: 1px solid var(--color-hairline);
}
.profile-group:first-of-type { padding-top: 0; border-top: 0; }
.profile-group__eyebrow {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: var(--color-fog);
  text-transform: uppercase;
}
/* Label-left / value-right rows — matches Paper design 33 (rail profile). */
.profile-grid {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
}
.profile-cell {
  display: flex;
  flex-direction: row;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
  min-width: 0;
}
.profile-cell dt {
  font-family: var(--font-body);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-fog);
  margin: 0;
  flex-shrink: 0;
}
.profile-cell dd {
  font-family: var(--font-body);
  font-size: 14px;
  color: var(--color-ink);
  margin: 0;
  text-align: right;
  overflow-wrap: anywhere;
  min-width: 0;
}
.profile-cell--full {
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
}
.profile-cell--full dd { text-align: left; }
/* Seat row — pill + title on one line, right-aligned like every other
 * row in the Roster group. Pill can't be split across lines but the
 * whole value is allowed to wrap below the label if the sidebar is
 * narrower than the combined content. */
.profile-seat {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex-wrap: wrap;
  justify-content: flex-end;
}
.profile-cap { text-transform: capitalize; }
.profile-bio { line-height: 150%; font-size: 13px; color: var(--color-graphite); }
.profile-chip {
  display: inline-block;
  padding: 3px 10px;
  border-radius: 999px;
  font-family: var(--font-body);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}
.profile-chip--on { background: #DCFCE7; color: #166534; }
.profile-chip--off { background: var(--color-surface); color: var(--color-fog); }

/* ── Edit modal ──────────────────────────────────────────────── */
.edit-banner {
  margin: 0 0 16px;
  padding: 12px 16px;
  background: #FEF2F2;
  border: 1px solid #FEE2E2;
  border-radius: 10px;
  font-family: var(--font-body);
  font-size: 13px;
  color: #991B1B;
}
.edit-section { display: flex; flex-direction: column; gap: 12px; margin-bottom: 24px; }
.edit-section:last-of-type { margin-bottom: 0; }
.edit-section__eyebrow {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: var(--color-fog);
  text-transform: uppercase;
}
.edit-section__grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px 16px;
}
.edit-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.edit-field--full { grid-column: span 2; }
.edit-field__label {
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: 600;
  color: var(--color-ink);
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.edit-field__label-pill { font-size: 9px; padding: 2px 8px; }
.edit-field__hint {
  font-family: var(--font-body);
  font-size: 11px;
  color: var(--color-fog);
  line-height: 1.4;
}
/* Brief 148 — custom-facet widgets */
.edit-field__req { color: var(--color-danger, #DC2F3B); margin-left: 2px; }
.edit-field--inline {
  flex-direction: row;
  align-items: center;
  gap: 10px;
  grid-column: span 2;
}
.edit-field--inline input[type="checkbox"] {
  width: 16px;
  height: 16px;
  margin: 0;
}
.edit-field__checks {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 20px;
  padding: 10px 12px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
}
.edit-field__check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
  cursor: pointer;
}
.edit-field__check input[type="checkbox"] {
  width: 15px;
  height: 15px;
  margin: 0;
}
.edit-field__input {
  padding: 10px 12px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  font-family: var(--font-body);
  font-size: 14px;
  color: var(--color-ink);
  outline: none;
  width: 100%;
  box-sizing: border-box;
}
.edit-field__input:focus { border-color: var(--color-ink); }
.edit-field__input--error { border-color: var(--color-danger, #DC2F3B); }
.edit-field__textarea {
  resize: vertical;
  min-height: 72px;
  line-height: 150%;
  font-size: 13px;
}
.edit-field__error {
  font-family: var(--font-body);
  font-size: 12px;
  color: var(--color-danger, #DC2F3B);
}
.edit-check {
  flex-direction: row;
  align-items: center;
  gap: 8px;
  grid-column: span 2;
}
.edit-check input { width: 16px; height: 16px; }
.edit-check span {
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
}

@media (max-width: 640px) {
  .edit-section__grid { grid-template-columns: 1fr; }
  .edit-field--full { grid-column: auto; }
  .edit-check { grid-column: auto; }
}

/* ── Inbox (Paper 33a) ───────────────────────────────────────── */
.inbox-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px 16px;
  padding: 0 0 12px;
  margin-top: 4px;
}
.inbox-search {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 9px 14px;
  flex: 1 1 220px;
  min-width: 180px;
  max-width: 360px;
  background: var(--color-surface);
  border-radius: 999px;
  color: var(--color-fog);
}
.inbox-search input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  outline: none;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
}
.inbox-search input::placeholder { color: var(--color-mute); }

.inbox-filters {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  background: var(--color-surface);
  border-radius: 999px;
  flex-shrink: 0;
}
.inbox-filter {
  padding: 7px 12px;
  border: 0;
  background: transparent;
  border-radius: 999px;
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: 500;
  color: var(--color-fog);
  cursor: pointer;
  white-space: nowrap;
  transition: background 120ms ease, color 120ms ease;
}
.inbox-filter:hover:not(.is-active) { color: var(--color-ink); }
.inbox-filter.is-active {
  background: var(--color-ink);
  color: #fff;
  font-weight: 600;
}
.inbox-filter__count {
  margin-left: 4px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-mute);
}
.inbox-filter.is-active .inbox-filter__count { color: rgba(255, 255, 255, 0.7); }
.inbox-filter__count--accent { color: var(--color-accent, #2563eb); font-weight: 700; }

.inbox-sort {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  white-space: nowrap;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--color-mute);
}

/* List + row grammar. */
.inbox { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; }
.inbox-row {
  display: grid;
  grid-template-columns: 24px 200px 1fr 110px;
  gap: 20px;
  align-items: center;
  padding: 14px 16px 14px 12px;
  border-bottom: 1px solid var(--color-hairline);
  border-left: 4px solid transparent;
  background: #fff;
  cursor: pointer;
  transition: background 120ms ease;
}
.inbox-row:hover { background: var(--color-surface); }
.inbox-row:focus-visible { outline: 2px solid var(--color-ink); outline-offset: -2px; }
.inbox-row:first-child { border-top: 1px solid var(--color-hairline); }
.inbox-row--unread {
  background: #F7FAFF;
  border-left-color: var(--color-accent, #2563eb);
}
.inbox-row--unread:hover { background: #EEF4FF; }

.inbox-row__star {
  color: var(--color-mute);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.inbox-row__sender {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.inbox-row__avatar {
  width: 28px;
  height: 28px;
  border-radius: 999px;
  background: var(--color-ink);
  color: #fff;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-display);
  font-size: 10px;
  font-weight: 700;
}
.inbox-row__avatar--inbound {
  background: var(--color-accent-soft, #DBEAFE);
  color: #1E40AF;
}
.inbox-row__name {
  font-family: var(--font-body);
  font-size: 14px;
  font-weight: 500;
  color: var(--color-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.inbox-row--unread .inbox-row__name { font-weight: 700; }
.inbox-row__count {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 500;
  color: var(--color-mute);
  flex-shrink: 0;
}
.inbox-row__count--accent {
  color: var(--color-accent, #2563eb);
  font-weight: 700;
}

.inbox-row__content {
  display: inline-flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
  overflow: hidden;
}
.inbox-row__subject {
  font-family: var(--font-body);
  font-size: 14px;
  font-weight: 500;
  color: var(--color-ink);
  white-space: nowrap;
  flex-shrink: 0;
}
.inbox-row--unread .inbox-row__subject { font-weight: 700; }
.inbox-row__preview {
  font-family: var(--font-body);
  font-size: 13px;
  font-weight: 400;
  color: var(--color-fog);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.inbox-row__time {
  display: inline-flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
  color: var(--color-ink);
}
.inbox-row__time svg { color: var(--color-fog); }
.inbox-row--unread .inbox-row__time { font-weight: 700; }

.inbox-empty {
  padding: 48px 16px;
  text-align: center;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-fog);
}
</style>
