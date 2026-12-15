<script setup lang="ts">
/**
 * Enquiry detail — full page (mirrors ApplicationDetailView). Left
 * column reads the full message + reply thread + notes. Right rail
 * holds the status hero, the reply form, and archive/unarchive actions.
 *
 * Backend brief 41 §4: GETting a `new` row auto-flips it to `read`
 * server-side — we don't need to POST /read on open.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useToast } from '@/composables/useToast'
import { usePermissions } from '@/composables/usePermissions'

const { can: _canEnq } = usePermissions()
const canRespond = computed(() => _canEnq('enquiries:respond'))
import { useClubStore } from '@/stores/club'
import {
  enquiries as enquiriesApi,
  members as membersApi,
  ApiError,
  type EnquiryDetail,
  type EnquiryStatus,
  type EnquiryTopic,
  type MembershipTierListItem,
} from '@torny/api-client'
import SendEmailModal, { type EmailRecipient, type SendEmailPayload } from '@/components/modals/SendEmailModal.vue'
import CrmModal from '@/components/modals/CrmModal.vue'
import CrmSpinner from '@/components/CrmSpinner.vue'
import Skeleton from '@/components/Skeleton.vue'

const route = useRoute()
const router = useRouter()
const toast = useToast()
const clubStore = useClubStore()

const enquiryId = computed(() => Number(route.params.id))
const detail = ref<EnquiryDetail | null>(null)
const loading = ref(true)
const notFound = ref(false)

async function loadDetail() {
  const cid = clubStore.current?.id
  const id = enquiryId.value
  if (typeof cid !== 'number' || Number.isNaN(id)) {
    loading.value = false
    notFound.value = true
    return
  }
  loading.value = true
  notFound.value = false
  try {
    detail.value = await enquiriesApi.get(cid, id)
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) {
      notFound.value = true
    } else {
      toast.error(err instanceof ApiError ? err.message : 'Could not load enquiry.')
      notFound.value = true
    }
    detail.value = null
  } finally {
    loading.value = false
  }
}

onMounted(loadDetail)
watch(() => enquiryId.value, loadDetail)
watch(() => clubStore.current?.id, loadDetail)

// ── Formatting helpers ────────────────────────────────────────
const statusTone: Record<EnquiryStatus, 'ok' | 'warn' | 'ink' | 'mute'> = {
  new: 'warn',
  read: 'ink',
  replied: 'ok',
  archived: 'mute',
}
const statusLabel: Record<EnquiryStatus, string> = {
  new: 'New',
  read: 'Read',
  replied: 'Replied',
  archived: 'Archived',
}
const topicLabel: Record<EnquiryTopic, string> = {
  membership: 'Membership',
  events: 'Events & roll-ups',
  facilities: 'Facilities hire',
  general: 'General enquiry',
  media: 'Media',
}
function initials(name: string): string {
  const parts = name.trim().split(/\s+/)
  const a = parts[0]?.[0] ?? ''
  const b = parts.length > 1 ? parts[parts.length - 1]![0] : ''
  return `${a}${b}`.toUpperCase()
}
function timeAgo(iso: string): string {
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return iso
  const diff = Date.now() - then
  const min = Math.floor(diff / 60_000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min} min ago`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr} hour${hr === 1 ? '' : 's'} ago`
  const day = Math.floor(hr / 24)
  if (day < 7) return `${day} day${day === 1 ? '' : 's'} ago`
  if (day < 28) { const wk = Math.floor(day / 7); return `${wk} week${wk === 1 ? '' : 's'} ago` }
  return new Date(iso).toLocaleDateString()
}
function formatDateTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

// ── Reply form ────────────────────────────────────────────────
const replyBody = ref('')
const replySubject = ref('')
const replying = ref(false)
const REPLY_MAX = 10000

const replyOverLimit = computed(() => replyBody.value.length > REPLY_MAX)
const defaultSubject = computed(() =>
  detail.value ? `Re: ${topicLabel[detail.value.topic] ?? 'your enquiry'}` : '',
)

async function submitReply() {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number' || !detail.value) return
  const body = replyBody.value.trim()
  if (!body) return
  if (replyOverLimit.value) {
    toast.error('Reply is over 10,000 characters — trim it a little.')
    return
  }
  replying.value = true
  try {
    const res = await enquiriesApi.reply(cid, detail.value.id, {
      body,
      subject: replySubject.value.trim() || undefined,
    })
    // Server already sent the email (or tried). Refresh the row so the
    // reply thread + status pill update in place.
    await loadDetail()
    replyBody.value = ''
    replySubject.value = ''
    if ('sent' in res.email_status && res.email_status.sent) toast.success('Reply sent.')
    else toast.info('Reply saved — email delivery failed. Retry from the thread.')
  } catch (err) {
    toast.error(replyErrorMessage(err))
  } finally {
    replying.value = false
  }
}

function replyErrorMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return 'Could not send reply — try again.'
  const body = (err.body ?? {}) as { code?: string }
  switch (body.code) {
    case 'already_archived': return 'This enquiry is archived — unarchive it first.'
    case 'missing_body': return 'Write a message before sending.'
    case 'body_too_long': return 'Reply is over the 10,000 character limit.'
    default: return err.message || 'Could not send reply.'
  }
}

// ── Notes thread ──────────────────────────────────────────────
const noteBody = ref('')
const addingNote = ref(false)

async function submitNote() {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number' || !detail.value) return
  const body = noteBody.value.trim()
  if (!body) return
  addingNote.value = true
  try {
    const note = await enquiriesApi.addNote(cid, detail.value.id, body)
    detail.value.notes = [note, ...detail.value.notes]
    noteBody.value = ''
    toast.success('Note added.')
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : 'Could not add note.')
  } finally {
    addingNote.value = false
  }
}

// ── Send email modal ─────────────────────────────────────────
// Mirrors the "Send email" affordance on the member detail page but
// routes through the enquiry reply endpoint — enquirers aren't members
// so bulkEmail can't address them. Server auto-sets status to `replied`
// and persists the message in the thread, so we reload after send.
const sendEmailOpen = ref(false)
const enquirerRecipient = computed<EmailRecipient | null>(() => {
  if (!detail.value) return null
  return {
    name: detail.value.full_name,
    email: detail.value.email,
  }
})
function openSendEmail() {
  if (!detail.value?.email) return
  sendEmailOpen.value = true
}
async function sendEmailViaReply(payload: SendEmailPayload) {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number' || !detail.value) {
    throw new Error('No club or enquiry selected.')
  }
  const res = await enquiriesApi.reply(cid, detail.value.id, {
    body: payload.body,
    subject: payload.subject,
  })
  // Surface a delivery-failed state as an error the modal can toast.
  if ('sent' in res.email_status && !res.email_status.sent) {
    const err = (res.email_status as { sent: false; error?: string }).error
    throw new Error(err ? `Delivery failed: ${err}` : 'Email delivery failed.')
  }
  await loadDetail()
}

// ── Convert enquiry → roster row ──────────────────────────────
// Backend uses the existing members.add path with
// `member_status: 'lead' | 'member'` (brief 145 — collapsed from the
// earlier prospect/visitor split) and archives the enquiry on success
// so it leaves the inbox. Audit link relies on the server-side
// `source='enquiry', source_ref_id=<enquiry_id>` stamp (brief 56 §4a) —
// we don't track it client-side.
type ConvertType = 'lead' | 'member'
const convertOpen = ref(false)
const converting = ref(false)
const convertError = ref<string | null>(null)
const convertTiers = ref<MembershipTierListItem[]>([])
const convertTiersLoading = ref(false)
const convertForm = ref({
  type: 'lead' as ConvertType,
  membership_type_id: null as number | null,
  send_invite: false,
  note: '',
})
const CONVERT_TYPES: { value: ConvertType; label: string; hint: string }[] = [
  { value: 'lead',   label: 'Lead',   hint: 'Interested — no tier, no invite, no subs. Convert later when they commit.' },
  { value: 'member', label: 'Member', hint: 'Paying — pick a tier, optionally invite.' },
]

async function openConvert() {
  if (!detail.value) return
  if (detail.value.status === 'archived') return
  convertForm.value = { type: 'lead', membership_type_id: null, send_invite: false, note: '' }
  convertError.value = null
  convertOpen.value = true
  // Lazy-load tiers once; a cold open shouldn't block showing the modal.
  if (convertTiers.value.length === 0 && !convertTiersLoading.value) {
    const cid = clubStore.current?.id
    if (typeof cid === 'number') {
      convertTiersLoading.value = true
      try {
        const res = await membersApi.listTiers(cid)
        convertTiers.value = res.tiers
      } catch {
        // Non-fatal — modal still works for prospect/visitor paths.
      } finally {
        convertTiersLoading.value = false
      }
    }
  }
}

function closeConvert() {
  if (converting.value) return
  convertOpen.value = false
}

/** Split a single `full_name` into first + last on first whitespace. */
function splitName(full: string): { first: string; last: string } {
  const trimmed = full.trim()
  const idx = trimmed.indexOf(' ')
  if (idx < 0) return { first: trimmed, last: '' }
  return { first: trimmed.slice(0, idx), last: trimmed.slice(idx + 1) }
}

async function submitConvert() {
  const cid = clubStore.current?.id
  const d = detail.value
  if (typeof cid !== 'number' || !d) return
  const { type } = convertForm.value
  const isPaying = type === 'member'
  converting.value = true
  convertError.value = null
  try {
    const { first, last } = splitName(d.full_name)
    const result = await membersApi.add(cid, {
      email: d.email,
      first_name: first,
      last_name: last,
      phone: d.phone ?? undefined,
      role: 'player',
      member_status: type,
      membership_type_id: isPaying ? (convertForm.value.membership_type_id ?? undefined) : undefined,
      send_invite: isPaying ? convertForm.value.send_invite : false,
    })
    // Document the conversion on the enquiry's internal notes thread so
    // the trail stays complete (backend doesn't stamp this for us).
    const typeLabel = type === 'lead' ? 'lead' : 'paying member'
    const memberLabel = result.member_number != null ? `#${result.member_number}` : `user ${result.user_id}`
    const trail = `Converted to ${typeLabel} ${memberLabel} on ${new Date().toISOString().slice(0, 10)}.`
    try {
      const userNote = convertForm.value.note.trim()
      await enquiriesApi.addNote(cid, d.id, userNote ? `${trail}\n\n${userNote}` : trail)
    } catch {
      // Non-fatal — the member row already exists, so swallow note errors.
    }
    // Archive the enquiry so it leaves the inbox. Non-fatal on failure.
    try {
      await enquiriesApi.archive(cid, d.id, { reason: 'resolved' })
    } catch {
      // Non-fatal — admin can archive manually later.
    }
    const verb = result.resolution === 'invited'
      ? 'Invite sent'
      : type === 'lead'
        ? 'Added as lead'
        : 'Added as member'
    toast.success(`${verb} — ${memberLabel}`)
    convertOpen.value = false
    if (result.user_id != null) router.push(`/crm/members/${result.user_id}`)
  } catch (err) {
    if (err instanceof ApiError) {
      // Already-a-member: route the admin to the existing record so they
      // can see what's going on instead of being stuck in the modal.
      if (err.code === 'already_member') {
        const body = (err.body ?? {}) as { user_id?: number; member_number?: number | null }
        if (typeof body.user_id === 'number') {
          const label = body.member_number != null ? `#${body.member_number}` : `user ${body.user_id}`
          toast.info(`${d.email} is already on the roster (${label}).`)
          convertOpen.value = false
          router.push(`/crm/members/${body.user_id}`)
          return
        }
        convertError.value = `${d.email} is already on the roster.`
        return
      }
      switch (err.code) {
        case 'invalid_email':         convertError.value = "That email isn't valid."; break
        case 'invite_exists':         convertError.value = 'A pending invite already exists for that email.'; break
        case 'unknown_type':          convertError.value = "That tier isn't on this club."; break
        case 'invalid_member_status': convertError.value = "That member type isn't supported."; break
        default:                      convertError.value = err.message
      }
    } else {
      convertError.value = err instanceof Error ? err.message : 'Could not convert the enquiry.'
    }
  } finally {
    converting.value = false
  }
}

// ── Archive / unarchive ───────────────────────────────────────
const archiving = ref(false)

async function toggleArchive() {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number' || !detail.value) return
  const currentlyArchived = detail.value.status === 'archived'
  archiving.value = true
  try {
    await enquiriesApi.archive(cid, detail.value.id, currentlyArchived ? { unarchive: true } : {})
    toast.success(currentlyArchived ? 'Unarchived.' : 'Archived.')
    if (currentlyArchived) {
      await loadDetail()
    } else {
      router.push('/crm/enquiries')
    }
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : 'Could not update.')
  } finally {
    archiving.value = false
  }
}
</script>

<template>
  <div class="detail">
    <!-- Header + back link -->
    <header class="detail__head">
      <router-link to="/crm/enquiries" class="back">
        <svg viewBox="0 0 20 20" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 5l-5 5 5 5" />
        </svg>
        <span>All enquiries</span>
      </router-link>
      <div v-if="detail" class="detail__title-row">
        <h1 class="detail__title">{{ detail.full_name }}</h1>
        <span class="pill" :class="`pill--${statusTone[detail.status]}`">{{ statusLabel[detail.status] }}</span>
        <span class="pill pill--topic">{{ topicLabel[detail.topic] }}</span>
        <div class="detail__title-actions">
          <button
            type="button"
            class="detail__action-btn"
            :disabled="detail.status === 'archived'"
            :title="detail.status === 'archived' ? 'Unarchive to convert' : 'Convert this enquiry into a prospect, visitor, or paying member'"
            @click="openConvert"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 2.5v11M2.5 8h11" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
            </svg>
            Convert to member
          </button>
          <button
            type="button"
            class="detail__action-btn"
            :disabled="!detail.email || detail.status === 'archived'"
            :title="!detail.email ? 'No email on file' : detail.status === 'archived' ? 'Unarchive to send' : 'Send email'"
            @click="openSendEmail"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="2" y="3.5" width="12" height="9" rx="1.5" stroke="currentColor" stroke-width="1.6"/>
              <path d="M2.5 4.5 8 9l5.5-4.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            Send email
          </button>
        </div>
      </div>
      <p v-if="detail" class="detail__sub">
        Sent {{ timeAgo(detail.received_at) }} · {{ formatDateTime(detail.received_at) }}
      </p>
    </header>

    <div v-if="loading && !detail" class="detail__body detail__body--sk" aria-busy="true">
      <div class="left">
        <section class="message-card">
          <Skeleton width="80px" height="11px" radius="sm" />
          <div class="sk-lines">
            <Skeleton width="92%" height="17px" radius="sm" />
            <Skeleton width="86%" height="17px" radius="sm" />
            <Skeleton width="70%" height="17px" radius="sm" />
          </div>
          <div class="sk-dl">
            <div v-for="r in 4" :key="r" class="sk-dl__row">
              <Skeleton width="60px" height="12px" radius="sm" />
              <Skeleton width="55%" height="14px" radius="sm" />
            </div>
          </div>
        </section>
      </div>
      <aside class="rail">
        <div class="rail__status">
          <Skeleton width="56px" height="56px" radius="pill" />
          <Skeleton width="60px" height="10px" radius="sm" style="margin-top: 10px;" />
          <Skeleton width="80%" height="20px" radius="sm" style="margin-top: 6px;" />
          <Skeleton width="60%" height="13px" radius="sm" style="margin-top: 6px;" />
        </div>
        <div class="rail__notes">
          <Skeleton width="40%" height="16px" radius="sm" />
          <Skeleton width="85%" height="12px" radius="sm" style="margin-top: 6px;" />
          <Skeleton width="100%" height="68px" radius="md" style="margin-top: 12px;" />
        </div>
      </aside>
    </div>
    <div v-else-if="notFound" class="empty">
      <div class="empty__title">Enquiry not found</div>
      <div class="empty__hint">It may have been deleted or belongs to a different club.</div>
      <router-link to="/crm/enquiries" class="back back--emphasis">Back to enquiries</router-link>
    </div>

    <div v-else-if="detail" class="detail__body">
      <!-- Left — message + thread -->
      <div class="left">
        <section class="message-card">
          <div class="message-card__eyebrow">
            <span class="message-card__dot" />
            <span>MESSAGE</span>
          </div>
          <div class="message-card__body">{{ detail.message }}</div>
          <div class="message-card__foot">
            <div class="dl">
              <div class="dl__row"><dt>From</dt><dd>{{ detail.full_name }}</dd></div>
              <div class="dl__row"><dt>Email</dt><dd><a class="link" :href="`mailto:${detail.email}`">{{ detail.email }}</a></dd></div>
              <div v-if="detail.phone" class="dl__row"><dt>Phone</dt><dd><a class="link" :href="`tel:${detail.phone.replace(/\s+/g, '')}`">{{ detail.phone }}</a></dd></div>
              <div class="dl__row"><dt>Topic</dt><dd>{{ topicLabel[detail.topic] }}</dd></div>
              <div class="dl__row"><dt>Reply OK</dt><dd>{{ detail.consent_reply ? 'Yes' : 'No consent given' }}</dd></div>
            </div>
          </div>
        </section>

        <!-- Reply thread -->
        <section v-if="detail.replies.length > 0" class="thread">
          <div class="thread__head">
            <h3 class="thread__title">Reply thread</h3>
            <span class="thread__count">{{ detail.replies.length }}</span>
          </div>
          <ul class="thread__list">
            <li v-for="r in detail.replies" :key="r.id" class="thread__reply">
              <div class="thread__reply-head">
                <span class="thread__author">{{ r.author_name ?? 'Torny' }}</span>
                <span class="thread__time">{{ timeAgo(r.sent_at) }}</span>
                <span
                  v-if="r.email_status === 'failed'"
                  class="thread__delivery thread__delivery--failed"
                >Delivery failed</span>
              </div>
              <div class="thread__body">{{ r.body }}</div>
            </li>
          </ul>
        </section>
      </div>

      <!-- Right rail -->
      <aside class="rail">
        <div class="rail__status" :class="`rail__status--${statusTone[detail.status]}`">
          <div class="rail__avatar">{{ initials(detail.full_name) }}</div>
          <div class="rail__eyebrow">STATUS</div>
          <div class="rail__status-name">{{ statusLabel[detail.status] }}</div>
          <div v-if="detail.responded_at" class="rail__status-meta">Replied {{ timeAgo(detail.responded_at) }}</div>
          <div v-else-if="detail.status === 'archived'" class="rail__status-meta">Archived — no reply sent</div>
          <div v-else class="rail__status-meta">Awaiting reply</div>
        </div>

        <!-- Reply form -->
        <div v-if="detail.status !== 'archived' && canRespond" class="rail__section">
          <div class="rail__section-head">
            <h3 class="rail__section-title">Reply</h3>
          </div>
          <p class="rail__hint">Sends from your club address. Replies land in the club's inbox, not the CRM.</p>
          <form class="reply-form" @submit.prevent="submitReply">
            <label class="field">
              <span>Subject <em>(optional)</em></span>
              <input v-model="replySubject" type="text" :placeholder="defaultSubject" />
            </label>
            <label class="field">
              <div class="field__head">
                <span>Message</span>
                <span
                  class="field__counter"
                  :class="{ 'field__counter--over': replyOverLimit }"
                >{{ replyBody.length }} / {{ REPLY_MAX }}</span>
              </div>
              <textarea v-model="replyBody" rows="6" placeholder="Write your reply…" required></textarea>
            </label>
            <button type="submit" class="rail-btn rail-btn--approve" :disabled="!replyBody.trim() || replyOverLimit || replying">
              <CrmSpinner v-if="replying" size="sm" label="Sending" />
              <span>{{ replying ? 'Sending…' : 'Send reply' }}</span>
            </button>
          </form>
        </div>

        <!-- Archive / unarchive -->
        <button
          v-if="canRespond"
          type="button"
          class="rail-btn"
          :class="detail.status === 'archived' ? 'rail-btn--outline' : 'rail-btn--reject'"
          :disabled="archiving"
          @click="toggleArchive"
        >
          {{ archiving ? '…' : detail.status === 'archived' ? 'Unarchive' : 'Archive' }}
        </button>

        <!-- Notes -->
        <div class="rail__notes">
          <div class="rail__notes-head">
            <h3 class="rail__notes-title">Internal notes</h3>
            <span class="rail__notes-count">{{ detail.notes.length }}</span>
          </div>
          <p class="rail__hint">Only the CRM sees these. Never emailed.</p>
          <form class="note-form" @submit.prevent="submitNote">
            <textarea
              v-model="noteBody"
              rows="2"
              placeholder="Add an internal note…"
              :disabled="addingNote"
            />
            <button type="submit" class="rail-btn rail-btn--approve rail-btn--sm" :disabled="!noteBody.trim() || addingNote">
              {{ addingNote ? 'Adding…' : 'Add note' }}
            </button>
          </form>
          <ul v-if="detail.notes.length" class="notes">
            <li v-for="n in detail.notes" :key="n.id" class="note">
              <div class="note__head">
                <span class="note__author">{{ n.author_name ?? 'Torny' }}</span>
                <span class="note__time">{{ timeAgo(n.created_at) }}</span>
              </div>
              <div class="note__body">{{ n.body }}</div>
            </li>
          </ul>
          <div v-else class="rail__notes-empty">No notes yet.</div>
        </div>
      </aside>
    </div>

    <SendEmailModal
      :open="sendEmailOpen"
      :club-id="clubStore.current?.id ?? null"
      :member="enquirerRecipient"
      :send-handler="sendEmailViaReply"
      @close="sendEmailOpen = false"
    />

    <!-- Convert → Prospect member (brief 56) -->
    <CrmModal
      :open="convertOpen"
      eyebrow="Enquiries"
      :title="detail ? `Convert — ${detail.full_name}` : 'Convert to member'"
      width="md"
      @close="closeConvert"
    >
      <form v-if="detail" class="convert-form" @submit.prevent="submitConvert">
        <p class="convert-form__hint">
          Creates a roster row sourced from this enquiry and archives the enquiry on
          success. Prospects + visitors don't owe anything — promote them later from
          the member profile.
        </p>

        <!-- Type picker — mirrors the Add Member modal in MembersView. -->
        <div class="type-picker" role="radiogroup" aria-label="Convert as">
          <button
            v-for="t in CONVERT_TYPES"
            :key="t.value"
            type="button"
            class="type-picker__option"
            :class="{ 'type-picker__option--active': convertForm.type === t.value }"
            role="radio"
            :aria-checked="convertForm.type === t.value"
            @click="convertForm.type = t.value"
          >
            <span class="type-picker__label">{{ t.label }}</span>
            <span class="type-picker__hint">{{ t.hint }}</span>
          </button>
        </div>

        <div class="convert-form__contact">
          <div class="convert-form__contact-row"><dt>Name</dt><dd>{{ detail.full_name }}</dd></div>
          <div class="convert-form__contact-row"><dt>Email</dt><dd>{{ detail.email }}</dd></div>
          <div v-if="detail.phone" class="convert-form__contact-row"><dt>Phone</dt><dd>{{ detail.phone }}</dd></div>
        </div>

        <template v-if="convertForm.type === 'member'">
          <label class="field">
            <span class="field__label">Membership tier</span>
            <select v-model.number="convertForm.membership_type_id">
              <option :value="null">— Pick a tier —</option>
              <option v-for="t in convertTiers" :key="t.id" :value="t.id">{{ t.type_name }}</option>
            </select>
            <span v-if="convertTiersLoading" class="field__hint">Loading tiers…</span>
            <span v-else-if="convertTiers.length === 0" class="field__hint">
              No tiers set up on this club — finish onboarding first, or add as a prospect for now.
            </span>
          </label>

          <label class="field field--switch">
            <span class="field__switch-copy">
              <span class="field__label">Send invite email now</span>
              <span class="field__hint">Emails a club-join link. The row sits as pending until they accept.</span>
            </span>
            <input v-model="convertForm.send_invite" type="checkbox" />
          </label>
        </template>

        <label class="field">
          <span class="field__label">Internal note <em>(optional)</em></span>
          <textarea
            v-model="convertForm.note"
            rows="3"
            placeholder="e.g. Came in through the open day — mark for Friday roll-up."
          />
          <span class="field__hint">Appended to the enquiry's note thread above the conversion stamp.</span>
        </label>

        <p v-if="convertError" class="convert-form__error" role="alert">{{ convertError }}</p>
      </form>

      <template #footer>
        <button
          type="button"
          class="btn btn--outline"
          :disabled="converting"
          @click="closeConvert"
        >Cancel</button>
        <button
          type="button"
          class="btn btn--primary"
          :disabled="converting"
          @click="submitConvert"
        >{{ converting ? 'Converting…' : 'Convert →' }}</button>
      </template>
    </CrmModal>
  </div>
</template>

<style scoped>
.detail { max-width: 1280px; display: flex; flex-direction: column; gap: 32px; }

/* Header — matches the list page style so nav feels consistent. */
.detail__head { display: flex; flex-direction: column; gap: 0; }
.back { display: inline-flex; align-items: center; gap: 6px; font-family: var(--font-body); font-size: 11px; font-weight: 600; letter-spacing: 0.16em; text-transform: uppercase; color: var(--color-fog); text-decoration: none; width: fit-content; }
.back:hover { color: var(--color-ink); }
.back--emphasis { color: var(--color-accent); margin-top: 16px; font-weight: 600; letter-spacing: normal; text-transform: none; font-size: 13px; }
.detail__title-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin: 4px 0 6px; }
.detail__title { font-family: var(--font-display); font-size: 32px; font-weight: 700; letter-spacing: -0.02em; color: var(--color-ink); margin: 0; line-height: 1.05; }
.detail__sub { font-family: var(--font-body); font-size: 14px; color: var(--color-fog); margin: 0; }
.detail__title-actions { margin-left: auto; display: flex; align-items: center; gap: 8px; }
.detail__action-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 14px;
  border-radius: 999px;
  border: 1px solid var(--color-hairline);
  background: #fff;
  color: var(--color-ink);
  font-family: var(--font-body);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background 0.12s ease;
}
.detail__action-btn:hover:not(:disabled) { background: var(--color-surface); }
.detail__action-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.detail__action-btn--linked {
  background: var(--color-ink);
  color: #fff;
  border-color: var(--color-ink);
}
.detail__action-btn--linked:hover:not(:disabled) { background: var(--color-graphite); }

/* Convert modal — the compact form inside CrmModal. */
.convert-form { display: flex; flex-direction: column; gap: 16px; }
.convert-form__hint { font-family: var(--font-body); font-size: 13px; color: var(--color-fog); margin: 0; }

/* Type picker — same shape as MembersView's Add Member modal, duplicated
 * for scoped styles. */
.type-picker { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; padding: 4px; border-radius: 12px; background: var(--color-surface); }
.type-picker__option { display: flex; flex-direction: column; align-items: flex-start; gap: 4px; padding: 10px 12px; border: 0; border-radius: 9px; background: transparent; cursor: pointer; text-align: left; transition: background 0.1s ease; }
.type-picker__option:hover:not(.type-picker__option--active) { background: color-mix(in srgb, var(--color-hairline) 50%, transparent); }
.type-picker__option--active { background: var(--color-ink); }
.type-picker__option--active .type-picker__label { color: #fff; }
.type-picker__option--active .type-picker__hint { color: rgba(255, 255, 255, 0.72); }
.type-picker__label { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); }
.type-picker__hint { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); line-height: 1.4; }
.convert-form__contact {
  display: grid;
  grid-template-columns: 72px 1fr;
  gap: 6px 12px;
  padding: 12px 14px;
  background: var(--color-surface);
  border-radius: 10px;
  font-family: var(--font-body);
  font-size: 13px;
}
.convert-form__contact-row { display: contents; }
.convert-form__contact dt {
  font-family: var(--font-body);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-fog);
}
.convert-form__contact dd { margin: 0; color: var(--color-ink); }
.convert-form__error {
  margin: 0;
  padding: 10px 12px;
  background: #FEE2E2;
  border: 1px solid #FCA5A5;
  border-radius: 10px;
  color: #991B1B;
  font-family: var(--font-body);
  font-size: 13px;
}
.field { display: flex; flex-direction: column; gap: 6px; }
.field__label { font-family: var(--font-body); font-size: 12px; font-weight: 600; color: var(--color-ink); }
.field__label em { color: var(--color-fog); font-style: normal; font-weight: 400; font-size: 11px; }
.field__hint { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); }
.field select,
.field textarea {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--color-hairline);
  border-radius: 8px;
  background: #fff;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
}
.field textarea { resize: vertical; min-height: 72px; }
.field select:focus,
.field textarea:focus { outline: none; border-color: var(--color-ink); }
.field--switch { flex-direction: row; align-items: center; gap: 16px; justify-content: space-between; }
.field__switch-copy { display: flex; flex-direction: column; gap: 4px; }
.btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0 16px;
  border-radius: 999px;
  font-family: var(--font-body);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  border: 1px solid transparent;
  transition: background 0.12s ease;
}
.btn:disabled { opacity: 0.5; cursor: not-allowed; }
.btn--primary { background: var(--color-ink); color: #fff; border-color: var(--color-ink); }
.btn--primary:hover:not(:disabled) { background: var(--color-graphite); }
.btn--outline { background: #fff; color: var(--color-ink); border-color: var(--color-hairline); }
.btn--outline:hover:not(:disabled) { background: var(--color-surface); }

/* Empty */
.empty { padding: 96px 40px; text-align: center; font-family: var(--font-body); background: #fff; border: 1px dashed var(--color-hairline); border-radius: 14px; }

/* Skeleton body — mirrors the loaded message-card + rail shape so
   content swaps in without a reflow. */
.sk-lines { display: flex; flex-direction: column; gap: 8px; }
.sk-dl { display: flex; flex-direction: column; padding-top: 20px; border-top: 1px solid var(--color-hairline); }
.sk-dl__row {
  display: grid;
  grid-template-columns: 100px 1fr;
  gap: 16px;
  padding: 10px 0;
  border-top: 1px solid var(--color-hairline);
  align-items: center;
}
.sk-dl__row:first-child { border-top: 0; padding-top: 0; }
.empty__title { font-family: var(--font-display); font-size: 24px; font-weight: 700; color: var(--color-ink); }
.empty__hint { font-family: var(--font-body); font-size: 14px; color: var(--color-fog); margin-top: 6px; }

/* Layout */
.detail__body { display: grid; grid-template-columns: 1fr 340px; gap: 48px; align-items: flex-start; }
.left { display: flex; flex-direction: column; gap: 32px; min-width: 0; }

/* Message card */
.message-card { display: flex; flex-direction: column; gap: 16px; padding: 32px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 16px; }
.message-card__eyebrow { display: inline-flex; align-items: center; gap: 10px; font-family: var(--font-mono); font-size: 11px; font-weight: 700; letter-spacing: 0.14em; color: var(--color-fog); text-transform: uppercase; }
.message-card__dot { width: 6px; height: 6px; border-radius: 999px; background: var(--color-accent); }
.message-card__body { font-family: var(--font-body); font-size: 17px; line-height: 155%; color: var(--color-ink); white-space: pre-wrap; }
.message-card__foot { padding-top: 20px; border-top: 1px solid var(--color-hairline); }

/* Definition list */
.dl { display: flex; flex-direction: column; margin: 0; }
.dl__row { display: grid; grid-template-columns: 100px 1fr; gap: 16px; padding: 8px 0; align-items: baseline; }
.dl dt { font-family: var(--font-body); font-size: 12px; font-weight: 500; color: var(--color-fog); margin: 0; }
.dl dd { font-family: var(--font-body); font-size: 14px; color: var(--color-ink); margin: 0; word-break: break-word; }
.link { color: var(--color-accent); text-decoration: none; }
.link:hover { text-decoration: underline; }

/* Thread */
.thread { display: flex; flex-direction: column; gap: 16px; padding: 24px 28px; background: var(--color-surface); border-radius: 14px; }
.thread__head { display: flex; align-items: baseline; gap: 10px; }
.thread__title { font-family: var(--font-display); font-size: 18px; font-weight: 700; letter-spacing: -0.01em; color: var(--color-ink); margin: 0; }
.thread__count { font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.08em; color: var(--color-fog); padding: 2px 8px; border-radius: 999px; background: #fff; }
.thread__list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 12px; }
.thread__reply { padding: 16px 18px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 12px; }
.thread__reply-head { display: flex; align-items: baseline; gap: 8px; margin-bottom: 8px; }
.thread__author { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); }
.thread__time { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); }
.thread__delivery { margin-left: auto; padding: 2px 8px; border-radius: 999px; font-family: var(--font-mono); font-size: 10px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
.thread__delivery--failed { background: #FEE2E2; color: #991B1B; }
.thread__body { font-family: var(--font-body); font-size: 14px; color: var(--color-graphite); line-height: 1.5; white-space: pre-wrap; }

/* Right rail */
.rail { position: sticky; top: 32px; display: flex; flex-direction: column; gap: 20px; }
.rail__status { position: relative; display: flex; flex-direction: column; gap: 8px; padding: 24px 24px 20px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 16px; overflow: hidden; }
.rail__status::before { content: ''; position: absolute; left: 0; top: 0; bottom: 0; width: 4px; background: var(--color-graphite); }
.rail__status--ok::before { background: #16A34A; }
.rail__status--warn::before { background: var(--color-accent); }
.rail__status--ink::before { background: var(--color-ink); }
.rail__status--mute::before { background: var(--color-mute); }
.rail__avatar { width: 56px; height: 56px; border-radius: 999px; background: var(--color-ink); color: #fff; display: inline-flex; align-items: center; justify-content: center; font-family: var(--font-display); font-size: 20px; font-weight: 700; margin-bottom: 4px; }
.rail__eyebrow { font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); }
.rail__status-name { font-family: var(--font-display); font-size: 20px; font-weight: 700; color: var(--color-ink); letter-spacing: -0.01em; }
.rail__status-meta { font-family: var(--font-body); font-size: 13px; color: var(--color-fog); }

/* Rail sections */
.rail__section { display: flex; flex-direction: column; gap: 12px; padding: 20px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 16px; }
.rail__section-head { display: flex; align-items: baseline; gap: 10px; }
.rail__section-title { font-family: var(--font-display); font-size: 16px; font-weight: 700; letter-spacing: -0.01em; color: var(--color-ink); margin: 0; }
.rail__hint { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); margin: 0; line-height: 1.5; }

/* Reply form */
.reply-form { display: flex; flex-direction: column; gap: 12px; }
.field { display: flex; flex-direction: column; gap: 6px; }
.field__head { display: flex; align-items: baseline; justify-content: space-between; }
.field > span, .field__head > span:first-child { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); }
.field em { font-style: normal; color: var(--color-mute); font-weight: 400; }
.field__counter { font-family: var(--font-mono); font-size: 11px; color: var(--color-mute); }
.field__counter--over { color: var(--color-danger); }
.field input, .field textarea { padding: 10px 12px; border: 1px solid var(--color-hairline); border-radius: 8px; font-family: var(--font-body); font-size: 13px; color: var(--color-ink); background: #fff; resize: vertical; }
.field textarea { min-height: 96px; line-height: 1.5; }
.field input:focus, .field textarea:focus { outline: none; border-color: var(--color-ink); }

.rail-btn { padding: 12px 18px; border-radius: 999px; font-family: var(--font-body); font-size: 14px; font-weight: 600; cursor: pointer; border: 0; transition: background 120ms, color 120ms, border-color 120ms; display: inline-flex; align-items: center; gap: 6px; }
.rail-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.rail-btn--sm { padding: 8px 12px; font-size: 13px; }
.rail-btn--approve { background: var(--color-ink); color: #fff; }
.rail-btn--approve:hover:not(:disabled) { background: var(--color-graphite); }
.rail-btn--reject { background: transparent; color: var(--color-graphite); border: 1px solid var(--color-hairline); }
.rail-btn--reject:hover:not(:disabled) { border-color: var(--color-ink); background: var(--color-surface); }
.rail-btn--outline { background: transparent; color: var(--color-ink); border: 1px solid var(--color-hairline); }
.rail-btn--outline:hover:not(:disabled) { background: var(--color-surface); }

/* Notes */
.rail__notes { display: flex; flex-direction: column; gap: 12px; padding: 20px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 16px; }
.rail__notes-head { display: flex; align-items: baseline; gap: 10px; }
.rail__notes-title { font-family: var(--font-display); font-size: 16px; font-weight: 700; letter-spacing: -0.01em; color: var(--color-ink); margin: 0; }
.rail__notes-count { font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.08em; color: var(--color-fog); padding: 2px 8px; border-radius: 999px; background: var(--color-surface); }
.rail__notes-empty { padding: 16px; text-align: center; font-family: var(--font-body); font-size: 13px; color: var(--color-fog); background: var(--color-surface); border-radius: 10px; }
.note-form { display: flex; flex-direction: column; gap: 8px; }
.note-form textarea { padding: 10px 12px; border: 1px solid var(--color-hairline); border-radius: 10px; font-family: var(--font-body); font-size: 13px; color: var(--color-ink); background: #fff; resize: vertical; min-height: 68px; }
.note-form textarea:focus { outline: none; border-color: var(--color-ink); }
.notes { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
.note { padding: 12px 14px; background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 10px; }
.note__head { display: flex; gap: 8px; align-items: baseline; }
.note__author { font-family: var(--font-body); font-size: 12px; font-weight: 600; color: var(--color-ink); }
.note__time { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); }
.note__body { font-family: var(--font-body); font-size: 13px; color: var(--color-graphite); line-height: 1.5; margin-top: 6px; }

/* Pills */
.pill { display: inline-block; padding: 3px 10px; border-radius: 999px; font-family: var(--font-body); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
.pill--ok { background: #DCFCE7; color: #14532D; }
.pill--warn { background: var(--color-accent-soft); color: var(--color-accent); }
.pill--ink { background: var(--color-ink); color: #fff; }
.pill--mute { background: var(--color-surface); color: var(--color-fog); border: 1px solid var(--color-hairline); }
.pill--topic { background: var(--color-surface); color: var(--color-graphite); border: 1px solid var(--color-hairline); text-transform: none; letter-spacing: normal; font-weight: 500; }

/* Responsive */
@media (max-width: 1023px) {
  .detail__body { grid-template-columns: 1fr; gap: 32px; }
  .rail { position: static; }
}
</style>
