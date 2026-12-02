<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ImagePicker from '@/components/ImagePicker.vue'
import StripeConnectCard from '@/views/settings/StripeConnectCard.vue'
import CrmSpinner from '@/components/CrmSpinner.vue'
import TeamAccessCard from '@/views/settings/TeamAccessCard.vue'
import EmailSignaturesPanel from '@/views/settings/EmailSignaturesPanel.vue'
import ClubInboxCard from '@/views/settings/ClubInboxCard.vue'
import CustomFieldsPanel from '@/views/settings/CustomFieldsPanel.vue'
import SettingsMediaPanel from '@/components/SettingsMediaPanel.vue'
import { useToast } from '@/composables/useToast'
import { useOnboardingStore } from '@/stores/onboarding'
import { useClubStore } from '@/stores/club'
import { useClubSettingsStore } from '@/stores/clubSettings'
import { useMembershipTiersStore } from '@/stores/membershipTiers'
import { useNotificationsStore } from '@/stores/notifications'
import {
  ApiError,
  billing as billingApi,
  clubs,
  enquiries as enquiriesApi,
  type ClubProfileErrorCode,
  type ClubProfilePatch,
  type EmailDigest,
  type EnquirySettings,
  type EnquiryTopic,
  type MembershipTierListItem,
  type NotificationKind,
  type PlanState,
} from '@torny/api-client'

const toast = useToast()
const onboarding = useOnboardingStore()
const clubStore = useClubStore()
const settingsStore = useClubSettingsStore()
const tiersStore = useMembershipTiersStore()
const notificationsStore = useNotificationsStore()

// Fetch the one-shot settings payload on mount + whenever the active club
// changes. Reads brand.logo_url / favicon_url out of this response instead
// of relying on localStorage or the CORS-blocked `GET /clubs/:id` route.
async function loadSettings() {
  const cid = clubStore.current?.id
  if (typeof cid === 'number') {
    await settingsStore.fetch(cid)
  }
}
async function loadTiers() {
  const cid = clubStore.current?.id
  if (typeof cid === 'number') {
    await tiersStore.fetch(cid)
  } else {
    tiersStore.clear()
  }
}
onMounted(() => { void loadSettings(); void loadTiers() })
watch(() => clubStore.current?.id, () => { void loadSettings(); void loadTiers() })

type SectionKey =
  | 'club'
  | 'media'
  | 'membership'
  | 'custom-fields'
  | 'hours'
  | 'billing'
  | 'team'
  | 'security'
  | 'notifications'
  | 'enquiries'
  | 'integrations'
  | 'email'
  | 'danger'

const SECTIONS: { key: SectionKey; label: string; hint: string }[] = [
  { key: 'club', label: 'Club & brand', hint: 'Logo, colour, tagline, contact, address.' },
  // Briefs 132 + 133 — the media library. Sits next to brand so "where's
  // my logo?" and "where's everything I've uploaded?" live together.
  // Panel owns Images / Videos tab state (`?tab=videos` deep-link).
  { key: 'media', label: 'Media', hint: 'Images, videos, and uploaded assets.' },
  { key: 'membership', label: 'Membership types', hint: 'Tiers, pricing, cadence.' },
  // Brief 105 — custom facets. Club-level config: define once, surfaces
  // pick up automatically (join form renders active ones; Members list
  // filters on searchable ones).
  { key: 'custom-fields', label: 'Custom fields', hint: 'Extra questions for the join form + Members search.' },
  { key: 'hours', label: 'Opening hours', hint: 'Weekly schedule for the clubrooms.' },
  { key: 'billing', label: 'Billing', hint: 'Torny subscription + invoices.' },
  { key: 'team', label: 'Team access', hint: 'Who else can manage the CRM.' },
  { key: 'security', label: 'Security', hint: 'Sign-in, sessions, 2FA.' },
  { key: 'notifications', label: 'Notifications', hint: 'Which kinds ping you in-app + by email.' },
  { key: 'enquiries', label: 'Enquiries', hint: 'Contact-form intake, notify email, auto-reply.' },
  { key: 'email', label: 'Email', hint: 'Inbox address, personal signature, club footer.' },
  { key: 'integrations', label: 'Integrations', hint: 'Stripe, mail, accounting.' },
  { key: 'danger', label: 'Danger zone', hint: 'Archive or transfer the club.' },
]

// Each panel lives at its own URL — /crm/settings/:section — so
// browser back/forward, bookmarks, and Stripe redirects all deep-link
// to the right panel. `active` is a reactive view of the URL.
const route = useRoute()
const router = useRouter()
const VALID_SECTIONS: SectionKey[] = ['club', 'media', 'membership', 'custom-fields', 'hours', 'billing', 'team', 'security', 'notifications', 'enquiries', 'email', 'integrations', 'danger']
const active = computed<SectionKey>(() => {
  const s = route.params.section
  if (typeof s === 'string' && (VALID_SECTIONS as string[]).includes(s)) return s as SectionKey
  return 'club'
})

function goToSection(key: SectionKey) {
  if (key === active.value) return
  void router.push({ name: 'settings', params: { section: key } })
}

// Back-compat: old deep-links used ?tab=X. Redirect them to the new path
// shape so bookmarks keep working. Also normalise the base path to its
// canonical /crm/settings/club form so the URL always reflects state.
onMounted(() => {
  const legacyTab = route.query.tab
  if (typeof legacyTab === 'string' && (VALID_SECTIONS as string[]).includes(legacyTab)) {
    void router.replace({ name: 'settings', params: { section: legacyTab }, query: { ...route.query, tab: undefined } })
    return
  }
  if (!route.params.section) {
    void router.replace({ name: 'settings', params: { section: 'club' } })
  }
})

// ── Membership tiers (brief 36 — real CRUD, no onboarding blob) ─────
// Reads / writes via useMembershipTiersStore. Field edits (tier name /
// description / price, cadence, first-year discount) are buffered in
// local drafts and only PATCHed when the user clicks Save. Add / delete
// / make-default remain one-shot actions.

const CADENCE_UNIT: Record<'annual' | 'monthly' | 'season', string> = {
  annual: 'per year', monthly: 'per month', season: 'per season',
}
const cadenceLabel = computed(() => {
  const c = tiersStore.settings.cadence ?? 'annual'
  return CADENCE_UNIT[c] ?? 'per year'
})

/** Palette rotation for the tone chip — matches the honour-board treatment. */
const TIER_TONES: Array<{ key: string; bg: string; fg: string }> = [
  { key: 'accent', bg: 'var(--color-accent-soft)', fg: 'var(--color-accent-strong)' },
  { key: 'mint', bg: '#DCFCE7', fg: '#166534' },
  { key: 'tangerine', bg: '#FEF3C7', fg: '#92400E' },
  { key: 'violet', bg: '#EDE9FE', fg: '#5B21B6' },
]
function tierToneStyle(tier: MembershipTierListItem): { background: string; color: string } {
  const stored = TIER_TONES.find((t) => t.key === tier.tone)
  const fallback = TIER_TONES[tier.sort_order % TIER_TONES.length]!
  const t = stored ?? fallback
  return { background: t.bg, color: t.fg }
}

function tierErrorMessage(err: unknown): string {
  if (!(err instanceof ApiError)) return err instanceof Error ? err.message : 'Something went wrong.'
  const body = (err.body ?? {}) as { code?: string }
  switch (body.code) {
    case 'default_tier': return 'Promote another tier as the default before deleting this one.'
    case 'last_tier': return 'Every club needs at least one tier. Add another before deleting this one.'
    case 'tier_in_use': return 'Members are still on this tier — move them to another tier first.'
    case 'default_required': return "Can't remove the default flag — promote another tier first."
    case 'bad_type_name': return 'Tier name needs to be 1–80 characters.'
    case 'bad_cadence': return 'Cadence must be Annual, Monthly, or Season.'
    case 'bad_fee': return 'Price has to be a non-negative number.'
    case 'bad_description': return 'Description must be under 500 characters.'
    case 'slug_conflict': return 'A tier with a similar name already exists — pick something more specific.'
    default: return err.message
  }
}

function isSlugConflict(err: unknown): boolean {
  if (!(err instanceof ApiError)) return false
  const body = (err.body ?? {}) as { code?: string }
  return body.code === 'slug_conflict'
}

function uniqueTierName(base = 'New tier'): string {
  const existing = new Set(
    tiersStore.tiers.map((t) => t.type_name.trim().toLowerCase()),
  )
  if (!existing.has(base.toLowerCase())) return base
  for (let n = 2; n < 1000; n++) {
    const candidate = `${base} ${n}`
    if (!existing.has(candidate.toLowerCase())) return candidate
  }
  return `${base} ${Date.now()}`
}

async function addTier() {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number') return
  const nextTone = TIER_TONES[tiersStore.tiers.length % TIER_TONES.length]!.key
  // Retry-on-collision: the backend can return `slug_conflict` even when
  // no visible tier has the same name — e.g. a previously renamed tier
  // whose stored slug is still `new-tier`. Bump the suffix and try again
  // until we run out of retries.
  let attempt = 0
  let name = uniqueTierName()
  while (true) {
    try {
      await tiersStore.create(cid, {
        type_name: name,
        description: 'What this membership includes.',
        fee: 0,
        tone: nextTone,
      })
      toast.success('Tier added.')
      return
    } catch (err) {
      if (isSlugConflict(err) && attempt < 20) {
        attempt++
        name = uniqueTierName(`New tier ${Date.now().toString(36).slice(-4)}`)
        continue
      }
      toast.error(tierErrorMessage(err))
      return
    }
  }
}

async function removeTier(tier: MembershipTierListItem) {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number') return
  const ok = confirm(`Delete the "${tier.type_name}" tier? This cannot be undone.`)
  if (!ok) return
  try {
    await tiersStore.remove(cid, tier.id)
    toast.success('Tier removed.')
  } catch (err) {
    toast.error(tierErrorMessage(err))
  }
}

async function promoteDefault(tier: MembershipTierListItem) {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number' || tier.is_default) return
  try {
    await tiersStore.setDefault(cid, tier.id)
    toast.success(`${tier.type_name} is now the default tier.`)
  } catch (err) {
    toast.error(tierErrorMessage(err))
  }
}

// ── Buffered draft state — writes only fire on Save ────────────────
// Each tier's pending edits live in `tierDrafts[tierId]`. `settingsDraft`
// holds pending cadence + first-year-discount overrides. Template reads
// go through the `draftedX()` helpers so unsaved input stays reflected
// even after the store refetches.

type TierDraft = Partial<Pick<MembershipTierListItem, 'type_name' | 'description' | 'fee'>>
const tierDrafts = reactive<Record<number, TierDraft>>({})
const settingsDraft = reactive<{
  cadence?: 'annual' | 'monthly' | 'season' | null
  first_year_discount?: boolean
  applications_open?: boolean
  application_notification_email?: string | null
}>({})
const membershipSaving = ref(false)

function membershipDirty(): boolean {
  if (Object.keys(settingsDraft).length > 0) return true
  return Object.values(tierDrafts).some((d) => Object.keys(d).length > 0)
}
const isMembershipDirty = computed(membershipDirty)

function draftedTierField<K extends keyof TierDraft>(
  tier: MembershipTierListItem,
  field: K,
): TierDraft[K] {
  const d = tierDrafts[tier.id]
  if (d && field in d) return d[field]
  return tier[field] as TierDraft[K]
}

function stageTierField(
  tier: MembershipTierListItem,
  field: keyof TierDraft,
  value: string | number | null,
) {
  const stored = tier[field] ?? (field === 'fee' ? 0 : null)
  const next = value === '' ? null : value
  const draft = tierDrafts[tier.id] ?? (tierDrafts[tier.id] = {})
  if (next === stored) {
    delete draft[field]
    if (Object.keys(draft).length === 0) delete tierDrafts[tier.id]
    return
  }
  ;(draft as Record<string, unknown>)[field] = next
}

const draftedCadence = computed<'annual' | 'monthly' | 'season'>(
  () => (settingsDraft.cadence ?? tiersStore.settings.cadence ?? 'annual'),
)
const draftedFirstYearDiscount = computed<boolean>(
  () => settingsDraft.first_year_discount ?? tiersStore.settings.first_year_discount,
)
const draftedApplicationsOpen = computed<boolean>(
  () => settingsDraft.applications_open ?? tiersStore.settings.applications_open ?? true,
)
const draftedNotificationEmail = computed<string>({
  get: () => settingsDraft.application_notification_email
    ?? tiersStore.settings.application_notification_email
    ?? '',
  set: (value) => {
    const stored = tiersStore.settings.application_notification_email ?? ''
    const next = value.trim()
    if (next === stored) delete settingsDraft.application_notification_email
    else settingsDraft.application_notification_email = next || null
  },
})

function stageCadence(next: 'annual' | 'monthly' | 'season') {
  if (tiersStore.settings.cadence === next) {
    delete settingsDraft.cadence
    return
  }
  settingsDraft.cadence = next
}
function stageFirstYearDiscount() {
  const next = !draftedFirstYearDiscount.value
  if (next === tiersStore.settings.first_year_discount) {
    delete settingsDraft.first_year_discount
    return
  }
  settingsDraft.first_year_discount = next
}
function stageApplicationsOpen() {
  const stored = tiersStore.settings.applications_open ?? true
  const next = !draftedApplicationsOpen.value
  if (next === stored) {
    delete settingsDraft.applications_open
    return
  }
  settingsDraft.applications_open = next
}

function clearMembershipDrafts() {
  for (const key of Object.keys(tierDrafts)) delete tierDrafts[Number(key)]
  delete settingsDraft.cadence
  delete settingsDraft.first_year_discount
  delete settingsDraft.applications_open
  delete settingsDraft.application_notification_email
}

async function saveMembershipChanges() {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number') return
  if (!membershipDirty() || membershipSaving.value) return
  membershipSaving.value = true
  try {
    const tierIds = Object.keys(tierDrafts).map(Number)
    const tierWrites = tierIds.map((id) => tiersStore.update(cid, id, tierDrafts[id]!))
    const settingsPatch: {
      cadence?: 'annual' | 'monthly' | 'season' | null
      first_year_discount?: boolean
      applications_open?: boolean
      application_notification_email?: string | null
    } = {}
    if ('cadence' in settingsDraft) settingsPatch.cadence = settingsDraft.cadence
    if ('first_year_discount' in settingsDraft) settingsPatch.first_year_discount = settingsDraft.first_year_discount!
    if ('applications_open' in settingsDraft) settingsPatch.applications_open = settingsDraft.applications_open!
    if ('application_notification_email' in settingsDraft) settingsPatch.application_notification_email = settingsDraft.application_notification_email!
    const settingsWrite = Object.keys(settingsPatch).length > 0
      ? [tiersStore.updateSettings(cid, settingsPatch)]
      : []
    const results = await Promise.allSettled([...tierWrites, ...settingsWrite])
    const firstFailure = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined
    if (firstFailure) throw firstFailure.reason
    clearMembershipDrafts()
    toast.success('Membership types saved.')
  } catch (err) {
    toast.error(tierErrorMessage(err))
  } finally {
    membershipSaving.value = false
  }
}

// ── Notifications preferences (brief 40) ─────────────────────
// Per-user, not per-club. One matrix of seven kinds × in-app × email
// + a digest radio. Buffered like the tiers form so the Save button
// stays in charge.
const NOTIFICATION_KINDS: Array<{ key: NotificationKind; label: string; hint: string }> = [
  { key: 'application',      label: 'Applications',      hint: 'New applications land in the inbox.' },
  { key: 'enquiry',          label: 'Enquiries',         hint: 'Someone sent a contact-form message.' },
  { key: 'rsvp',             label: 'Event RSVPs',       hint: 'An event hits a threshold you set.' },
  { key: 'team',             label: 'Team selections',   hint: 'A round needs confirming.' },
  { key: 'publish',          label: 'Website publish',   hint: 'A page deploy finished.' },
  { key: 'payment',          label: 'Payment batches',   hint: 'Dues collection or renewal run finished.' },
  { key: 'member_milestone', label: 'Member milestones', hint: 'A member hits a games / years / trophies milestone.' },
]

interface NotificationDraft {
  perKind: Partial<Record<NotificationKind, Partial<{ in_app: boolean; email: boolean }>>>
  digest?: EmailDigest
}
const notificationDraft = reactive<NotificationDraft>({ perKind: {} })
const notificationSaving = ref(false)

async function loadNotificationSettings() {
  try {
    await notificationsStore.fetchSettings()
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : 'Could not load notification settings.')
  }
}
onMounted(loadNotificationSettings)

function draftedPref(kind: NotificationKind, field: 'in_app' | 'email'): boolean {
  const override = notificationDraft.perKind[kind]?.[field]
  if (typeof override === 'boolean') return override
  const stored = notificationsStore.settings?.per_kind[kind]?.[field]
  return stored ?? false
}
function stagePref(kind: NotificationKind, field: 'in_app' | 'email') {
  const stored = notificationsStore.settings?.per_kind[kind]?.[field] ?? false
  const next = !draftedPref(kind, field)
  const draft = notificationDraft.perKind[kind] ?? (notificationDraft.perKind[kind] = {})
  if (next === stored) {
    delete draft[field]
    if (Object.keys(draft).length === 0) delete notificationDraft.perKind[kind]
    return
  }
  draft[field] = next
}
const draftedDigest = computed<EmailDigest>(
  () => notificationDraft.digest ?? notificationsStore.settings?.email_digest ?? 'off',
)
function stageDigest(next: EmailDigest) {
  const stored = notificationsStore.settings?.email_digest ?? 'off'
  if (next === stored) {
    delete notificationDraft.digest
    return
  }
  notificationDraft.digest = next
}
const isNotificationsDirty = computed<boolean>(
  () => notificationDraft.digest != null || Object.keys(notificationDraft.perKind).length > 0,
)
function clearNotificationDraft() {
  for (const key of Object.keys(notificationDraft.perKind)) delete notificationDraft.perKind[key as NotificationKind]
  delete notificationDraft.digest
}
async function saveNotificationSettings() {
  if (!isNotificationsDirty.value || notificationSaving.value) return
  notificationSaving.value = true
  try {
    const patch: { per_kind?: NotificationDraft['perKind']; email_digest?: EmailDigest } = {}
    if (Object.keys(notificationDraft.perKind).length > 0) patch.per_kind = { ...notificationDraft.perKind }
    if (notificationDraft.digest) patch.email_digest = notificationDraft.digest
    await notificationsStore.saveSettings(patch)
    clearNotificationDraft()
    toast.success('Notification settings saved.')
  } catch (err) {
    const body = err instanceof ApiError ? ((err.body ?? {}) as { code?: string }) : {}
    if (body.code === 'bad_kind') toast.error('One of the kinds looks wrong — refresh and try again.')
    else if (body.code === 'bad_digest') toast.error('Pick a valid digest schedule (Off / Daily / Weekly).')
    else toast.error(err instanceof ApiError ? err.message : 'Could not save notification settings.')
  } finally {
    notificationSaving.value = false
  }
}

// ── Enquiries settings (brief 41) ─────────────────────────────
// Owner knobs for the public contact-form: intake toggle, notify
// email, auto-reply body, and topics allowlist. Buffered like the
// tiers form so a stray click doesn't fire a PATCH.
const ENQUIRY_TOPICS: Array<{ key: EnquiryTopic; label: string }> = [
  { key: 'membership', label: 'Membership' },
  { key: 'events', label: 'Events & roll-ups' },
  { key: 'facilities', label: 'Facilities hire' },
  { key: 'general', label: 'General enquiry' },
  { key: 'media', label: 'Media' },
]
const enquirySettings = ref<EnquirySettings | null>(null)
const enquirySettingsLoading = ref(false)
const enquirySettingsSaving = ref(false)
const enquiryDraft = reactive<{
  enquiries_open?: boolean
  enquiry_notification_email?: string | null
  auto_reply_body?: string | null
  topics_enabled?: EnquiryTopic[]
}>({})

async function loadEnquirySettings() {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number') return
  enquirySettingsLoading.value = true
  try {
    // Reads via GET /clubs/:id/settings.enquiries — but the api-client
    // doesn't have a dedicated getter for that yet, so we PATCH with an
    // empty body which server returns the merged settings.
    enquirySettings.value = await enquiriesApi.updateSettings(cid, {})
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : 'Could not load enquiry settings.')
  } finally {
    enquirySettingsLoading.value = false
  }
}
onMounted(loadEnquirySettings)
watch(() => clubStore.current?.id, loadEnquirySettings)

function draftedEnquiriesOpen(): boolean {
  return enquiryDraft.enquiries_open ?? enquirySettings.value?.enquiries_open ?? true
}
const draftedEnquiriesOpenVal = computed(draftedEnquiriesOpen)
function stageEnquiriesOpen() {
  const stored = enquirySettings.value?.enquiries_open ?? true
  const next = !draftedEnquiriesOpen()
  if (next === stored) { delete enquiryDraft.enquiries_open; return }
  enquiryDraft.enquiries_open = next
}
const draftedNotifyEmail = computed<string>({
  get: () => (enquiryDraft.enquiry_notification_email
    ?? enquirySettings.value?.enquiry_notification_email
    ?? ''),
  set: (v) => {
    const stored = enquirySettings.value?.enquiry_notification_email ?? ''
    const next = v.trim()
    if (next === stored) delete enquiryDraft.enquiry_notification_email
    else enquiryDraft.enquiry_notification_email = next || null
  },
})
const draftedAutoReply = computed<string>({
  get: () => (enquiryDraft.auto_reply_body
    ?? enquirySettings.value?.auto_reply_body
    ?? ''),
  set: (v) => {
    const stored = enquirySettings.value?.auto_reply_body ?? ''
    if (v === stored) delete enquiryDraft.auto_reply_body
    else enquiryDraft.auto_reply_body = v || null
  },
})
function draftedTopics(): EnquiryTopic[] {
  return enquiryDraft.topics_enabled ?? enquirySettings.value?.topics_enabled ?? []
}
function isTopicEnabled(t: EnquiryTopic): boolean {
  const list = draftedTopics()
  // Empty list = all allowed.
  return list.length === 0 || list.includes(t)
}
function toggleTopic(t: EnquiryTopic) {
  const current = draftedTopics()
  // If the current state is "all enabled" (empty list), moving to a
  // subset means initialising with every topic except the toggled one.
  const base = current.length === 0 ? ENQUIRY_TOPICS.map((x) => x.key) : [...current]
  const idx = base.indexOf(t)
  if (idx >= 0) base.splice(idx, 1)
  else base.push(t)
  // If the user has re-enabled every topic, collapse back to "all".
  const isFullSet = base.length === ENQUIRY_TOPICS.length
  const stored = enquirySettings.value?.topics_enabled ?? []
  const nextArr = isFullSet ? [] : base
  const isSame = nextArr.length === stored.length && nextArr.every((x) => stored.includes(x))
  if (isSame) delete enquiryDraft.topics_enabled
  else enquiryDraft.topics_enabled = nextArr
}
const isEnquiryDirty = computed(() => Object.keys(enquiryDraft).length > 0)
function clearEnquiryDraft() {
  delete enquiryDraft.enquiries_open
  delete enquiryDraft.enquiry_notification_email
  delete enquiryDraft.auto_reply_body
  delete enquiryDraft.topics_enabled
}
async function saveEnquirySettings() {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number' || !isEnquiryDirty.value) return
  enquirySettingsSaving.value = true
  try {
    enquirySettings.value = await enquiriesApi.updateSettings(cid, enquiryDraft)
    clearEnquiryDraft()
    toast.success('Enquiry settings saved.')
  } catch (err) {
    const body = err instanceof ApiError ? ((err.body ?? {}) as { code?: string }) : {}
    if (body.code === 'bad_topics') toast.error('One of the topic slugs looks wrong.')
    else toast.error(err instanceof ApiError ? err.message : 'Could not save enquiry settings.')
  } finally {
    enquirySettingsSaving.value = false
  }
}

// ── Opening hours (shared with onboarding store) ───────────────
const HOURS_DAYS = [
  { key: 'mon', label: 'Monday' },
  { key: 'tue', label: 'Tuesday' },
  { key: 'wed', label: 'Wednesday' },
  { key: 'thu', label: 'Thursday' },
  { key: 'fri', label: 'Friday' },
  { key: 'sat', label: 'Saturday' },
  { key: 'sun', label: 'Sunday' },
] as const

function toggleDay(key: (typeof HOURS_DAYS)[number]['key']) {
  onboarding.data.hours[key].open = !onboarding.data.hours[key].open
}
function saveHours() {
  toast.success('Opening hours saved.')
}

// ── Brand ──────────────────────────────────────────────────────
const brandSwatches = ['#2563EB', '#DC2626', '#16A34A', '#EA580C', '#7C3AED', '#0F766E', '#0A0A0B']

/**
 * Logo / favicon two-way binding — reads from `settingsStore.data.brand`
 * (populated by `GET /clubs/:id/settings` on mount) and writes through
 * `PATCH /clubs/:id/brand-assets`. Merge the PATCH response back into both
 * the settings store (so the page keeps showing it after save) and the
 * club store (so the sidebar / other surfaces stay in sync).
 *
 * Do NOT read from `clubStore.current.logoUrl` alone — that's populated by
 * `hydrateFull()` which hits the CORS-blocked `GET /clubs/:id` (brief 30).
 */
const brandLogoUrl = computed<string>({
  get: () => settingsStore.data?.brand?.logo_url ?? clubStore.current?.logoUrl ?? '',
  set: (value) => { void persistBrandAsset('logo_url', value) },
})
const brandFaviconUrl = computed<string>({
  get: () => settingsStore.data?.brand?.favicon_url ?? clubStore.current?.faviconUrl ?? '',
  set: (value) => { void persistBrandAsset('favicon_url', value) },
})

async function persistBrandAsset(field: 'logo_url' | 'favicon_url', value: string) {
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') {
    toast.error('No active club — refresh and try again.')
    return
  }
  const payload = { [field]: value || null } as Record<'logo_url' | 'favicon_url', string | null>
  try {
    const res = await clubs.updateBrandAssets(clubId, payload)
    settingsStore.patchBrand({ logo_url: res.logo_url, favicon_url: res.favicon_url })
    clubStore.setBrandAssets({
      logoUrl: res.logo_url,
      faviconUrl: res.favicon_url,
    })
    toast.success(value ? `${field === 'logo_url' ? 'Logo' : 'Favicon'} saved.` : `${field === 'logo_url' ? 'Logo' : 'Favicon'} removed.`)
  } catch (err) {
    const msg = err instanceof ApiError ? err.message : `Could not save ${field.replace('_', ' ')}`
    toast.error(msg || 'Could not save')
  }
}

function saveBrand() {
  toast.success('Brand saved.')
}

/**
 * Club profile — the shared fields (name, email, phone, address) live on
 * `onboarding.data` so they hydrate from the backend per club and stay in
 * sync with the wizard. The onboarding store gates its PATCH watch on
 * `!completed`, so edits made here after onboarding don't overwrite the
 * server; a proper PATCH /clubs/:id endpoint is a follow-up.
 *
 * The remaining fields (legalName, incorporationNumber, timeZone) aren't in
 * the wizard schema — held locally with sensible defaults for now.
 */
const clubExtra = ref({
  legalName: '',
  incorporationNumber: '',
  timeZone: 'Pacific/Auckland',
  // Brief 137 — map pin coordinates. Kept as strings so empty = null;
  // parsed to numbers at patch-build time. Admins typing partials
  // (e.g. "-41.1" halfway through) don't trigger validation until Save.
  latitude: '',
  longitude: '',
})

/** Full postal address as one line — the wizard splits this into
 *  street / suburb / region / country, this composes for display. */
const fullAddress = computed({
  get: () => [
    onboarding.data.address,
    onboarding.data.suburb,
    onboarding.data.region,
    onboarding.data.country,
  ].filter((s) => s && s.trim().length > 0).join(', '),
  set: (v: string) => { onboarding.data.address = v },
})

// ── Billing — live backend state (briefs 86 + 87 + 88) ─────────────
// Fetched from GET /clubs/:cid/plan on mount + re-fetched after a
// Stripe round-trip. No more hardcoded invoices — Stripe's Customer
// Portal owns that surface.
const billingState = ref<PlanState | null>(null)
const billingLoading = ref(false)
const billingError = ref<string | null>(null)
const billingBusy = ref<'checkout' | 'portal' | null>(null)

async function loadBilling() {
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') return
  billingLoading.value = true
  billingError.value = null
  try {
    billingState.value = await billingApi.get(clubId)
  } catch (err) {
    billingError.value = err instanceof ApiError ? err.message : 'Could not load billing.'
  } finally {
    billingLoading.value = false
  }
}

watch(
  () => [clubStore.current?.id, active.value] as const,
  ([cid, panel]) => {
    if (panel === 'billing' && typeof cid === 'number' && billingState.value?.plan == null) {
      void loadBilling()
    }
  },
  { immediate: true },
)

const billingPriceText = computed(() => {
  const s = billingState.value
  if (!s) return ''
  return `$${(s.monthly_price_cents / 100).toFixed(0)} / month · NZD`
})

const billingStatusLabel = computed<{ label: string; tone: 'ok' | 'trial' | 'warn' | 'bad' | 'muted' }>(() => {
  const s = billingState.value
  if (!s) return { label: 'Loading…', tone: 'muted' }
  switch (s.subscription_status) {
    case 'trialing':  return { label: 'Trial active', tone: 'trial' }
    case 'active':    return { label: 'Active', tone: 'ok' }
    case 'past_due':  return { label: 'Payment past due', tone: 'warn' }
    case 'unpaid':    return { label: 'Unpaid — features limited', tone: 'bad' }
    case 'canceled':  return { label: 'Ends at period end', tone: 'warn' }
    case 'paused':    return { label: 'Paused', tone: 'muted' }
    case 'incomplete': return { label: 'Checkout incomplete', tone: 'warn' }
    case 'incomplete_expired': return { label: 'Checkout expired', tone: 'bad' }
    case 'none':      return { label: 'Not subscribed', tone: 'muted' }
  }
  return { label: s.subscription_status, tone: 'muted' }
})

function fmtBillingDate(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' })
}

const billingNextChargeText = computed<string | null>(() => {
  const s = billingState.value
  if (!s) return null
  if (s.subscription_status === 'trialing' && s.trial_ends_at) {
    return `Trial ends ${fmtBillingDate(s.trial_ends_at)} · first charge same day`
  }
  if (s.subscription_status === 'active' && s.current_period_end) {
    return `Next charge ${fmtBillingDate(s.current_period_end)}`
  }
  if (s.subscription_status === 'canceled' && s.current_period_end) {
    return `Pro ends ${fmtBillingDate(s.current_period_end)}, then Starter`
  }
  if (s.subscription_status === 'past_due') {
    return `We couldn't collect your last payment — update your card to keep Pro features`
  }
  return null
})

// Primary + secondary actions depend on subscription state:
// - Never subscribed (none) → "Upgrade to Pro" calls /billing/checkout
// - Trialing / active / past_due → "Manage subscription" opens Stripe Portal
// - Canceled / unpaid → "Resubscribe" calls /billing/checkout
const billingPrimary = computed<{ label: string; action: 'checkout' | 'portal' } | null>(() => {
  const s = billingState.value
  if (!s) return null
  if (s.has_stripe_customer && (s.subscription_status === 'trialing' || s.subscription_status === 'active' || s.subscription_status === 'past_due')) {
    return { label: 'Manage subscription', action: 'portal' }
  }
  if (s.plan === 'starter' && s.subscription_status === 'none') {
    return { label: 'Upgrade to Pro', action: 'checkout' }
  }
  // canceled / unpaid / incomplete — invite them to resubscribe
  return { label: 'Resubscribe to Pro', action: 'checkout' }
})

async function doBillingCheckout() {
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') return
  billingBusy.value = 'checkout'
  try {
    const origin = typeof window !== 'undefined' ? window.location.origin : ''
    const res = await billingApi.checkout(clubId, {
      plan: 'pro',
      success_url: `${origin}/crm/billing/success`,
      cancel_url: `${origin}/crm/settings/billing?result=cancel`,
    })
    if (typeof window !== 'undefined') window.location.href = res.checkout_url
  } catch (err) {
    const msg = err instanceof ApiError ? err.message : 'Could not open checkout.'
    toast.error(msg)
    billingBusy.value = null
  }
}

async function doBillingPortal() {
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') return
  billingBusy.value = 'portal'
  try {
    const origin = typeof window !== 'undefined' ? window.location.origin : ''
    const res = await billingApi.portal(clubId, { return_url: `${origin}/crm/settings/billing?result=updated` })
    if (typeof window !== 'undefined') window.location.href = res.portal_url
  } catch (err) {
    const msg = err instanceof ApiError ? err.message : 'Could not open billing portal.'
    toast.error(msg)
    billingBusy.value = null
  }
}

function runBillingPrimary() {
  const p = billingPrimary.value
  if (!p) return
  if (p.action === 'checkout') void doBillingCheckout()
  else void doBillingPortal()
}

// Plan comparison catalog — mirrors the signup wizard
// (apps/torny-web/pages/signup/index.vue). Features copy is product
// marketing, kept in-sync by hand across the two surfaces until there's
// a shared /plans endpoint worth having.
interface PlanCatalogEntry {
  key: 'starter' | 'pro'
  label: string
  priceDollars: number
  blurb: string
  included: string[]
  excluded: string[]
}

const planCatalog: PlanCatalogEntry[] = [
  {
    key: 'starter',
    label: 'Starter',
    priceDollars: 39,
    blurb: 'The essentials — memberships, comms, events, payments, public website.',
    included: [
      'Public website + domain',
      'Memberships, applications, payments',
      'Event calendar + RSVPs',
      'Email campaigns + templates',
      'Public enquiries inbox',
    ],
    excluded: [
      'Venue bookings · Pro only',
      'Tournaments + team selections · Pro',
      'Honour boards · Pro',
    ],
  },
  {
    key: 'pro',
    label: 'Pro',
    priceDollars: 79,
    blurb: 'Everything in Starter, plus the pieces a venue or sports club needs.',
    included: [
      'Everything in Starter',
      'Venue bookings + packages + capacity',
      'Tournaments (draw, roster, payments)',
      'Team selections + announcements',
      'Honour boards + history',
      'Stripe Connect for deposits + entries',
      'Priority support',
    ],
    excluded: [],
  },
]

function planSwitchLabel(target: 'starter' | 'pro'): string {
  const current = billingState.value?.plan
  if (target === current) return 'Current plan'
  if (target === 'pro') return 'Upgrade to Pro'
  return 'Switch to Starter'
}

// When the org already has a Stripe customer, plan changes go through
// the Billing Portal (Stripe owns the proration UX). First-time
// purchases go through Checkout.
async function switchPlan(target: 'starter' | 'pro') {
  const s = billingState.value
  if (!s || target === s.plan) return
  if (s.has_stripe_customer) {
    await doBillingPortal()
  } else {
    if (target === 'starter') {
      toast.info('Starter is your current plan while trialing. Pick Pro to upgrade.')
      return
    }
    await doBillingCheckout()
  }
}

// Stripe Checkout success routes through /crm/billing/success — that
// view handles its own toast + state refresh. Here we only need the
// cancel path and the Billing Portal's `?result=updated` return.
//
// Why poll on `updated`: Stripe's `customer.subscription.updated`
// webhook ping to the backend is async. The admin can land back on
// this page before the backend has applied the plan/status change.
// We re-fetch billing state immediately, then poll every 2s for up
// to 20s or until something changed. Once the new state is in, we
// drop the `?result=updated` query so a browser refresh doesn't
// re-trigger the poll.
async function pollBillingAfterReturn() {
  const before = billingState.value
  const snapshot = before
    ? `${before.plan}|${before.subscription_status}|${before.current_period_end ?? ''}`
    : ''
  for (let attempt = 0; attempt < 10; attempt++) {
    await loadBilling()
    const after = billingState.value
    const afterKey = after
      ? `${after.plan}|${after.subscription_status}|${after.current_period_end ?? ''}`
      : ''
    if (afterKey && afterKey !== snapshot) break
    await new Promise((r) => setTimeout(r, 2000))
  }
}

onMounted(async () => {
  const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '')
  const result = params.get('result')
  if (result === 'cancel') {
    toast.info('Checkout cancelled.')
    return
  }
  if (result === 'updated') {
    toast.success('Subscription updated.')
    // Drop the query param so a refresh doesn't re-poll.
    void router.replace({ name: 'settings', params: { section: 'billing' } })
    await pollBillingAfterReturn()
  }
})


const security = ref({
  twoFactor: false,
  passkey: false,
  sessions: [
    { id: 's1', device: 'MacBook Pro · Chrome', ip: '203.0.113.14', when: 'Now', current: true },
    { id: 's2', device: 'iPad · Safari', ip: '203.0.113.14', when: 'Yesterday', current: false },
    { id: 's3', device: 'iPhone · Torny app', ip: '203.0.113.14', when: '3 days ago', current: false },
  ],
})

const integrations = ref([
  { id: 'stripe', label: 'Stripe', description: 'Take card payments for dues and events.', status: 'connected' },
  { id: 'ses', label: 'AWS SES', description: 'Send email campaigns from your own domain.', status: 'available' },
  { id: 'xero', label: 'Xero', description: 'Export invoices to your ledger.', status: 'available' },
])

// ── Simple button handlers ─────────────────────────────────────
/** Save handler for the Club profile card — brief 136.
 *
 *  Writes to the canonical `clubs_data` columns the public `/site`
 *  payload reads. PATCHes only the fields that changed since the last
 *  save (or since load, if this is the first save in the session) so
 *  the server's revalidate reason stays specific.
 *
 *  Inputs still bind to the existing refs (`onboarding.data.*` for
 *  wizard-tracked fields, `clubExtra.*` for FE-local ones) — those are
 *  the display source. This handler just reads their current values,
 *  diffs against the committed snapshot, and ships the delta. */
const clubProfileSaving = ref(false)

/** Snapshot of the last-saved profile values. Used for dirty detection
 *  in `saveClubProfile()`. Seeded from the current input state on first
 *  load and replaced with the server echo after every successful save. */
const clubProfileCommitted = ref<ClubProfilePatch>({})

function currentProfileSnapshot(): ClubProfilePatch {
  return {
    name:                 (onboarding.data.clubName ?? '').trim() || null,
    tagline:              (onboarding.data.tagline  ?? '').trim() || null,
    short_description:    (onboarding.data.shortDescription ?? '').trim() || null,
    year_founded:         parseYearFounded(onboarding.data.yearFounded),
    legal_name:           clubExtra.value.legalName.trim() || null,
    incorporation_number: clubExtra.value.incorporationNumber.trim() || null,
    time_zone:            clubExtra.value.timeZone.trim() || null,
    email:                (onboarding.data.email ?? '').trim() || null,
    phone:                (onboarding.data.phone ?? '').trim() || null,
    address:              (onboarding.data.address ?? '').trim() || null,
    google_maps_url:      null,  // No input exists for this field today.
    latitude:             parseCoord(clubExtra.value.latitude),
    longitude:            parseCoord(clubExtra.value.longitude),
  }
}

/** Parse a user-typed coordinate string. Empty / whitespace / NaN → null
 *  so the server's "both or neither" rule gracefully handles half-filled
 *  inputs via the pair guard in `buildProfilePatch`. */
function parseCoord(raw: string | number | null | undefined): number | null {
  if (raw == null) return null
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim())
  return Number.isFinite(n) ? n : null
}

/** Year can be an onboarding-store string ("1945") or already a number;
 *  "" / NaN → null so the backend doesn't 422 on empty-but-present. */
function parseYearFounded(raw: string | number | null | undefined): number | null {
  if (raw == null) return null
  const n = typeof raw === 'number' ? raw : Number(String(raw).trim())
  return Number.isFinite(n) && n > 0 ? n : null
}

function buildProfilePatch(): ClubProfilePatch {
  const next = currentProfileSnapshot()
  const base = clubProfileCommitted.value
  const patch: ClubProfilePatch = {}
  const keys: (keyof ClubProfilePatch)[] = [
    'name', 'tagline', 'short_description', 'year_founded',
    'legal_name', 'incorporation_number', 'time_zone',
    'email', 'phone', 'address', 'google_maps_url',
    'latitude', 'longitude',
  ]
  for (const k of keys) {
    if ((next[k] ?? null) !== (base[k] ?? null)) {
      ;(patch as Record<string, unknown>)[k] = next[k]
    }
  }
  // Brief 137 both-or-neither guard. The server rejects `{ latitude: … }`
  // without `longitude` (or vice versa) with 422 coordinates_incomplete,
  // so if either coordinate is dirty, send both to pass validation.
  if (('latitude' in patch) !== ('longitude' in patch)) {
    patch.latitude = next.latitude
    patch.longitude = next.longitude
  }
  return patch
}

function clubProfileErrorCopy(code: ClubProfileErrorCode | string): string {
  switch (code) {
    case 'name_invalid':                 return 'Club name is required.'
    case 'name_too_long':                return 'Club name is too long (max 120 characters).'
    case 'tagline_too_long':             return 'Tagline is too long (max 160 characters).'
    case 'short_description_too_long':   return 'Description is too long.'
    case 'year_founded_out_of_range':    return 'Founding year must be between 1800 and now.'
    case 'legal_name_too_long':          return 'Legal name is too long.'
    case 'incorporation_number_too_long': return 'Incorporation number is too long.'
    case 'time_zone_invalid':            return 'That isn\'t a valid time zone (try "Pacific/Auckland").'
    case 'email_invalid':                return 'That doesn\'t look like a valid email address.'
    case 'phone_too_long':               return 'Phone number is too long.'
    case 'address_too_long':             return 'Address is too long.'
    case 'google_maps_url_invalid':      return 'Google Maps URL must start with https://.'
    case 'latitude_invalid':             return 'Latitude must be a number between -90 and 90.'
    case 'longitude_invalid':            return 'Longitude must be a number between -180 and 180.'
    case 'coordinates_incomplete':       return 'Enter both latitude and longitude, or leave both blank.'
    case 'forbidden':                    return 'You don\'t have access to this club\'s profile.'
    case 'forbidden_permission':         return 'You need the "settings:profile" permission to edit club identity.'
    case 'not_found':                    return 'This club no longer exists on the backend.'
    case 'account_suspended':            return 'This club is suspended — settings can\'t be changed right now.'
    case 'bad_json':                     return 'Could not save that change — try again.'
    default:                             return 'Could not save club profile.'
  }
}

async function saveClubProfile() {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number' || clubProfileSaving.value) return

  // Seed the committed baseline the first time we save in a session so
  // the dirty diff doesn't try to send every field.
  if (Object.keys(clubProfileCommitted.value).length === 0) {
    clubProfileCommitted.value = currentProfileSnapshot()
  }

  const patch = buildProfilePatch()
  if (Object.keys(patch).length === 0) {
    toast.info('No changes to save.')
    return
  }

  clubProfileSaving.value = true
  try {
    const res = await clubs.updateProfile(cid, patch)
    // Replace the committed snapshot with the server echo so the next
    // diff is based on true server state, not the client's optimistic
    // read.
    clubProfileCommitted.value = {
      name: res.name,
      tagline: res.tagline,
      short_description: res.short_description,
      year_founded: res.year_founded,
      legal_name: res.legal_name,
      incorporation_number: res.incorporation_number,
      time_zone: res.time_zone,
      email: res.email,
      phone: res.phone,
      address: res.address,
      google_maps_url: res.google_maps_url,
      latitude: res.latitude,
      longitude: res.longitude,
    }
    // Brief 137 — the response may carry server-derived coordinates the
    // FE didn't send (parsed from google_maps_url or geocoded from the
    // address via Nominatim). Sync the inputs so admins see what landed.
    clubExtra.value.latitude  = res.latitude  == null ? '' : String(res.latitude)
    clubExtra.value.longitude = res.longitude == null ? '' : String(res.longitude)
    toast.success('Club profile saved.')
    // Refresh the club store so the top-bar / sidebar name picks up
    // any identity edits. Fire-and-forget.
    void clubStore.hydrateFull({ force: true })
  } catch (err) {
    if (err instanceof ApiError) {
      toast.error(clubProfileErrorCopy(err.code ?? ''))
    } else {
      toast.error(err instanceof Error ? err.message : 'Could not save club profile.')
    }
  } finally {
    clubProfileSaving.value = false
  }
}
function signOutSession(id: string) {
  security.value.sessions = security.value.sessions.filter((s) => s.id !== id)
  toast.info('Session signed out.')
}
function toggleIntegration(id: string) {
  const i = integrations.value.find((x) => x.id === id)
  if (!i) return
  if (i.status === 'connected') {
    i.status = 'available'
    toast.info(`Disconnected ${i.label}.`)
  } else {
    i.status = 'connected'
    toast.success(`${i.label} connected.`)
  }
}
</script>

<template>
  <div class="settings">
    <header class="settings__header">
      <div>
        <div class="settings__eyebrow">Account</div>
        <h1 class="settings__heading">Settings</h1>
        <p class="settings__sub">Club record, billing, who has access, and the plumbing behind it.</p>
      </div>
    </header>

    <div class="settings__grid">
      <aside class="nav">
        <ul>
          <li
            v-for="s in SECTIONS"
            :key="s.key"
            class="nav__item"
            :class="{ 'is-active': active === s.key, 'is-danger': s.key === 'danger' }"
            @click="goToSection(s.key)"
          >
            <div class="nav__label">{{ s.label }}</div>
            <div class="nav__hint">{{ s.hint }}</div>
          </li>
        </ul>
      </aside>

      <section class="pane">
        <!-- Club profile -->
        <template v-if="active === 'club'">
          <!-- Brand — sits above the profile fields as the visual anchor -->
          <div class="card">
            <div class="card__head">
              <div>
                <div class="card__eyebrow">Visual identity</div>
                <h2 class="card__title">Brand</h2>
              </div>
              <button class="btn btn--outline" @click="saveBrand">Save changes</button>
            </div>
            <p class="card__sub">A logo, an accent colour, and a short tagline. Rendered across the CRM, the public site, and Torny apps.</p>

            <div class="brand-grid">
              <div class="brand-card">
                <ImagePicker
                  v-model="brandLogoUrl"
                  content-type="avatar"
                  aspect="1 / 1"
                  label="Logo"
                  hint="Square, PNG or SVG. Shows in the header, footer, and open-graph share card."
                />
              </div>
              <div class="brand-card">
                <ImagePicker
                  v-model="brandFaviconUrl"
                  content-type="avatar"
                  aspect="1 / 1"
                  label="Favicon"
                  hint="32×32 PNG. Shows in the browser tab."
                  :max-size-mb="1"
                />
              </div>
            </div>

            <div class="brand-card">
              <div class="accent-head">
                <div>
                  <div class="field__label">Accent colour</div>
                  <div class="accent-sub">Used on buttons, links, and highlights across your site.</div>
                </div>
                <div class="hex">
                  <span class="hex__swatch" :style="{ background: onboarding.data.accentColour }" />
                  <span class="hex__code">{{ onboarding.data.accentColour.toUpperCase() }}</span>
                </div>
              </div>
              <div class="swatches">
                <button
                  v-for="c in brandSwatches"
                  :key="c"
                  type="button"
                  class="swatch-btn"
                  :class="{ 'is-on': onboarding.data.accentColour.toLowerCase() === c.toLowerCase() }"
                  :style="{ background: c, '--ring': c } as any"
                  @click="onboarding.data.accentColour = c"
                />
                <label class="swatch-btn swatch-btn--custom">
                  <span>#</span>
                  <input type="color" v-model="onboarding.data.accentColour" />
                </label>
              </div>
            </div>

            <label class="field">
              <div class="field-head">
                <span class="field__label">Tagline</span>
                <span class="field__count">{{ onboarding.data.tagline.length }} / 80</span>
              </div>
              <input v-model="onboarding.data.tagline" maxlength="80" class="tagline" placeholder="Wellington's home for social bowls since 1898." />
              <span class="field__hint">One short line. Appears under your club name on the public site.</span>
            </label>
          </div>

          <div class="card">
            <div class="card__head">
              <div>
                <div class="card__eyebrow">Public identity</div>
                <h2 class="card__title">Club profile</h2>
              </div>
              <button class="btn btn--outline" :disabled="clubProfileSaving" @click="saveClubProfile">
                {{ clubProfileSaving ? 'Saving…' : 'Save changes' }}
              </button>
            </div>
            <div class="grid">
              <div class="field">
                <label>Club name</label>
                <input v-model="onboarding.data.clubName" />
              </div>
              <div class="field">
                <label>Legal name</label>
                <input v-model="clubExtra.legalName" />
              </div>
              <div class="field">
                <label>Incorporation number</label>
                <input v-model="clubExtra.incorporationNumber" />
              </div>
              <div class="field">
                <label>Time zone</label>
                <input v-model="clubExtra.timeZone" />
              </div>
              <div class="field">
                <label>Public email</label>
                <input v-model="onboarding.data.email" />
              </div>
              <div class="field">
                <label>Public phone</label>
                <input v-model="onboarding.data.phone" />
              </div>
              <div class="field field--wide">
                <label>Postal address</label>
                <input v-model="fullAddress" />
              </div>
              <!-- Brief 137 — map pin coordinates. Both or neither. Leave
                   blank and the backend derives them from the address
                   (parsed from google_maps_url if present, else geocoded
                   via Nominatim). Response may fill these in. -->
              <div class="field">
                <label>Latitude</label>
                <input v-model="clubExtra.latitude" type="text" inputmode="decimal" placeholder="-41.1725" />
              </div>
              <div class="field">
                <label>Longitude</label>
                <input v-model="clubExtra.longitude" type="text" inputmode="decimal" placeholder="174.9530" />
              </div>
            </div>
          </div>

        </template>

        <!-- Billing (live — briefs 86/87/88) -->
        <template v-else-if="active === 'billing'">
          <div v-if="billingLoading && !billingState" class="card">
            <p class="card__body billing-loading">
              <CrmSpinner size="sm" label="Loading plan" />
              <span>Loading plan…</span>
            </p>
          </div>

          <div v-else-if="billingError" class="card card--warn">
            <div class="card__eyebrow">Couldn't load billing</div>
            <p class="card__body">{{ billingError }}</p>
            <div class="card__actions">
              <button class="btn btn--outline" @click="loadBilling()">Try again</button>
            </div>
          </div>

          <template v-else-if="billingState">
            <div class="card">
              <div class="card__head">
                <div>
                  <div class="card__eyebrow">Plan</div>
                  <h2 class="card__title">
                    {{ billingState.plan === 'pro' ? 'Pro' : 'Starter' }}
                    <span
                      class="billing-pill"
                      :class="`billing-pill--${billingStatusLabel.tone}`"
                    >{{ billingStatusLabel.label }}</span>
                  </h2>
                  <p class="card__body">{{ billingPriceText }}</p>
                  <p v-if="billingNextChargeText" class="card__body card__body--muted">
                    {{ billingNextChargeText }}
                  </p>
                </div>
                <div v-if="billingPrimary" class="card__actions">
                  <button
                    class="btn btn--primary btn--busy"
                    :disabled="billingBusy !== null"
                    @click="runBillingPrimary"
                  >
                    <CrmSpinner v-if="billingBusy === billingPrimary.action" size="sm" label="Opening" />
                    <span v-else>{{ billingPrimary.label }}</span>
                  </button>
                  <button
                    v-if="billingState.has_stripe_customer && billingPrimary.action === 'checkout'"
                    class="btn btn--outline btn--busy"
                    :disabled="billingBusy !== null"
                    @click="doBillingPortal()"
                  >
                    <CrmSpinner v-if="billingBusy === 'portal'" size="sm" label="Opening" />
                    <span v-else>Manage billing</span>
                  </button>
                </div>
              </div>
            </div>

            <!-- Plan comparison — always renders, highlights current plan -->
            <div class="card">
              <div class="card__eyebrow">What's included</div>
              <h2 class="card__title plan-compare__title">Starter vs Pro</h2>
              <div class="plan-compare">
                <div
                  v-for="p in planCatalog"
                  :key="p.key"
                  class="plan-compare__col"
                  :class="{
                    'plan-compare__col--current': billingState.plan === p.key,
                    'plan-compare__col--pro': p.key === 'pro',
                  }"
                >
                  <div class="plan-compare__badge-row">
                    <div class="plan-compare__eyebrow">{{ p.label.toUpperCase() }}</div>
                    <span v-if="billingState.plan === p.key" class="plan-compare__tag">Your plan</span>
                    <span v-else-if="p.key === 'pro'" class="plan-compare__tag plan-compare__tag--reco">Recommended</span>
                  </div>
                  <div class="plan-compare__price">
                    <span class="plan-compare__amount">${{ p.priceDollars }}</span>
                    <span class="plan-compare__period">/ month · NZD</span>
                  </div>
                  <p class="plan-compare__blurb">{{ p.blurb }}</p>
                  <ul class="plan-compare__list">
                    <li v-for="f in p.included" :key="f">
                      <span class="plan-compare__check" aria-hidden="true">✓</span>{{ f }}
                    </li>
                    <li v-for="f in p.excluded" :key="`x-${f}`" class="plan-compare__list-muted">
                      <span class="plan-compare__check plan-compare__check--mute" aria-hidden="true">—</span>{{ f }}
                    </li>
                  </ul>
                  <div class="plan-compare__cta-row">
                    <button
                      v-if="billingState.plan === p.key"
                      class="btn btn--outline"
                      disabled
                    >Current plan</button>
                    <button
                      v-else
                      class="btn btn--busy"
                      :class="p.key === 'pro' ? 'btn--primary' : 'btn--outline'"
                      :disabled="billingBusy !== null"
                      @click="switchPlan(p.key)"
                    >
                      <CrmSpinner v-if="billingBusy !== null" size="sm" label="Opening" />
                      <span v-else>{{ planSwitchLabel(p.key) }}</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <div v-if="billingState.has_stripe_customer" class="card">
              <div class="card__head">
                <div>
                  <div class="card__eyebrow">Payment method &amp; invoices</div>
                  <h2 class="card__title">Managed in Stripe</h2>
                  <p class="card__body">Update your card, download invoices, or cancel from the Stripe billing portal.</p>
                </div>
                <button
                  class="btn btn--outline btn--busy"
                  :disabled="billingBusy !== null"
                  @click="doBillingPortal()"
                >
                  <CrmSpinner v-if="billingBusy === 'portal'" size="sm" label="Opening" />
                  <span v-else>Open billing portal</span>
                </button>
              </div>
            </div>
          </template>
        </template>

        <!-- Media — briefs 132 + 133; Images / Videos tabs inside -->
        <template v-else-if="active === 'media'">
          <SettingsMediaPanel />
        </template>

        <!-- Membership types -->
        <template v-else-if="active === 'membership'">
          <div class="card">
            <div class="card__head">
              <div>
                <div class="card__eyebrow">Membership types</div>
                <h2 class="card__title">Tiers &amp; pricing</h2>
              </div>
              <div class="tier__head-actions">
                <span v-if="isMembershipDirty && !membershipSaving" class="tier__saving tier__saving--pending">Unsaved changes</span>
                <button
                  type="button"
                  class="ghost-btn"
                  :disabled="!isMembershipDirty || membershipSaving"
                  @click="clearMembershipDrafts"
                >Discard</button>
                <button
                  type="button"
                  class="primary-btn"
                  :disabled="!isMembershipDirty || membershipSaving"
                  @click="saveMembershipChanges"
                >
                  <CrmSpinner v-if="membershipSaving" size="sm" label="Saving" />
                  <span>{{ membershipSaving ? 'Saving…' : 'Save changes' }}</span>
                </button>
              </div>
            </div>
            <p class="card__sub">Tiers your members pay to join. Prices show on the public /membership page and drive the application flow.</p>

            <div class="applications-controls">
              <div class="applications-controls__row">
                <div>
                  <div class="applications-controls__title">Accept new applications</div>
                  <div class="applications-controls__hint">Off = the public join form returns "applications closed". Existing tiers still show.</div>
                </div>
                <button type="button" class="switch" :class="{ 'is-on': draftedApplicationsOpen }" @click="stageApplicationsOpen"><span class="switch__knob" /></button>
              </div>
              <div class="applications-controls__row applications-controls__row--input">
                <label class="applications-controls__label">
                  <span>Notify email</span>
                  <input
                    v-model="draftedNotificationEmail"
                    type="email"
                    placeholder="inbox@yourclub.co.nz"
                  />
                </label>
                <div class="applications-controls__hint applications-controls__hint--right">Address that gets the "new application" alert. Leave empty to send to the owner.</div>
              </div>
            </div>

            <div class="member-controls">
              <div>
                <div class="field__label">Billing cadence</div>
                <div class="segmented">
                  <button type="button" :class="{ 'is-on': draftedCadence === 'annual' }" @click="stageCadence('annual')">Annual</button>
                  <button type="button" :class="{ 'is-on': draftedCadence === 'monthly' }" @click="stageCadence('monthly')">Monthly</button>
                  <button type="button" :class="{ 'is-on': draftedCadence === 'season' }" @click="stageCadence('season')">Season</button>
                </div>
              </div>
              <div class="discount">
                <span class="discount__dot" />
                <span class="discount__label"><b>First year 20% off</b> — new joiners only</span>
                <button type="button" class="switch" :class="{ 'is-on': draftedFirstYearDiscount }" @click="stageFirstYearDiscount"><span class="switch__knob" /></button>
              </div>
            </div>

            <div v-if="tiersStore.loading && tiersStore.tiers.length === 0" class="tier__loading">
              Loading tiers…
            </div>
            <ul v-else class="tiers">
              <li v-for="tier in tiersStore.sortedTiers" :key="tier.id" class="tier">
                <div class="tier__icon" :style="tierToneStyle(tier)">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="18" height="18"><circle cx="12" cy="8" r="3" /><path d="M5 20c0-3.9 3.1-7 7-7s7 3.1 7 7" /></svg>
                </div>
                <div class="tier__body">
                  <div class="tier__row">
                    <input
                      :value="draftedTierField(tier, 'type_name')"
                      class="tier__name"
                      @input="stageTierField(tier, 'type_name', ($event.target as HTMLInputElement).value)"
                    />
                    <span v-if="tier.is_default" class="tier__flag">Default</span>
                    <button v-else type="button" class="tier__make-default" @click="promoteDefault(tier)">Make default</button>
                  </div>
                  <input
                    :value="draftedTierField(tier, 'description') ?? ''"
                    class="tier__desc"
                    placeholder="What this membership includes."
                    @input="stageTierField(tier, 'description', ($event.target as HTMLInputElement).value || null)"
                  />
                </div>
                <div class="tier__price">
                  <span class="tier__price-sign">$</span>
                  <input
                    :value="draftedTierField(tier, 'fee') ?? 0"
                    type="number"
                    min="0"
                    step="5"
                    class="tier__price-input"
                    @input="stageTierField(tier, 'fee', Number(($event.target as HTMLInputElement).value) || 0)"
                  />
                  <span class="tier__price-unit">{{ cadenceLabel }}</span>
                </div>
                <button v-if="!tier.is_default" type="button" class="tier__remove" aria-label="Remove tier" @click="removeTier(tier)">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" width="14" height="14"><path d="M6 6l12 12M6 18L18 6" /></svg>
                </button>
              </li>
              <button type="button" class="add-tier" @click="addTier">+ Add membership type</button>
            </ul>
          </div>
        </template>

        <!-- Custom fields (brief 105) — club-level facet CRUD. Consumers
             (public join form, Members list chips) pick up what's
             defined here without any per-surface wiring. -->
        <template v-else-if="active === 'custom-fields'">
          <CustomFieldsPanel />
        </template>

        <!-- Opening hours -->
        <template v-else-if="active === 'hours'">
          <div class="card">
            <div class="card__head">
              <div>
                <div class="card__eyebrow">Clubrooms</div>
                <h2 class="card__title">Opening hours</h2>
              </div>
              <button class="btn btn--outline" @click="saveHours">Save changes</button>
            </div>
            <p class="card__sub">When your clubrooms are open. Shown on your public site and drives event scheduling defaults.</p>

            <div class="hours-grid">
              <div v-for="d in HOURS_DAYS" :key="d.key" class="hour-row" :class="{ 'is-closed': !onboarding.data.hours[d.key].open }">
                <button type="button" class="switch switch--sm" :class="{ 'is-on': onboarding.data.hours[d.key].open }" @click="toggleDay(d.key)" aria-label="Toggle open"><span class="switch__knob" /></button>
                <div class="hour-row__day">{{ d.label }}</div>
                <template v-if="onboarding.data.hours[d.key].open">
                  <input v-model="onboarding.data.hours[d.key].from" type="time" class="hour-row__time" />
                  <span class="hour-row__dash">–</span>
                  <input v-model="onboarding.data.hours[d.key].to" type="time" class="hour-row__time" />
                </template>
                <span v-else class="hour-row__closed">Closed</span>
              </div>
            </div>
          </div>
        </template>

        <!-- Team access -->
        <template v-else-if="active === 'team'">
          <TeamAccessCard />
        </template>

        <!-- Security -->
        <template v-else-if="active === 'security'">
          <div class="card">
            <div class="card__eyebrow">Sign-in methods</div>
            <div class="row-switch">
              <div>
                <h3>Two-factor authentication</h3>
                <p>Require a code from your authenticator app on every sign-in.</p>
              </div>
              <button class="switch" :class="{ 'is-on': security.twoFactor }" @click="security.twoFactor = !security.twoFactor">
                <span class="switch__knob" />
              </button>
            </div>
            <div class="row-switch">
              <div>
                <h3>Passkey sign-in</h3>
                <p>Sign in with Face ID / Touch ID on this device.</p>
              </div>
              <button class="switch" :class="{ 'is-on': security.passkey }" @click="security.passkey = !security.passkey">
                <span class="switch__knob" />
              </button>
            </div>
          </div>

          <div class="card">
            <div class="card__eyebrow">Active sessions</div>
            <ul class="rows">
              <li v-for="s in security.sessions" :key="s.id" class="frow frow--sessions">
                <div>
                  <div class="frow__name">{{ s.device }} <span v-if="s.current" class="badge badge--soft">This device</span></div>
                  <div class="frow__meta">{{ s.ip }} · {{ s.when }}</div>
                </div>
                <button v-if="!s.current" class="link link--danger" @click="signOutSession(s.id)">Sign out</button>
              </li>
            </ul>
          </div>
        </template>

        <!-- Notifications -->
        <template v-else-if="active === 'notifications'">
          <div class="card">
            <div class="card__head">
              <div>
                <div class="card__eyebrow">Notifications</div>
                <h2 class="card__title">What pings you</h2>
              </div>
              <div class="tier__head-actions">
                <span v-if="isNotificationsDirty && !notificationSaving" class="tier__saving tier__saving--pending">Unsaved changes</span>
                <button
                  type="button"
                  class="ghost-btn"
                  :disabled="!isNotificationsDirty || notificationSaving"
                  @click="clearNotificationDraft"
                >Discard</button>
                <button
                  type="button"
                  class="primary-btn"
                  :disabled="!isNotificationsDirty || notificationSaving"
                  @click="saveNotificationSettings"
                >
                  <CrmSpinner v-if="notificationSaving" size="sm" label="Saving" />
                  <span>{{ notificationSaving ? 'Saving…' : 'Save changes' }}</span>
                </button>
              </div>
            </div>
            <p class="card__sub">Preferences are per-user — they follow you across clubs. In-app pings show in the bell dropdown; email pings send a transactional email as soon as the event fires.</p>

            <div v-if="notificationsStore.settingsLoading && !notificationsStore.settings" class="tier__loading">
              Loading preferences…
            </div>
            <table v-else class="notif-matrix">
              <thead>
                <tr>
                  <th class="notif-matrix__kind">Kind</th>
                  <th class="notif-matrix__col">In-app</th>
                  <th class="notif-matrix__col">Email</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="k in NOTIFICATION_KINDS" :key="k.key">
                  <td>
                    <div class="notif-matrix__label">{{ k.label }}</div>
                    <div class="notif-matrix__hint">{{ k.hint }}</div>
                  </td>
                  <td class="notif-matrix__toggle-cell">
                    <button type="button" class="switch" :class="{ 'is-on': draftedPref(k.key, 'in_app') }" @click="stagePref(k.key, 'in_app')">
                      <span class="switch__knob" />
                    </button>
                  </td>
                  <td class="notif-matrix__toggle-cell">
                    <button type="button" class="switch" :class="{ 'is-on': draftedPref(k.key, 'email') }" @click="stagePref(k.key, 'email')">
                      <span class="switch__knob" />
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>

            <div class="notif-digest">
              <div class="field__label">Email digest</div>
              <div class="segmented">
                <button type="button" :class="{ 'is-on': draftedDigest === 'off' }" @click="stageDigest('off')">Off</button>
                <button type="button" :class="{ 'is-on': draftedDigest === 'daily' }" @click="stageDigest('daily')">Daily</button>
                <button type="button" :class="{ 'is-on': draftedDigest === 'weekly' }" @click="stageDigest('weekly')">Weekly</button>
              </div>
              <p class="card__sub" style="margin-top: 8px;">Bundles anything you opted into email for above into one send. Immediate emails still fire regardless when Off is picked.</p>
            </div>
          </div>
        </template>

        <!-- Enquiries -->
        <template v-else-if="active === 'enquiries'">
          <div class="card">
            <div class="card__head">
              <div>
                <div class="card__eyebrow">Contact form</div>
                <h2 class="card__title">Enquiry intake</h2>
              </div>
              <div class="tier__head-actions">
                <span v-if="isEnquiryDirty && !enquirySettingsSaving" class="tier__saving tier__saving--pending">Unsaved changes</span>
                <button
                  type="button"
                  class="ghost-btn"
                  :disabled="!isEnquiryDirty || enquirySettingsSaving"
                  @click="clearEnquiryDraft"
                >Discard</button>
                <button
                  type="button"
                  class="primary-btn"
                  :disabled="!isEnquiryDirty || enquirySettingsSaving"
                  @click="saveEnquirySettings"
                >
                  <CrmSpinner v-if="enquirySettingsSaving" size="sm" label="Saving" />
                  <span>{{ enquirySettingsSaving ? 'Saving…' : 'Save changes' }}</span>
                </button>
              </div>
            </div>
            <p class="card__sub">Controls the public /contact form on your site and where new enquiries land.</p>

            <div v-if="enquirySettingsLoading && !enquirySettings" class="tier__loading">
              Loading enquiry settings…
            </div>
            <template v-else>
              <label class="switch-row">
                <div>
                  <div class="switch-row__label">Accept new enquiries</div>
                  <div class="switch-row__hint">Off = the public contact form shows a "not accepting enquiries" message.</div>
                </div>
                <button
                  type="button"
                  class="switch"
                  :class="{ 'is-on': draftedEnquiriesOpenVal }"
                  @click="stageEnquiriesOpen"
                ><span class="switch__knob" /></button>
              </label>

              <label class="field">
                <span class="field__label">Notify email</span>
                <input v-model="draftedNotifyEmail" type="email" placeholder="inbox@yourclub.co.nz" />
                <span class="field__hint">Alert lands here on every new enquiry. Empty = uses your club's contact email.</span>
              </label>

              <label class="field">
                <span class="field__label">Auto-reply body</span>
                <textarea v-model="draftedAutoReply" rows="5" placeholder="Thanks for your message! We'll be in touch within a day or two." />
                <span class="field__hint">Sent to the enquirer straight after they submit. Empty = uses the platform default.</span>
              </label>

              <div class="field__group">
                <div class="field__group-title">Topics accepted</div>
                <p class="field__hint" style="margin: 4px 0 8px;">Uncheck any topic your club doesn't want to receive enquiries about. All checked = accept everything.</p>
                <div class="chip-picker">
                  <template v-for="t in ENQUIRY_TOPICS" :key="t.key">
                    <label class="chip-picker__item">
                      <input
                        type="checkbox"
                        :checked="isTopicEnabled(t.key)"
                        @change="toggleTopic(t.key)"
                      />
                      <span>{{ t.label }}</span>
                    </label>
                  </template>
                </div>
              </div>
            </template>
          </div>
        </template>


        <!-- Email — consolidates everything mail-related (brief 100
             inbox address + brief 102/103 signature manager) so admins
             don't have to hunt across Integrations and Email signatures
             for related settings. -->
        <template v-else-if="active === 'email'">
          <ClubInboxCard />
          <EmailSignaturesPanel />
        </template>

        <!-- Integrations -->
        <template v-else-if="active === 'integrations'">
          <StripeConnectCard />
          <div class="grid grid--intg">
            <article
              v-for="i in integrations.filter((x) => x.id !== 'stripe')"
              :key="i.id"
              class="card card--intg"
            >
              <div class="intg__crest">{{ i.label[0] }}</div>
              <h3 class="intg__label">{{ i.label }}</h3>
              <p class="intg__desc">{{ i.description }}</p>
              <div class="intg__foot">
                <span class="badge" :class="i.status === 'connected' ? 'badge--ok' : 'badge--muted'">{{ i.status }}</span>
                <button class="link" @click="toggleIntegration(i.id)">{{ i.status === 'connected' ? 'Manage' : 'Connect' }}</button>
              </div>
            </article>
          </div>
        </template>

        <!-- Danger -->
        <template v-else>
          <div class="card card--danger">
            <div class="card__eyebrow">Danger zone</div>
            <div class="danger-row">
              <div>
                <h3>Transfer club ownership</h3>
                <p>Hand this club record to another Torny member. You keep your player account.</p>
              </div>
              <button class="btn btn--outline" @click="toast.info('Transfer opens next session.')">Start transfer</button>
            </div>
            <div class="danger-row">
              <div>
                <h3>Archive this club</h3>
                <p>Public site goes read-only, no new members can apply. Reversible for 30 days.</p>
              </div>
              <button class="btn btn--outline" @click="toast.info('Archive flow opens next session.')">Archive</button>
            </div>
            <div class="danger-row danger-row--severe">
              <div>
                <h3>Delete club record</h3>
                <p>Permanently deletes members, events, honour board and website. This cannot be undone.</p>
              </div>
              <button class="btn btn--danger" @click="toast.error('Delete requires committee approval. Contact support.')">Delete permanently</button>
            </div>
          </div>
        </template>
      </section>
    </div>
  </div>
</template>

<style scoped>
.settings { max-width: 1200px; }
.settings__header { margin-bottom: 24px; }
.settings__eyebrow { font-family: var(--font-body); font-size: 11px; font-weight: 600; letter-spacing: 0.16em; text-transform: uppercase; color: var(--color-fog); }
.settings__heading { font-family: var(--font-display); font-size: 32px; font-weight: 700; letter-spacing: -0.02em; margin: 4px 0 6px; color: var(--color-ink); }
.settings__sub { font-family: var(--font-body); font-size: 14px; color: var(--color-graphite); margin: 0; }

.settings__grid { display: grid; grid-template-columns: 260px 1fr; gap: 16px; align-items: start; }

.nav { padding: 6px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 14px; position: sticky; top: 24px; }
.nav ul { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 2px; }
.nav__item { padding: 12px 14px; border-radius: 10px; cursor: pointer; }
.nav__item:hover { background: var(--color-surface); }
.nav__item.is-active { background: var(--color-accent-soft); }
.nav__label { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); }
.nav__hint { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); margin-top: 2px; }
.nav__item.is-danger .nav__label { color: var(--color-danger); }

.pane { display: flex; flex-direction: column; gap: 12px; }
.card { padding: 24px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 14px; }
.card--danger { border-color: rgba(220,47,59,0.25); }
.card__head { display: flex; justify-content: space-between; align-items: end; gap: 16px; margin-bottom: 16px; }
.card__eyebrow { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); }
.card__title { font-family: var(--font-display); font-size: 22px; font-weight: 700; letter-spacing: -0.01em; margin: 4px 0 6px; color: var(--color-ink); }
.card__body { font-family: var(--font-body); font-size: 13px; color: var(--color-graphite); margin: 0; }
.card__actions { display: flex; gap: 8px; flex-shrink: 0; }

.grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.grid--intg { grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; margin-top: 0; }
.field { display: flex; flex-direction: column; gap: 6px; }
.field--wide { grid-column: 1 / -1; }
.field label { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); }
.field input { padding: 10px 12px; border: 1px solid var(--color-hairline); border-radius: 8px; font-family: var(--font-body); font-size: 13px; color: var(--color-ink); background: #fff; }
.field input:focus { outline: none; border-color: var(--color-ink); }

.rows { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; }
.frow { display: grid; grid-template-columns: 60px 1fr auto auto auto; gap: 12px; align-items: center; padding: 10px 12px; border-radius: 8px; }
.frow:hover { background: var(--color-surface); }
.frow--sessions { grid-template-columns: 1fr auto; }
.frow__id { font-family: var(--font-mono); font-size: 11px; color: var(--color-fog); }
.frow__date { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); }
.frow__amount { font-family: var(--font-body); font-size: 13px; color: var(--color-ink); font-weight: 600; }
.frow__status { font-family: var(--font-body); font-size: 11px; font-weight: 600; text-transform: capitalize; }
.frow__status--paid { color: #166534; }
.frow__status--due { color: #991B1B; }
.frow__avatar { width: 40px; height: 40px; border-radius: 999px; background: var(--color-graphite); color: #fff; display: inline-flex; align-items: center; justify-content: center; font-family: var(--font-body); font-size: 12px; font-weight: 700; }
.frow__name { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); display: flex; align-items: center; gap: 8px; }
.frow__meta { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); }
.frow__time { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); }

.badge { display: inline-flex; padding: 3px 10px; border-radius: 999px; font-family: var(--font-body); font-size: 11px; font-weight: 600; text-transform: capitalize; }
.badge--owner { background: var(--color-accent-soft); color: var(--color-accent-strong); }
.badge--admin { background: #DCFCE7; color: #166534; }
.badge--committee { background: var(--color-hairline); color: var(--color-graphite); }
.badge--ok { background: #DCFCE7; color: #166534; }
.badge--muted { background: var(--color-hairline); color: var(--color-graphite); }
.badge--soft { background: var(--color-accent-soft); color: var(--color-accent-strong); }

.btn { padding: 9px 14px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; border: none; display: inline-flex; align-items: center; gap: 6px; }
.btn--primary { background: var(--color-ink); color: #fff; }
.btn--outline { background: transparent; color: var(--color-ink); border: 1px solid var(--color-hairline); }
.btn--danger { background: var(--color-danger); color: #fff; }
.link { background: transparent; border: 0; color: var(--color-accent); font-family: var(--font-body); font-size: 12px; font-weight: 600; cursor: pointer; }
.link:hover { text-decoration: underline; }
.link--danger { color: var(--color-danger); }

.row-switch { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 12px 0; border-bottom: 1px solid var(--color-hairline); }
.row-switch:last-child { border-bottom: 0; }
.row-switch h3 { font-family: var(--font-body); font-size: 14px; font-weight: 600; margin: 0 0 2px; color: var(--color-ink); }
.row-switch p { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); margin: 0; }
.switch { width: 40px; height: 24px; padding: 3px; border-radius: 999px; background: var(--color-hairline); border: 0; display: flex; cursor: pointer; flex-shrink: 0; }
.switch.is-on { background: var(--color-ink); }
.switch__knob { width: 18px; height: 18px; border-radius: 999px; background: #fff; transition: transform 0.15s ease; }
.switch.is-on .switch__knob { transform: translateX(16px); }

/* Logo toggle — card-style row with a live crest of the club's saved logo. */
.logo-toggle { display: grid; grid-template-columns: 64px 1fr auto; align-items: center; gap: 16px; margin-top: 12px; padding: 14px 16px; background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 14px; cursor: pointer; transition: opacity 150ms ease; }
.logo-toggle:hover { border-color: var(--color-graphite); }
.logo-toggle.is-off .logo-toggle__crest { opacity: 0.35; filter: grayscale(1); }
.logo-toggle__crest { width: 64px; height: 64px; border-radius: 12px; background: #fff; border: 1px solid var(--color-hairline); display: flex; align-items: center; justify-content: center; overflow: hidden; padding: 8px; box-sizing: border-box; transition: opacity 150ms ease, filter 150ms ease; }
.logo-toggle__crest img { max-width: 100%; max-height: 100%; display: block; }
.logo-toggle__placeholder { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 2px; text-align: center; }
.logo-toggle__placeholder-eyebrow { font-family: var(--font-mono); font-size: 9px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); }
.logo-toggle__placeholder-link { font-family: var(--font-body); font-size: 10px; color: var(--color-accent); text-decoration: none; }
.logo-toggle__placeholder-link:hover { text-decoration: underline; }
.logo-toggle__body { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.logo-toggle__label { display: flex; align-items: center; gap: 8px; }
.logo-toggle__title { font-family: var(--font-display); font-size: 15px; font-weight: 600; letter-spacing: -0.005em; color: var(--color-ink); }
.logo-toggle__badge { font-family: var(--font-mono); font-size: 10px; font-weight: 500; letter-spacing: 0.14em; text-transform: uppercase; padding: 2px 8px; border-radius: 999px; }
.logo-toggle__badge.is-on { background: #DCFCE7; color: #166534; }
.logo-toggle__badge.is-off { background: var(--color-hairline); color: var(--color-graphite); }
.logo-toggle__hint { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); line-height: 1.5; }
.logo-toggle__hint a { color: var(--color-accent); text-decoration: none; }
.logo-toggle__hint a:hover { text-decoration: underline; }

.intg__crest { width: 40px; height: 40px; border-radius: 10px; background: var(--color-accent-soft); color: var(--color-accent-strong); display: inline-flex; align-items: center; justify-content: center; font-family: var(--font-display); font-size: 18px; font-weight: 700; margin-bottom: 12px; }
.intg__label { font-family: var(--font-display); font-size: 17px; font-weight: 600; letter-spacing: -0.005em; margin: 0 0 4px; color: var(--color-ink); }
.intg__desc { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); line-height: 1.5; margin: 0 0 12px; }
.intg__foot { display: flex; justify-content: space-between; align-items: center; }

.danger-row { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; padding: 16px 0; border-top: 1px solid var(--color-hairline); }
.danger-row:first-of-type { border-top: 0; padding-top: 4px; }
.danger-row--severe { border-top-color: rgba(220,47,59,0.25); }
.danger-row h3 { font-family: var(--font-body); font-size: 14px; font-weight: 600; margin: 0 0 2px; color: var(--color-ink); }
.danger-row p { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); margin: 0; max-width: 480px; line-height: 1.5; }

/* Invite modal */
.form { display: flex; flex-direction: column; gap: 14px; }
.form .field { display: flex; flex-direction: column; gap: 6px; }
.form .field input, .form .field select, .form .field textarea { padding: 10px 12px; border: 1px solid var(--color-hairline); border-radius: 8px; font-family: var(--font-body); font-size: 13px; color: var(--color-ink); background: #fff; resize: vertical; }
.form .field input:focus, .form .field select:focus, .form .field textarea:focus { outline: none; border-color: var(--color-ink); }
.form .field__label { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); }
.modal-btn { padding: 9px 16px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; border: 0; display: inline-flex; align-items: center; gap: 6px; }
.modal-btn--primary { background: var(--color-ink); color: #fff; }
.modal-btn--primary:hover:not(:disabled) { background: var(--color-graphite); }
.modal-btn--primary:disabled { opacity: 0.5; cursor: not-allowed; }
.modal-btn--outline { background: transparent; color: var(--color-ink); border: 1px solid var(--color-hairline); }

/* ── Membership types ────────────────────────────────────────── */
.applications-controls { display: flex; flex-direction: column; gap: 12px; padding: 16px; margin: 16px 0; background: var(--color-surface); border-radius: 12px; }
.applications-controls__row { display: flex; align-items: center; gap: 16px; }
.applications-controls__row > div:first-child { flex: 1; }
.applications-controls__title { font-family: var(--font-body); font-size: 14px; font-weight: 600; color: var(--color-ink); }
.applications-controls__hint { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); margin-top: 2px; line-height: 145%; }
.applications-controls__hint--right { flex: 1; max-width: 320px; margin-top: 0; }
.applications-controls__row--input { padding-top: 12px; border-top: 1px solid var(--color-hairline); }
.applications-controls__label { display: flex; flex-direction: column; gap: 6px; width: 320px; flex-shrink: 0; }
.applications-controls__label span { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); }
.applications-controls__label input { padding: 10px 12px; border: 1px solid var(--color-hairline); border-radius: 8px; font-family: var(--font-body); font-size: 13px; color: var(--color-ink); background: #fff; }
.applications-controls__label input:focus { outline: none; border-color: var(--color-ink); }
.member-controls { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; flex-wrap: wrap; margin: 16px 0 20px; }
.field__label { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); display: block; }
.member-controls .field__label { margin-bottom: 8px; }
.segmented { display: inline-flex; padding: 4px; background: var(--color-surface); border-radius: 999px; }
.segmented button { padding: 8px 16px; background: transparent; border: 0; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 500; color: var(--color-fog); cursor: pointer; }
.segmented button.is-on { background: #fff; color: var(--color-ink); font-weight: 600; box-shadow: var(--shadow-sm); }
.discount { display: inline-flex; align-items: center; gap: 12px; padding: 10px 16px; background: var(--color-accent-soft); border-radius: 12px; }
.discount__dot { width: 8px; height: 8px; border-radius: 999px; background: var(--color-accent); }
.discount__label { font-family: var(--font-body); font-size: 12px; color: var(--color-accent-strong); }
.discount__label b { font-weight: 600; }

.tiers { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 10px; }
.tier { display: flex; align-items: center; gap: 16px; padding: 16px 20px; background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 14px; }
.tier__icon { width: 40px; height: 40px; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
.tier__body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.tier__row { display: flex; align-items: center; gap: 10px; }
.tier__name { border: 0; background: transparent; padding: 0; font-family: var(--font-display); font-size: 16px; font-weight: 600; color: var(--color-ink); width: 100%; }
.tier__name:focus { outline: none; }
.tier__desc { border: 0; background: transparent; padding: 0; font-family: var(--font-body); font-size: 12px; color: var(--color-fog); width: 100%; }
.tier__desc:focus { outline: none; color: var(--color-ink); }
.tier__flag { font-family: var(--font-mono); font-size: 10px; padding: 2px 8px; background: var(--color-accent-soft); color: var(--color-accent-strong); border-radius: 6px; letter-spacing: 0.06em; text-transform: uppercase; font-weight: 700; }
.tier__saving { font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.08em; color: var(--color-fog); text-transform: uppercase; }
.tier__loading { padding: 32px; text-align: center; font-family: var(--font-body); font-size: 14px; color: var(--color-fog); border: 1px dashed var(--color-hairline); border-radius: 12px; }
.tier__make-default { background: transparent; border: 0; padding: 0; font-family: var(--font-body); font-size: 11px; color: var(--color-accent); font-weight: 600; cursor: pointer; text-decoration: underline; }
.tier__make-default:hover { color: var(--color-accent-strong); }
.tier__price { display: inline-flex; align-items: center; padding: 8px 12px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 10px; gap: 4px; flex-shrink: 0; }
.tier__price-sign { font-family: var(--font-mono); font-size: 13px; color: var(--color-fog); }
.tier__price-input { width: 60px; padding: 4px 0; background: transparent; border: 0; font-family: var(--font-display); font-size: 20px; font-weight: 700; color: var(--color-ink); letter-spacing: -0.01em; text-align: right; -moz-appearance: textfield; }
.tier__price-input::-webkit-outer-spin-button, .tier__price-input::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
.tier__price-input:focus { outline: none; }
.tier__price-unit { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); margin-left: 4px; }
.tier__remove { width: 32px; height: 32px; border-radius: 8px; background: transparent; border: 1px solid var(--color-hairline); color: var(--color-fog); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
.tier__remove:hover { background: var(--color-danger); border-color: var(--color-danger); color: #fff; }
.add-tier { padding: 12px; background: transparent; border: 1px dashed var(--color-hairline); border-radius: 12px; font-family: var(--font-body); font-size: 13px; font-weight: 500; color: var(--color-accent); cursor: pointer; }
.add-tier:hover { background: var(--color-accent-soft); }

.tier__saving--pending { color: var(--color-accent-strong); }
.tier__head-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.primary-btn { padding: 9px 16px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; border: 0; background: var(--color-ink); color: #fff; display: inline-flex; align-items: center; gap: 6px; }
.primary-btn:hover:not(:disabled) { background: var(--color-graphite); }
.primary-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.ghost-btn { padding: 9px 14px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; border: 1px solid var(--color-hairline); background: transparent; color: var(--color-ink); display: inline-flex; align-items: center; gap: 6px; }
.ghost-btn:hover:not(:disabled) { background: var(--color-surface); border-color: var(--color-ink); }
.ghost-btn:disabled { opacity: 0.4; cursor: not-allowed; }

/* ── Notifications matrix ────────────────────────────────────── */
.notif-matrix { width: 100%; border-collapse: collapse; margin-top: 16px; }
.notif-matrix th, .notif-matrix td { padding: 12px 16px; border-bottom: 1px solid var(--color-hairline); text-align: left; vertical-align: middle; }
.notif-matrix thead th { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); background: var(--color-surface); border-bottom: 1px solid var(--color-hairline); }
.notif-matrix__kind { width: 100%; }
.notif-matrix__col { width: 96px; text-align: center; }
.notif-matrix__toggle-cell { text-align: center; }
.notif-matrix__toggle-cell .switch { margin: 0 auto; }
.notif-matrix__label { font-family: var(--font-body); font-size: 14px; font-weight: 600; color: var(--color-ink); }
.notif-matrix__hint { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); margin-top: 2px; line-height: 145%; }
.notif-matrix tbody tr:last-child th, .notif-matrix tbody tr:last-child td { border-bottom: 0; }

.notif-digest { margin-top: 20px; padding-top: 20px; border-top: 1px solid var(--color-hairline); }
.notif-digest .field__label { margin-bottom: 8px; }

/* ── Opening hours ───────────────────────────────────────────── */
.hours-grid { display: flex; flex-direction: column; margin-top: 16px; }
.hour-row { display: grid; grid-template-columns: 40px 130px 100px 12px 100px 1fr; align-items: center; gap: 10px; padding: 12px 0; border-bottom: 1px solid var(--color-hairline); }
.hour-row:last-child { border-bottom: 0; }
.hour-row.is-closed { opacity: 0.6; }
.switch--sm { width: 34px; height: 20px; padding: 2px; }
.switch--sm .switch__knob { width: 16px; height: 16px; }
.switch--sm.is-on .switch__knob { transform: translateX(14px); }
.hour-row__day { font-family: var(--font-body); font-size: 14px; font-weight: 600; color: var(--color-ink); }
.hour-row__time { padding: 8px 10px; background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 8px; font-family: var(--font-mono); font-size: 13px; color: var(--color-ink); }
.hour-row__time:focus { outline: none; border-color: var(--color-accent); box-shadow: 0 0 0 3px var(--color-accent-soft); }
.hour-row__dash { text-align: center; color: var(--color-fog); }
.hour-row__closed { grid-column: 3 / -1; font-family: var(--font-body); font-size: 13px; color: var(--color-fog); font-style: italic; }

/* ── Brand ───────────────────────────────────────────────────── */
.brand-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 16px; }
.brand-card { padding: 20px; background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 14px; display: flex; flex-direction: column; gap: 12px; }
/* Constrain the ImagePicker drop-zone so 1:1 avatars don't blow out the card height. */
.brand-card :deep(.picker__frame) { max-width: 160px; }
.brand-grid + .brand-card { margin-top: 12px; }

.accent-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; }
.accent-sub { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); margin-top: 2px; }
.hex { display: inline-flex; align-items: center; gap: 8px; padding: 6px 10px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 8px; flex-shrink: 0; }
.hex__swatch { width: 14px; height: 14px; border-radius: 4px; border: 1px solid rgba(0, 0, 0, 0.06); }
.hex__code { font-family: var(--font-mono); font-size: 12px; color: var(--color-ink); font-weight: 600; }
.swatches { display: flex; gap: 10px; flex-wrap: wrap; }
.swatch-btn { width: 38px; height: 38px; border-radius: 10px; border: 0; padding: 0; cursor: pointer; position: relative; transition: transform 0.1s ease; }
.swatch-btn:hover { transform: scale(1.05); }
.swatch-btn.is-on { box-shadow: 0 0 0 2px var(--color-surface), 0 0 0 4px var(--ring, var(--color-ink)); }
.swatch-btn--custom { background: #fff; border: 1px dashed var(--color-hairline); display: inline-flex; align-items: center; justify-content: center; font-family: var(--font-mono); font-size: 12px; color: var(--color-fog); overflow: hidden; }
.swatch-btn--custom input { position: absolute; inset: 0; opacity: 0; cursor: pointer; }
.field { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
.field-head { display: flex; justify-content: space-between; align-items: baseline; }
.field__count { font-family: var(--font-mono); font-size: 10px; color: var(--color-mute); }
.field__hint { font-family: var(--font-body); font-size: 11px; color: var(--color-mute); }
.tagline { padding: 12px 14px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 10px; font-family: var(--font-display); font-size: 16px; color: var(--color-ink); font-weight: 500; }
.tagline:focus { outline: none; border-color: var(--color-accent); box-shadow: 0 0 0 3px var(--color-accent-soft); }

/* Billing — plan card status pill + feature list */
.card--warn { border-color: var(--color-warn, #d97706); background: var(--color-warn-soft, #fff7ed); }
.card__body--muted { color: var(--color-mute); font-size: 13px; margin-top: 4px; }
.billing-pill {
  display: inline-block;
  padding: 2px 10px;
  margin-left: 8px;
  border-radius: 999px;
  font-family: var(--font-body);
  font-size: 11px;
  font-weight: 600;
  vertical-align: middle;
  letter-spacing: 0.02em;
}
.billing-pill--ok    { background: #ecfdf5; color: #047857; }
.billing-pill--trial { background: #eff6ff; color: #1d4ed8; }
.billing-pill--warn  { background: #fff7ed; color: #b45309; }
.billing-pill--bad   { background: #fef2f2; color: #b91c1c; }
.billing-pill--muted { background: #f3f4f6; color: #4b5563; }
.billing-feature-list {
  margin: 8px 0 0;
  padding-left: 18px;
  display: grid;
  gap: 6px;
  font-family: var(--font-body);
  font-size: 14px;
  color: var(--color-ink);
}

/* Plan comparison — side-by-side Starter vs Pro */
.plan-compare__title { margin-bottom: 14px; }
.plan-compare {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 14px;
}
.plan-compare__col {
  padding: 18px 18px 16px;
  border: 1px solid var(--color-hairline);
  border-radius: 14px;
  background: #fff;
  display: flex;
  flex-direction: column;
}
.plan-compare__col--pro {
  border-color: var(--color-accent, #4f46e5);
  box-shadow: 0 0 0 1px var(--color-accent, #4f46e5) inset;
}
.plan-compare__col--current {
  background: var(--color-accent-soft, #eef2ff);
}
.plan-compare__badge-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.plan-compare__eyebrow {
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.08em;
  color: var(--color-mute);
}
.plan-compare__tag {
  padding: 2px 10px;
  border-radius: 999px;
  background: #ecfdf5;
  color: #047857;
  font-family: var(--font-body);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.plan-compare__tag--reco {
  background: #eff6ff;
  color: #1d4ed8;
}
.plan-compare__price {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin: 2px 0 10px;
}
.plan-compare__amount {
  font-family: var(--font-display);
  font-size: 28px;
  font-weight: 600;
  color: var(--color-ink);
  line-height: 1;
}
.plan-compare__period {
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-mute);
}
.plan-compare__blurb {
  margin: 0 0 12px;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
}
.plan-compare__list {
  list-style: none;
  padding: 0;
  margin: 0 0 14px;
  display: grid;
  gap: 8px;
  font-family: var(--font-body);
  font-size: 14px;
  color: var(--color-ink);
  flex: 1;
}
.plan-compare__list li {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.plan-compare__list-muted { color: var(--color-mute); }
.plan-compare__check {
  display: inline-flex;
  width: 16px;
  min-width: 16px;
  justify-content: center;
  font-weight: 700;
  color: var(--color-accent, #4f46e5);
  line-height: 1.4;
}
.plan-compare__check--mute { color: var(--color-mute); font-weight: 500; }
.plan-compare__cta-row {
  display: flex;
  margin-top: auto;
}
.plan-compare__cta-row .btn { width: 100%; justify-content: center; }

/* Busy state — keep the button height stable when label swaps to a spinner */
.btn--busy {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 36px;
  min-width: 96px;
}
.btn--busy[disabled] { cursor: progress; opacity: 0.9; }

/* Loading state for the initial plan fetch — spinner + label inline */
.billing-loading {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--color-mute);
}

@media (max-width: 900px) {
  .settings__grid { grid-template-columns: 1fr; }
  .nav { position: static; }
  .grid { grid-template-columns: 1fr; }
  .member-controls { flex-direction: column; align-items: stretch; }
  .brand-grid { grid-template-columns: 1fr; }
  .hour-row { grid-template-columns: 32px 90px 1fr auto 1fr; row-gap: 6px; }
}
</style>
