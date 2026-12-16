<script setup lang="ts">
/**
 * Venue booking wizard — Paper artboards:
 *   CQV-0 "Booking · Step 1 · Availability + time picker"
 *   CVC-0 "Booking · Step 2 · Details form"
 *   CZU-0 "Booking · Confirmation"
 *
 * Public-site booking flow dropped onto `/venue-hire/book`. Reads
 * `?package=slug` from the URL and pre-selects a package; without a
 * match it falls back to the first configured package. Prices + add-on
 * maths all run client-side.
 *
 * Backend sink for v1: `enquiries.create()` with topic `facilities`
 * and a structured JSON block in `message` (admins can read it in the
 * Enquiries inbox). Brief 62 proposes the proper `venue_bookings`
 * resource with deposit payments.
 */
import { computed, inject, isRef, onMounted, reactive, ref, watch, type Ref } from 'vue'
import { enquiries, venuePackages, venueBookings, ApiError } from '@torny/api-client'
import type {
  PublicVenuePackage,
  PublicVenuePackagesResponse,
} from '@torny/api-client'
import {
  BLOCK_CONTEXT_KEY,
  type BlockContext,
  type VenueBookingProps,
  type VenueBookingPackage,
  type VenueBookingSlot,
  type VenueBookingAddon,
} from '../types'

const props = withDefaults(defineProps<VenueBookingProps>(), {
  eyebrow: '',
  heading: 'Book the venue',
  description: '',
  packages: () => [],
  occasions: () => [
    { label: 'Birthday', defaultSelected: true },
    { label: 'Wedding' },
    { label: 'Wake' },
    { label: 'Corporate day' },
    { label: 'Team building' },
    { label: 'Community' },
    { label: 'Other' },
  ],
  setupStyles: () => [
    'Long tables + bar',
    'Rounds of 8',
    'Cocktail / standing',
    'Theatre',
    'U-shape boardroom',
    'Keep it open',
  ],
  depositPercent: 25,
  leadTimeDays: 14,
  hostName: '',
  hostRole: 'Your host',
  hostInitials: '',
  hostPhone: '',
  submitLabel: 'Confirm booking',
  confirmationSubtitle:
    "Deposit charged. We've emailed confirmation and a calendar invite. {host} will call to confirm the finer details.",
})

const ctxRef = inject<Ref<BlockContext> | BlockContext | null>(BLOCK_CONTEXT_KEY, null)
const ctx = computed<BlockContext | null>(() => {
  if (!ctxRef) return null
  return isRef(ctxRef) ? ctxRef.value : ctxRef
})
/** Brief 110 — the Venue stack's public endpoints key on subdomain
 *  after brief 157 fixed the slug-vs-subdomain lookup. Prefer
 *  `clubSubdomain` and fall back to `clubSlug` for pre-brief-110
 *  hosts that haven't migrated the context shape yet. */
const clubSlug = computed<string | null>(() => ctx.value?.clubSubdomain ?? ctx.value?.clubSlug ?? null)
const brand = computed(() => ctx.value?.brandPrimary ?? 'var(--accent)')

// ── URL state ─────────────────────────────────────────────────
// Accept `?package=`, `?space=`, and `?pkg=` — all three are intuitive
// deep-links from upstream blocks. VenueSpacesBlock CTAs use `space`
// because that's the block's own terminology, so historically the
// pre-selection broke when admins authored `/venue-hire/book?space=…`
// — the booking block silently fell back to the first package.
const urlPackageSlug = ref<string | null>(null)
onMounted(() => {
  if (typeof window === 'undefined') return
  const params = new URLSearchParams(window.location.search)
  urlPackageSlug.value =
    params.get('package') ?? params.get('space') ?? params.get('pkg')
})

// ── Fetched packages (brief 73 opt-in via `fetchPackages: true`) ──
/** Map the public venue-packages resource shape to the block's internal
 *  VenueBookingPackage shape. Prices + bond go from cents to dollars so
 *  the existing addons/slot maths (which assumes dollars) keeps working. */
function mapFetchedPackage(p: PublicVenuePackage): VenueBookingPackage {
  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    sub: p.sub ?? undefined,
    slots: p.slots.map((s) => ({
      id: s.id,
      label: s.label,
      sub: s.sub ?? undefined,
      // Brief 109 — owner-managed marketing pill + scheduling fields
      // for lead-time gating.
      badge: s.badge ?? null,
      price: Math.round(s.price_cents / 100),
      durationHours: typeof s.duration_hours === 'string'
        ? parseFloat(s.duration_hours)
        : s.duration_hours ?? null,
      defaultStartTime: s.default_start_time ?? null,
      maxBookings: s.max_bookings ?? 1,
    })),
    addons: p.addons.map((a) => ({
      id: a.id,
      name: a.name,
      description: a.description ?? undefined,
      price: Math.round(a.price_cents / 100),
      priceSuffix: a.price_suffix ?? undefined,
      countable: a.countable,
      defaultQuantity: a.default_quantity ?? undefined,
      defaultSelected: a.default_selected,
      // Brief 109 — slot-scope filter. null = applies to every slot.
      appliesToSlotIds: a.applies_to_slot_ids ?? null,
    })),
    bondAmount: p.bond_cents > 0 ? Math.round(p.bond_cents / 100) : undefined,
    bondLabel: p.bond_label ?? undefined,
  }
}

const fetched = ref<{
  packages: VenueBookingPackage[]
  depositPercent: number
  isActive: boolean
} | null>(null)
const fetchError = ref<string | null>(null)
const fetchPending = ref(false)

async function loadFetchedPackages(): Promise<void> {
  if (!props.fetchPackages) return
  const slug = clubSlug.value
  if (!slug) return
  fetchPending.value = true
  try {
    const res: PublicVenuePackagesResponse = await venuePackages.listPublic(slug)
    fetched.value = {
      packages: res.packages.map(mapFetchedPackage),
      depositPercent: res.settings.deposit_percent,
      isActive: res.settings.is_active,
    }
  } catch (err) {
    fetchError.value = err instanceof ApiError ? err.message : 'Could not load packages.'
  } finally {
    fetchPending.value = false
  }
}

onMounted(() => { void loadFetchedPackages() })

/** The effective package list — fetched wins when present and non-empty,
 *  otherwise the prop list (which the fallback book.vue hard-codes). */
const effectivePackages = computed<VenueBookingPackage[]>(() =>
  fetched.value && fetched.value.packages.length > 0
    ? fetched.value.packages
    : props.packages,
)

/** Deposit % — fetched wins so changing it in CRM Settings propagates
 *  without re-publishing the block. */
const effectiveDepositPercent = computed<number>(() =>
  fetched.value?.depositPercent ?? props.depositPercent ?? 25,
)

/** Render the "temporarily unavailable" state when EITHER the admin
 *  has explicitly paused this block (`props.bookingsPaused`) OR the
 *  server's global venue setting is off (`settings.is_active`). The
 *  per-block switch lets admins pause one booking surface (e.g. a
 *  function-hire page during renovation) without touching the global
 *  flag in Venue packages → Settings. */
const venueDisabled = computed<boolean>(() =>
  props.bookingsPaused === true || fetched.value?.isActive === false,
)
const pausedTitle = computed<string>(() => (props.pausedTitle?.trim() || 'Taking bookings'))
/** Prefer the admin-configured hostPhone for this block; fall back to
 *  the club's canonical contact phone from /site.contact. Lets the
 *  paused message show a real number even when a block doesn't have
 *  a host configured. */
const pausedPhone = computed<string>(() => {
  const host = (props.hostPhone ?? '').trim()
  if (host) return host
  return (ctx.value?.contact?.phone ?? '').trim()
})
const pausedEmail = computed<string>(() => (ctx.value?.contact?.email ?? '').trim())
/** Phone/email bodies rendered in the paused card. `pausedPhoneHref`
 *  strips non-digit/plus characters so "+64 4 555 1234" becomes a
 *  dialable `tel:+6445551234`. */
const pausedPhoneHref = computed<string>(() => {
  const s = pausedPhone.value.replace(/[^\d+]/g, '')
  return s ? `tel:${s}` : ''
})
const pausedEmailHref = computed<string>(() => (pausedEmail.value ? `mailto:${pausedEmail.value}` : ''))

/** Default paused copy when the admin hasn't authored their own. Uses
 *  phone + email from /site.contact so clubs get a sensible default
 *  without per-block configuration. */
const pausedBody = computed<string>(() => {
  const phone = pausedPhone.value
  const email = pausedEmail.value
  if (props.pausedMessage?.trim()) {
    // Admin override — substitute both tokens and clean up dangling
    // punctuation when either side is missing.
    return props.pausedMessage
      .trim()
      .replace('{phone}', phone)
      .replace('{email}', email)
      .replace(/\s+\./g, '.')
      .trim()
  }
  // Default: friendly, action-oriented. The block renders in the
  // "contact to book" state — bookings are available via phone/email,
  // just not via self-serve online. Degrades gracefully when the club
  // has set one, none, or both contact fields.
  if (phone && email) return `We're taking bookings — to organise or discuss, call the club on ${phone} or email ${email}.`
  if (phone) return `We're taking bookings — to organise or discuss, call the club on ${phone}.`
  if (email) return `We're taking bookings — to organise or discuss, email the club at ${email}.`
  return "We're taking bookings — get in touch to organise your event."
})

// ── Package / step state ──────────────────────────────────────
const currentStep = ref<1 | 2 | 3>(1)
const selectedPackage = computed<VenueBookingPackage | null>(() => {
  const list = effectivePackages.value
  if (list.length === 0) return null
  if (urlPackageSlug.value) {
    const hit = list.find((p) => p.slug === urlPackageSlug.value)
    if (hit) return hit
  }
  return list[0] ?? null
})

// ── Calendar ──────────────────────────────────────────────────
const today = new Date()
today.setHours(0, 0, 0, 0)
const leadTimeMs = computed(() => (props.leadTimeDays ?? 14) * 86400_000)
const earliestBookable = computed(() => new Date(today.getTime() + leadTimeMs.value))

const visibleYear = ref<number>(earliestBookable.value.getFullYear())
const visibleMonth = ref<number>(earliestBookable.value.getMonth())

function prevMonth() {
  const d = new Date(visibleYear.value, visibleMonth.value - 1, 1)
  visibleYear.value = d.getFullYear()
  visibleMonth.value = d.getMonth()
}
function nextMonth() {
  const d = new Date(visibleYear.value, visibleMonth.value + 1, 1)
  visibleYear.value = d.getFullYear()
  visibleMonth.value = d.getMonth()
}

const monthLabel = computed(() =>
  new Date(visibleYear.value, visibleMonth.value, 1).toLocaleString(undefined, {
    month: 'long',
    year: 'numeric',
  }),
)

// ── Availability lookup (brief 84 + brief 109) ────────────────
// Map of YYYY-MM-DD → set of slot_ids that are already taken for the
// currently-fetched month + package. Populated by fetchAvailability();
// consumed by calendarCells (grey out) + the slot picker at step 2.
const takenByDate = ref<Map<string, Set<number>>>(new Map())
/** Brief 109 §2.2 — ISO-8601 UTC. Slots whose computed start is earlier
 *  than this are server-rejected. null while the first fetch is in
 *  flight or when the backend hasn't shipped the field yet. */
const leadBlockedUntil = ref<Date | null>(null)
/** Brief 109 §2.2 — paired integer, surfaced in copy
 *  ("Bookings need at least 48 hours notice"). */
const minLeadHours = ref<number | null>(null)
let availabilityController: AbortController | null = null

function ymd(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

async function fetchAvailability() {
  if (!clubSlug.value) return
  const pkgId = selectedPackage.value?.id ?? null
  if (pkgId == null) {
    // Props-mode demo packages have no server id — nothing to look up.
    takenByDate.value = new Map()
    return
  }
  if (availabilityController) availabilityController.abort()
  const controller = new AbortController()
  availabilityController = controller

  // Window = visible month ± a few days of overlap so prev/next hops
  // don't flash empty while a fresh fetch is in flight.
  const from = new Date(visibleYear.value, visibleMonth.value, 1)
  from.setDate(from.getDate() - 7)
  const to = new Date(visibleYear.value, visibleMonth.value + 1, 0)
  to.setDate(to.getDate() + 7)

  try {
    const res = await venueBookings.publicAvailability(
      clubSlug.value,
      ymd(from),
      ymd(to),
      { packageId: pkgId, signal: controller.signal },
    )
    if (controller.signal.aborted) return
    const next = new Map<string, Set<number>>()
    for (const t of res.taken) {
      const set = next.get(t.date) ?? new Set<number>()
      set.add(t.slot_id)
      next.set(t.date, set)
    }
    takenByDate.value = next
    // Brief 109 §2.2 — mirror the server's lead-time window so slots
    // start-before-the-cutoff can't be clicked. ISO string → Date; null
    // if the backend hasn't shipped the field yet (older deploys).
    if (res.lead_blocked_until) {
      const parsed = new Date(res.lead_blocked_until)
      leadBlockedUntil.value = Number.isNaN(parsed.getTime()) ? null : parsed
    } else {
      leadBlockedUntil.value = null
    }
    minLeadHours.value = res.min_lead_hours ?? null
  } catch {
    // Network blip — leave the previous map in place. Worst case the
    // renter clicks an already-taken date and the backend bounces on submit.
    if (controller.signal.aborted) return
  }
}

watch(
  [visibleYear, visibleMonth, () => selectedPackage.value?.id, clubSlug],
  () => { void fetchAvailability() },
  { immediate: true },
)

/** True when every non-disabled slot on the selected package is already
 *  taken on `date` — the calendar greys the cell out. */
function isDateFullyBooked(date: Date): boolean {
  const pkg = selectedPackage.value
  if (!pkg) return false
  const openSlots = pkg.slots.filter((s) => !s.disabled && s.id != null)
  if (openSlots.length === 0) return false
  const taken = takenByDate.value.get(ymd(date))
  if (!taken) return false
  return openSlots.every((s) => taken.has(s.id as number))
}

interface CalendarCell { date: Date; day: number; inMonth: boolean; bookable: boolean; fullyBooked: boolean }
const calendarCells = computed<CalendarCell[]>(() => {
  const first = new Date(visibleYear.value, visibleMonth.value, 1)
  const last = new Date(visibleYear.value, visibleMonth.value + 1, 0)
  // Monday-start grid.
  const dow = (first.getDay() + 6) % 7
  const cells: CalendarCell[] = []
  for (let i = 0; i < dow; i++) {
    const d = new Date(first.getTime() - (dow - i) * 86400_000)
    cells.push({ date: d, day: d.getDate(), inMonth: false, bookable: false, fullyBooked: false })
  }
  for (let d = 1; d <= last.getDate(); d++) {
    const date = new Date(visibleYear.value, visibleMonth.value, d)
    const afterLeadTime = date.getTime() >= earliestBookable.value.getTime()
    const fullyBooked = afterLeadTime && isDateFullyBooked(date)
    cells.push({
      date,
      day: d,
      inMonth: true,
      bookable: afterLeadTime && !fullyBooked,
      fullyBooked,
    })
  }
  // Pad trailing to complete the last week.
  while (cells.length % 7 !== 0) {
    const last = cells[cells.length - 1]!
    const d = new Date(last.date.getTime() + 86400_000)
    cells.push({ date: d, day: d.getDate(), inMonth: false, bookable: false, fullyBooked: false })
  }
  return cells
})

/** True when the given slot is taken for the currently-selected date.
 *  Drives the "already booked" disabled state on the slot picker at
 *  step 2. */
function isSlotTakenForSelectedDate(slotId: number | null | undefined): boolean {
  if (slotId == null) return false
  const date = selectedDate.value
  if (!date) return false
  const taken = takenByDate.value.get(ymd(date))
  return taken?.has(slotId) ?? false
}

/** Brief 109 §3.4 — compute a slot's start instant from the picked
 *  date + `defaultStartTime` (HH:MM:SS in the club's local tz) and
 *  compare against the server's lead-time cutoff. The Date arithmetic
 *  runs in the browser's tz; for clubs in Pacific/Auckland served from
 *  NZ-timezoned browsers the result is identical. Clubs with heavy
 *  cross-tz traffic may need a luxon pass but that's a follow-up. */
function slotStartInstant(date: Date, slot: VenueBookingSlot): Date | null {
  if (!slot.defaultStartTime) return null
  const [hRaw, mRaw] = slot.defaultStartTime.split(':')
  const h = Number(hRaw)
  const m = Number(mRaw ?? '0')
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null
  const instant = new Date(date)
  instant.setHours(h, m, 0, 0)
  return instant
}

/** Brief 109 §3.3 — grey any slot whose computed start is earlier than
 *  the server's `lead_blocked_until` cutoff. Falls open (false) when
 *  the backend hasn't shipped the field — don't over-block. */
function isSlotLeadTimeBlocked(slot: VenueBookingSlot): boolean {
  const cutoff = leadBlockedUntil.value
  if (!cutoff) return false
  const date = selectedDate.value
  if (!date) return false
  const start = slotStartInstant(date, slot)
  if (!start) return false
  return start.getTime() < cutoff.getTime()
}

/** Brief 109 §3.2 — per-cell free-count data for the calendar legend.
 *  Returns `{ free, total, allFree, allTaken }`. Disabled slots are
 *  excluded from the total so a 4-slot package with 1 disabled reads
 *  as "/ 3" in the legend, not "/ 4". */
function dayAvailability(date: Date): { free: number; total: number; allFree: boolean; allTaken: boolean } {
  const pkg = selectedPackage.value
  if (!pkg) return { free: 0, total: 0, allFree: false, allTaken: false }
  const openSlots = pkg.slots.filter((s) => !s.disabled && s.id != null)
  const total = openSlots.length
  if (total === 0) return { free: 0, total: 0, allFree: false, allTaken: false }
  const taken = takenByDate.value.get(ymd(date)) ?? new Set<number>()
  const free = openSlots.reduce((n, s) => (taken.has(s.id as number) ? n : n + 1), 0)
  return { free, total, allFree: free === total, allTaken: free === 0 }
}

const selectedDate = ref<Date | null>(null)
function pickDate(cell: CalendarCell) {
  if (!cell.bookable) return
  selectedDate.value = new Date(cell.date)
  // Pre-select default slot the first time a date is picked.
  if (!selectedSlot.value) {
    const def = selectedPackage.value?.slots.find((s) => s.defaultSelected && !s.disabled)
    selectedSlot.value = def ?? selectedPackage.value?.slots.find((s) => !s.disabled) ?? null
  }
}
function isSelectedDate(cell: CalendarCell): boolean {
  const s = selectedDate.value
  return !!s && cell.date.getTime() === s.getTime()
}

const selectedDateLabel = computed(() => {
  if (!selectedDate.value) return ''
  return selectedDate.value.toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  })
})

// ── Slot state ────────────────────────────────────────────────
const selectedSlot = ref<VenueBookingSlot | null>(null)
function pickSlot(s: VenueBookingSlot) {
  if (s.disabled) return
  if (isSlotTakenForSelectedDate(s.id)) return
  if (isSlotLeadTimeBlocked(s)) return
  selectedSlot.value = s
}
function isSelectedSlot(s: VenueBookingSlot): boolean {
  return selectedSlot.value?.label === s.label
}

/** Brief 109 §3.3 — the add-on grid shows every addon with
 *  `appliesToSlotIds === null` plus addons whose scope includes the
 *  currently-picked slot. Before a slot is picked, show everything so
 *  the renter can preview the package. */
const visibleAddons = computed<VenueBookingAddon[]>(() => {
  const all = selectedPackage.value?.addons ?? []
  const slotId = selectedSlot.value?.id
  if (slotId == null) return all
  return all.filter((a) => {
    if (a.appliesToSlotIds == null) return true
    return a.appliesToSlotIds.includes(slotId)
  })
})

// ── Step 2 state ──────────────────────────────────────────────
const form = reactive({
  occasion: props.occasions.find((o) => o.defaultSelected)?.label ?? props.occasions[0]?.label ?? '',
  guests: 40,
  setupStyle: props.setupStyles[0] ?? '',
  fullName: '',
  email: '',
  phone: '',
  bookingFor: '',
  notes: '',
})
function bumpGuests(delta: number) {
  form.guests = Math.max(1, form.guests + delta)
}

// Add-on state is a map keyed by addon identity for the selected
// package. Keyed on addon id when available (fetch mode) + the package
// slug as a namespace, otherwise name as a fallback for props-mode
// demos. Brief 109 filters the visible list by applies_to_slot_ids,
// so index-based keys would collide when the filter kicks in; identity
// keys stay stable.
interface AddonState { checked: boolean; quantity: number }
const addonState = ref<Record<string, AddonState>>({})
function addonKey(a: VenueBookingAddon): string {
  const pkg = selectedPackage.value?.slug ?? 'pkg'
  return `${pkg}:${a.id ?? a.name}`
}
function addonFor(a: VenueBookingAddon): AddonState {
  const key = addonKey(a)
  if (!addonState.value[key]) {
    addonState.value[key] = {
      checked: Boolean(a.defaultSelected),
      quantity: a.defaultQuantity ?? 1,
    }
  }
  return addonState.value[key]!
}
function toggleAddon(a: VenueBookingAddon) {
  const s = addonFor(a)
  s.checked = !s.checked
}
function bumpAddon(a: VenueBookingAddon, delta: number) {
  const s = addonFor(a)
  if (!s.checked) s.checked = true
  s.quantity = Math.max(1, s.quantity + delta)
}

// ── Running totals ────────────────────────────────────────────
interface LineItem { label: string; amount: number }
const lineItems = computed<LineItem[]>(() => {
  const items: LineItem[] = []
  const pkg = selectedPackage.value
  const slot = selectedSlot.value
  if (pkg && slot) items.push({ label: `${pkg.name} · ${slot.label}`, amount: slot.price })
  // Brief 109 — iterate the visible addon set so filtered-out addons
  // don't sneak into the line items if the user had them pre-checked
  // before the slot narrowed the list.
  for (const a of visibleAddons.value) {
    const s = addonFor(a)
    if (!s.checked) continue
    const qty = a.countable ? s.quantity : 1
    items.push({
      label: a.countable ? `${a.name} × ${qty}` : a.name,
      amount: a.price * qty,
    })
  }
  if (pkg?.bondAmount) {
    items.push({ label: pkg.bondLabel ?? 'Refundable bond', amount: pkg.bondAmount })
  }
  return items
})
const total = computed(() => lineItems.value.reduce((n, l) => n + l.amount, 0))
const deposit = computed(() => Math.round((total.value * effectiveDepositPercent.value) / 100))
const balance = computed(() => total.value - deposit.value)

const balanceDueDate = computed(() => {
  if (!selectedDate.value) return ''
  const d = new Date(selectedDate.value.getTime() - 14 * 86400_000)
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
})

// ── Validation ────────────────────────────────────────────────
const canContinueFromStep1 = computed(() => !!selectedDate.value && !!selectedSlot.value)
const canSubmit = computed(() =>
  canContinueFromStep1.value &&
  !!form.occasion &&
  form.guests > 0 &&
  !!form.fullName.trim() &&
  /.+@.+\..+/.test(form.email.trim()),
)

// ── Submit ────────────────────────────────────────────────────
const submitting = ref(false)
const submitError = ref<string | null>(null)
const bookingRef = ref<string | null>(null)
/** Set when the club isn't Stripe-connected and the renter should contact
 *  them directly. Populated from the `club_not_payment_ready` 409 body. */
const clubContactFallback = ref<{ name: string; email: string | null; phone: string | null } | null>(null)

function makeBookingRef(): string {
  const now = new Date()
  const yr = now.getFullYear()
  const n = Math.floor(1000 + Math.random() * 9000)
  const prefix = (ctx.value?.clubSlug ?? 'club').slice(0, 3).toUpperCase()
  return `${prefix}-${yr}-${n}`
}

/** Compact JSON payload the CRM admin can read in the enquiry message. */
function buildMessage(): string {
  const pkg = selectedPackage.value
  const slot = selectedSlot.value
  const summary = [
    `${form.occasion} · ${form.guests} guests`,
    `${pkg?.name ?? '—'} · ${slot?.label ?? '—'}`,
    selectedDateLabel.value,
    `Setup: ${form.setupStyle}`,
  ].join('\n')
  const addons = visibleAddons.value
    .map((a) => ({ addon: a, state: addonFor(a) }))
    .filter((x) => x.state.checked)
    .map(({ addon, state }) =>
      addon.countable ? `• ${addon.name} × ${state.quantity}` : `• ${addon.name}`,
    )
    .join('\n')
  const notes = form.notes.trim() ? `\nNotes: ${form.notes.trim()}` : ''
  const booking = form.bookingFor.trim() ? `\nBooking on behalf of: ${form.bookingFor.trim()}` : ''
  const totals = `\nTotal: $${total.value} · Deposit: $${deposit.value} · Balance: $${balance.value}`
  const addonBlock = addons ? `\nAdd-ons:\n${addons}` : ''
  return `${summary}${addonBlock}${notes}${booking}${totals}`
}

/** Build the structured venue_bookings payload. Only usable when the
 *  selected package + slot have server ids (fetch mode). */
function buildVenueBookingsPayload() {
  const slug = clubSlug.value!
  const pkg = selectedPackage.value!
  const slot = selectedSlot.value!
  const date = selectedDate.value!
  const iso = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  const checkedAddons = visibleAddons.value
    .map((addon) => ({ addon, state: addonFor(addon) }))
    .filter((x) => x.state.checked && x.addon.id != null)
    .map(({ addon, state }) => ({
      addon_id: addon.id as number,
      quantity: addon.countable ? state.quantity : 1,
    }))
  const messageParts: string[] = []
  if (form.occasion) messageParts.push(`Occasion: ${form.occasion}`)
  if (form.setupStyle) messageParts.push(`Setup: ${form.setupStyle}`)
  if (form.notes.trim()) messageParts.push(form.notes.trim())
  if (form.bookingFor.trim()) messageParts.push(`Booking on behalf of: ${form.bookingFor.trim()}`)
  return {
    slug,
    input: {
      full_name: form.fullName.trim(),
      email: form.email.trim(),
      phone: form.phone.trim() || undefined,
      attendee_count: form.guests > 0 ? form.guests : undefined,
      message: messageParts.length > 0 ? messageParts.join('\n\n') : undefined,
      booking_date: iso,
      package_id: pkg.id as number,
      slot_id: slot.id as number,
      addons: checkedAddons,
    },
  }
}

/** Fall back for props-mode (demo / preview) packages that don't carry
 *  server ids, or when the Stripe checkout endpoint reports the club
 *  isn't connected. Submits the booking as an enquiry and lands the
 *  renter on an honest "request received" confirmation. */
async function submitWithoutPayment() {
  const pkg = selectedPackage.value
  const slot = selectedSlot.value
  if (pkg?.id != null && slot?.id != null) {
    const { slug, input } = buildVenueBookingsPayload()
    const created = await venueBookings.submit(slug, input)
    bookingRef.value = created.booking_ref
  } else {
    await enquiries.create(clubSlug.value!, {
      full_name: form.fullName.trim(),
      email: form.email.trim(),
      phone: form.phone.trim() || null,
      topic: 'facilities',
      message: buildMessage(),
      consent_reply: true,
    })
    bookingRef.value = makeBookingRef()
  }
  currentStep.value = 3
  if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' })
}

async function submit() {
  if (!canSubmit.value || submitting.value) return
  submitError.value = null
  clubContactFallback.value = null
  if (!clubSlug.value) {
    submitError.value = "This preview isn't connected to a live club. Publish the site first."
    return
  }
  submitting.value = true
  try {
    const pkg = selectedPackage.value
    const slot = selectedSlot.value
    // Primary path (brief 77): paid checkout against the club's connected
    // Stripe account. Requires server ids — props-mode demo packages
    // skip straight to the enquiry fallback.
    if (pkg?.id != null && slot?.id != null) {
      const { slug, input } = buildVenueBookingsPayload()
      try {
        const result = await venueBookings.checkout(slug, input)
        if (typeof window !== 'undefined' && result.checkout_url) {
          window.location.href = result.checkout_url
          return
        }
      } catch (err) {
        // Club hasn't onboarded to Stripe — surface the contact block AND
        // still land the booking as an enquiry so the admin sees it.
        if (err instanceof ApiError && err.code === 'club_not_payment_ready') {
          const contact = (err.body?.data as { club_contact?: typeof clubContactFallback.value } | undefined)?.club_contact
          if (contact) clubContactFallback.value = contact
          await submitWithoutPayment()
          return
        }
        throw err
      }
    }
    await submitWithoutPayment()
  } catch (err) {
    submitError.value = messageForSubmitError(err)
    // Brief 109 — most failures mean the public calendar is stale;
    // refresh so the next attempt sees the live state. Harmless to
    // run on generic errors too.
    void fetchAvailability()
  } finally {
    submitting.value = false
  }
}

/** Brief 109 §7 — map the submit error codes to specific copy. The
 *  409 `slot_unavailable` carries two different data shapes — capacity
 *  flavour (`capacity` present) vs overlap flavour (`conflict_label`
 *  present) — so the message swaps on which field the server returned. */
function messageForSubmitError(err: unknown): string {
  if (!(err instanceof ApiError)) return "We couldn't send that. Try again."
  const code = err.code
  const data = (err.body?.data ?? undefined) as
    | { min_lead_hours?: number; conflict_label?: string; capacity?: number }
    | undefined
  switch (code) {
    case 'lead_time_violated': {
      const hours = data?.min_lead_hours ?? minLeadHours.value ?? 0
      return hours > 0
        ? `Bookings need at least ${hours} hours notice — try a later date or slot.`
        : 'That slot is too soon to book — try a later date or slot.'
    }
    case 'slot_unavailable': {
      if (data?.conflict_label) {
        return `That slot overlaps ${data.conflict_label}, which is already booked on this date. Pick another slot or date.`
      }
      return 'That slot is fully booked — please choose a different time or date.'
    }
    case 'addon_not_in_scope':
      return "One of your add-ons isn't available for that slot. We've refreshed the list — give it another go."
    default:
      return err.message || "We couldn't send that. Try again."
  }
}

function goStep(step: 1 | 2 | 3) {
  if (step === 2 && !canContinueFromStep1.value) return
  if (step === 3) return // only via submit
  currentStep.value = step
}

function initialsForHost(): string {
  if (props.hostInitials) return props.hostInitials.toUpperCase()
  const parts = (props.hostName ?? '').trim().split(/\s+/)
  const a = parts[0]?.[0] ?? ''
  const b = parts.length > 1 ? parts[parts.length - 1]![0] : ''
  return `${a}${b}`.toUpperCase() || 'NB'
}

const DOW = ['M', 'T', 'W', 'T', 'F', 'S', 'S']
</script>

<template>
  <section class="vb" :data-block-tone="tone">
    <!-- Venue hire paused — either the per-block `bookingsPaused` prop
         is on OR the server's global `settings.is_active` is false.
         Shown instead of the wizard. -->
    <div v-if="venueDisabled" class="vb__disabled">
      <div class="vb__disabled-eyebrow">Venue hire</div>
      <h1 class="vb__disabled-title">{{ pausedTitle }}</h1>
      <p class="vb__disabled-sub">{{ pausedBody }}</p>
      <div v-if="pausedPhoneHref || pausedEmailHref" class="vb__disabled-actions">
        <a v-if="pausedPhoneHref" :href="pausedPhoneHref" class="vb__disabled-action">Call {{ pausedPhone }}</a>
        <a v-if="pausedEmailHref" :href="pausedEmailHref" class="vb__disabled-action vb__disabled-action--ghost">Email {{ pausedEmail }}</a>
      </div>
    </div>

    <template v-else>
    <!-- Step rail -->
    <div class="vb__rail">
      <ol class="vb__steps">
        <li class="vb__step" :class="{ 'vb__step--done': currentStep > 1, 'vb__step--active': currentStep === 1 }">
          <span class="vb__step-dot">{{ currentStep > 1 ? '✓' : '1' }}</span>
          <span class="vb__step-label">Pick a date</span>
        </li>
        <li class="vb__step-line" :class="{ 'vb__step-line--done': currentStep > 1 }" aria-hidden="true" />
        <li class="vb__step" :class="{ 'vb__step--done': currentStep > 2, 'vb__step--active': currentStep === 2 }">
          <span class="vb__step-dot">{{ currentStep > 2 ? '✓' : '2' }}</span>
          <span class="vb__step-label">Your details</span>
        </li>
        <li class="vb__step-line" :class="{ 'vb__step-line--done': currentStep > 2 }" aria-hidden="true" />
        <li class="vb__step" :class="{ 'vb__step--active': currentStep === 3 }">
          <span class="vb__step-dot">3</span>
          <span class="vb__step-label">Confirm &amp; pay</span>
        </li>
      </ol>
      <div v-if="selectedPackage" class="vb__context">
        <span class="vb__context-dot" />
        <span>Booking · {{ selectedPackage.name }}</span>
      </div>
    </div>

    <!-- ── STEP 1 ────────────────────────────────────────────── -->
    <template v-if="currentStep === 1">
      <header class="vb__head">
        <span class="vb__eyebrow">Step 1 of 3</span>
        <h1 class="vb__title">When are you thinking?</h1>
      </header>

      <div class="vb__body">
        <!-- Calendar -->
        <section class="vb__calendar">
          <div class="vb__cal-head">
            <div class="vb__cal-month">
              <button type="button" class="vb__cal-nav" @click="prevMonth" aria-label="Previous month">‹</button>
              <span class="vb__cal-month-name">{{ monthLabel }}</span>
              <button type="button" class="vb__cal-nav" @click="nextMonth" aria-label="Next month">›</button>
            </div>
            <div class="vb__legend">
              <span class="vb__legend-item"><span class="vb__legend-sw vb__legend-sw--free" />Free</span>
              <span class="vb__legend-item"><span class="vb__legend-sw vb__legend-sw--mute" />Lead time</span>
            </div>
          </div>
          <div class="vb__cal-grid">
            <div v-for="d in DOW" :key="d" class="vb__cal-dow">{{ d }}</div>
            <button
              v-for="(cell, i) in calendarCells"
              :key="i"
              type="button"
              class="vb__cal-day"
              :class="{
                'vb__cal-day--out': !cell.inMonth,
                'vb__cal-day--muted': cell.inMonth && !cell.bookable && !cell.fullyBooked,
                'vb__cal-day--full': cell.inMonth && cell.fullyBooked,
                'vb__cal-day--free': cell.inMonth && cell.bookable,
                'vb__cal-day--selected': cell.inMonth && isSelectedDate(cell),
              }"
              :disabled="!cell.inMonth || !cell.bookable"
              :title="cell.fullyBooked ? 'Fully booked' : undefined"
              @click="pickDate(cell)"
            >
              <span class="vb__cal-day-n">{{ cell.day }}</span>
              <!-- Brief 109 §3.2 — per-cell free-count. "FREE" when
                   every slot is open, "N/M FREE" for partial availability,
                   "BOOKED" when every slot is taken. -->
              <template v-if="cell.inMonth && cell.bookable">
                <span class="vb__cal-day-sub">
                  <template v-if="dayAvailability(cell.date).allFree">Free</template>
                  <template v-else>{{ dayAvailability(cell.date).free }}/{{ dayAvailability(cell.date).total }} free</template>
                </span>
              </template>
              <span v-else-if="cell.inMonth && cell.fullyBooked" class="vb__cal-day-sub vb__cal-day-sub--full">Booked</span>
            </button>
          </div>
        </section>

        <!-- Slot picker rail -->
        <aside class="vb__slot-rail">
          <div v-if="selectedDate" class="vb__selected-card">
            <div class="vb__selected-eyebrow"><span class="vb__context-dot vb__context-dot--white" /> Selected date</div>
            <div class="vb__selected-name">{{ selectedDateLabel }}</div>
            <div v-if="selectedPackage" class="vb__selected-sub">
              {{ selectedPackage.name }} · {{ (selectedPackage.slots.filter(s => !s.disabled)).length }} slots free
            </div>
          </div>
          <div v-else class="vb__selected-card vb__selected-card--empty">
            <div class="vb__selected-eyebrow">Pick a date</div>
            <div class="vb__selected-name">Tap a day to continue</div>
          </div>

          <div class="vb__slot-head">Pick a slot</div>
          <ul class="vb__slot-list">
            <li
              v-for="s in (selectedPackage?.slots ?? [])"
              :key="s.label"
              class="vb__slot"
              :class="{
                'vb__slot--selected': isSelectedSlot(s),
                'vb__slot--disabled': s.disabled || isSlotTakenForSelectedDate(s.id) || isSlotLeadTimeBlocked(s),
              }"
              :title="isSlotTakenForSelectedDate(s.id)
                ? 'Already booked'
                : isSlotLeadTimeBlocked(s)
                  ? `Bookings need at least ${minLeadHours ?? 0} hours notice`
                  : undefined"
              @click="pickSlot(s)"
            >
              <div class="vb__slot-copy">
                <!-- Brief 109 §3.3 — owner-managed marketing pill;
                     never fabricated, renders only when `badge` present. -->
                <div v-if="s.badge" class="vb__slot-badge">{{ s.badge }}</div>
                <div class="vb__slot-label">{{ s.label }}</div>
                <div v-if="s.sub" class="vb__slot-sub">{{ s.sub }}</div>
                <div v-if="isSlotTakenForSelectedDate(s.id)" class="vb__slot-sub vb__slot-sub--taken">Already booked</div>
                <div v-else-if="isSlotLeadTimeBlocked(s)" class="vb__slot-sub vb__slot-sub--taken">Needs {{ minLeadHours ?? 0 }}h notice</div>
              </div>
              <div class="vb__slot-check" aria-hidden="true">
                <svg v-if="isSelectedSlot(s)" width="14" height="14" viewBox="0 0 14 14" fill="none">
                  <path d="M3 7l3 3 5-6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>
              </div>
            </li>
          </ul>

          <div class="vb__total-card">
            <div class="vb__total-row">
              <div>
                <div class="vb__total-label">Estimated total</div>
                <div class="vb__total-sub">Excl. catering &amp; bond</div>
              </div>
              <div class="vb__total-value">${{ total || 0 }}</div>
            </div>
            <button
              type="button"
              class="vb__primary"
              :disabled="!canContinueFromStep1"
              @click="goStep(2); currentStep = 2"
            >
              Continue to details
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M2.5 7h8M7 3.5L10.5 7 7 10.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
          </div>
        </aside>
      </div>
    </template>

    <!-- ── STEP 2 ────────────────────────────────────────────── -->
    <template v-else-if="currentStep === 2">
      <header class="vb__head">
        <span class="vb__eyebrow">Step 2 of 3</span>
        <h1 class="vb__title">Tell us about your event.</h1>
      </header>

      <div class="vb__body">
        <!-- Form column -->
        <div class="vb__form-col">
          <!-- The event -->
          <section class="vb__card">
            <div class="vb__card-head"><span class="vb__card-num">01</span><h2 class="vb__card-title">The event</h2></div>
            <label class="vb__field">
              <span class="vb__field-label">What's the occasion?</span>
              <div class="vb__chip-row">
                <button
                  v-for="o in props.occasions"
                  :key="o.label"
                  type="button"
                  class="vb__chip"
                  :class="{ 'vb__chip--active': form.occasion === o.label }"
                  @click="form.occasion = o.label"
                >{{ o.label }}</button>
              </div>
            </label>
            <div class="vb__field-row">
              <label class="vb__field">
                <span class="vb__field-label">Estimated guests</span>
                <div class="vb__stepper">
                  <input type="number" min="1" v-model.number="form.guests" />
                  <button type="button" class="vb__step-btn" @click="bumpGuests(-1)" aria-label="Fewer guests">–</button>
                  <button type="button" class="vb__step-btn vb__step-btn--dark" @click="bumpGuests(1)" aria-label="More guests">+</button>
                </div>
              </label>
              <label class="vb__field">
                <span class="vb__field-label">Setup style</span>
                <select v-model="form.setupStyle">
                  <option v-for="s in props.setupStyles" :key="s" :value="s">{{ s }}</option>
                </select>
              </label>
            </div>
          </section>

          <!-- Add-ons — brief 109 §3.3 filters by `appliesToSlotIds`
               once a slot is picked so renters never see add-ons
               that aren't bookable with their chosen slot. -->
          <section v-if="visibleAddons.length > 0" class="vb__card">
            <div class="vb__card-head"><span class="vb__card-num">02</span><h2 class="vb__card-title">Add-ons</h2></div>
            <ul class="vb__addons">
              <li
                v-for="a in visibleAddons"
                :key="addonKey(a)"
                class="vb__addon"
                :class="{ 'vb__addon--on': addonFor(a).checked }"
              >
                <button type="button" class="vb__addon-check" @click="toggleAddon(a)" :aria-pressed="addonFor(a).checked">
                  <svg v-if="addonFor(a).checked" width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.5 6l2.5 2.5L9.5 3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>
                </button>
                <div class="vb__addon-copy">
                  <div class="vb__addon-name">{{ a.name }}</div>
                  <div v-if="a.description" class="vb__addon-desc">{{ a.description }}</div>
                </div>
                <div class="vb__addon-price">
                  ${{ a.price }}<span v-if="a.priceSuffix" class="vb__addon-suffix">{{ a.priceSuffix }}</span>
                </div>
                <div v-if="a.countable" class="vb__addon-qty">
                  <button type="button" class="vb__step-btn" @click="bumpAddon(a, -1)" aria-label="Less">–</button>
                  <span>{{ addonFor(a).quantity }}</span>
                  <button type="button" class="vb__step-btn vb__step-btn--dark" @click="bumpAddon(a, 1)" aria-label="More">+</button>
                </div>
              </li>
            </ul>
          </section>

          <!-- You -->
          <section class="vb__card">
            <div class="vb__card-head"><span class="vb__card-num">03</span><h2 class="vb__card-title">You</h2></div>
            <div class="vb__field-row">
              <label class="vb__field">
                <span class="vb__field-label">Full name</span>
                <input v-model="form.fullName" type="text" placeholder="Ruth Willis" />
              </label>
              <label class="vb__field">
                <span class="vb__field-label">Email</span>
                <input v-model="form.email" type="email" placeholder="you@example.co.nz" />
              </label>
            </div>
            <div class="vb__field-row">
              <label class="vb__field">
                <span class="vb__field-label">Phone</span>
                <input v-model="form.phone" type="tel" placeholder="027 000 0000" />
              </label>
              <label class="vb__field">
                <span class="vb__field-label">Booking on behalf of <em>— optional</em></span>
                <input v-model="form.bookingFor" type="text" placeholder="e.g. Willis family" />
              </label>
            </div>
            <label class="vb__field">
              <span class="vb__field-label">Anything we should know? <em>— dietary, access, deliveries</em></span>
              <textarea v-model="form.notes" rows="3" placeholder="Two guests use wheelchairs. Cake being delivered from Ferns Bakery at 5:30 — happy to accept." />
            </label>
          </section>

          <div v-if="submitError" class="vb__error" role="alert">{{ submitError }}</div>

          <div class="vb__nav-row">
            <button type="button" class="vb__secondary" @click="goStep(1); currentStep = 1">← Back</button>
            <button
              type="button"
              class="vb__primary"
              :disabled="!canSubmit || submitting"
              @click="submit"
            >
              {{ submitting ? 'Taking you to Stripe…' : `Pay deposit · $${deposit}` }}
              <svg v-if="!submitting" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M2.5 7h8M7 3.5L10.5 7 7 10.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
            </button>
          </div>
        </div>

        <!-- Summary rail -->
        <aside class="vb__summary">
          <div class="vb__summary-eyebrow"><span class="vb__context-dot vb__context-dot--white" /> Booking summary</div>
          <div class="vb__summary-name">{{ selectedPackage?.name ?? '—' }}</div>
          <div class="vb__summary-sub">
            {{ selectedDateLabel || 'Pick a date' }}<template v-if="selectedSlot"> · {{ selectedSlot.label }}</template>
          </div>

          <ul class="vb__summary-lines">
            <li v-for="(l, i) in lineItems" :key="i">
              <span>{{ l.label }}</span><span>${{ l.amount }}</span>
            </li>
          </ul>

          <div class="vb__summary-foot">
            <div class="vb__summary-deposit">
              <span class="vb__summary-eyebrow vb__summary-eyebrow--inline">Due today · deposit</span>
              <span class="vb__summary-total">${{ deposit }}</span>
            </div>
            <div v-if="balance > 0" class="vb__summary-balance">
              <span>Balance <template v-if="balanceDueDate">due {{ balanceDueDate }}</template></span>
              <span>${{ balance }}</span>
            </div>
          </div>

          <div class="vb__summary-note">
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M4 6l1.5 1.5L8 5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="6" cy="6" r="5" stroke="currentColor" stroke-width="1.2"/></svg>
            Free cancellation until 14 days before.
          </div>
        </aside>
      </div>
    </template>

    <!-- ── STEP 3 — Request received (no-Stripe fallback) ──────
         The Stripe-paid path redirects to /book/complete and never
         renders this step. We only land here when the club hasn't
         connected Stripe OR the package came from props-mode demo
         data, so the renter submitted an enquiry — nothing charged. -->
    <template v-else>
      <div class="vb__confirm-hero">
        <div class="vb__confirm-ref">REF · {{ bookingRef }}</div>
        <div class="vb__confirm-check"><svg viewBox="0 0 32 32" width="28" height="28" fill="none" aria-hidden="true"><path d="M9 17l5 5 10-11" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
        <div class="vb__confirm-eyebrow">Request received</div>
        <h2 class="vb__confirm-title">
          Thanks{{ form.fullName ? `, ${form.fullName.split(' ')[0]}` : '' }} — we've logged your booking.
        </h2>
        <p class="vb__confirm-sub">
          <template v-if="clubContactFallback">
            {{ clubContactFallback.name }} hasn't enabled online payments yet — contact them directly to confirm the deposit and lock in your date.
          </template>
          <template v-else>
            {{ hostName || 'The club' }} will be in touch to confirm the date, take the deposit, and go through the setup with you.
          </template>
        </p>
      </div>

      <div class="vb__confirm-body">
        <section class="vb__card vb__card--details">
          <div class="vb__card-head vb__card-head--split">
            <h3 class="vb__card-title">What you requested</h3>
            <span class="vb__pill">● Awaiting confirmation</span>
          </div>
          <dl class="vb__detail-list">
            <div><dt>When</dt><dd>{{ selectedDateLabel }}<br /><span class="vb__muted">{{ selectedSlot?.label }}</span></dd></div>
            <div><dt>Where</dt><dd>{{ selectedPackage?.name }}<br /><span class="vb__muted">Copy emailed to {{ form.email }}</span></dd></div>
            <div><dt>Occasion</dt><dd>{{ form.occasion }} · {{ form.guests }} guests<br /><span class="vb__muted">{{ form.setupStyle }}</span></dd></div>
          </dl>
          <ul class="vb__detail-lines">
            <li v-for="(l, i) in lineItems" :key="i"><span>{{ l.label }}</span><span>${{ l.amount.toFixed(2) }}</span></li>
            <li class="vb__detail-total"><span>Estimated total</span><span>${{ total.toFixed(2) }}</span></li>
            <li class="vb__detail-balance"><span>Deposit to secure (payable to the club)</span><span>${{ deposit.toFixed(2) }}</span></li>
          </ul>
        </section>

        <aside class="vb__timeline">
          <div class="vb__timeline-eyebrow">What happens now</div>
          <ol class="vb__timeline-list">
            <li class="vb__timeline-item vb__timeline-item--done">
              <span class="vb__timeline-dot">✓</span>
              <div><div class="vb__timeline-title">Request sent</div><div class="vb__timeline-sub">The club has your details</div></div>
            </li>
            <li class="vb__timeline-item vb__timeline-item--active">
              <span class="vb__timeline-dot">2</span>
              <div>
                <div class="vb__timeline-title">
                  <template v-if="clubContactFallback">Contact {{ clubContactFallback.name }}</template>
                  <template v-else>{{ hostName || 'Your host' }} will be in touch</template>
                </div>
                <div class="vb__timeline-sub">
                  <template v-if="clubContactFallback">
                    <a v-if="clubContactFallback.email" :href="`mailto:${clubContactFallback.email}`">{{ clubContactFallback.email }}</a>
                    <template v-if="clubContactFallback.email && clubContactFallback.phone"> · </template>
                    <a v-if="clubContactFallback.phone" :href="`tel:${clubContactFallback.phone}`">{{ clubContactFallback.phone }}</a>
                  </template>
                  <template v-else>To confirm the deposit, catering, and setup.</template>
                </div>
              </div>
            </li>
            <li class="vb__timeline-item">
              <span class="vb__timeline-dot">3</span>
              <div><div class="vb__timeline-title">Pay the deposit</div><div class="vb__timeline-sub">Settled directly with the club. Your slot is secured once the deposit lands.</div></div>
            </li>
            <li class="vb__timeline-item">
              <span class="vb__timeline-dot">4</span>
              <div><div class="vb__timeline-title">Show up · {{ selectedDateLabel.split(',')[0] }}</div><div class="vb__timeline-sub">Doors open from 1:30 for setup.</div></div>
            </li>
          </ol>

          <div v-if="hostName && !clubContactFallback" class="vb__host-card">
            <div class="vb__host-avatar">{{ initialsForHost() }}</div>
            <div class="vb__host-copy">
              <div class="vb__host-name">{{ hostName }}</div>
              <div class="vb__host-role">{{ hostRole }}</div>
            </div>
            <div v-if="hostPhone" class="vb__host-phone">{{ hostPhone }}</div>
          </div>
        </aside>
      </div>
    </template>
    </template>
  </section>
</template>

<style scoped>
.vb {
  width: 100vw;
  margin-left: calc(50% - 50vw);
  margin-right: calc(50% - 50vw);
  /* Brief 154 — top padding respects the theme's section-density token:
   * tight = 48px, standard = 72px, airy = 112px. Falls back to 48px for
   * blocks on themes that don't set it. Horizontal gutter + bottom
   * padding stay independent (horizontal is viewport-driven; bottom
   * stays generous for comfortable scroll overrun). */
  padding: var(--section-density, 48px) max(48px, calc((100vw - var(--container-content, 1200px)) / 2)) 96px;
  box-sizing: border-box;
  background: var(--surface-page);
  color: var(--text-primary);
  display: flex;
  flex-direction: column;
  gap: 40px;
}

/* Step rail */
.vb__rail { display: flex; flex-direction: row; align-items: center; justify-content: space-between; gap: 20px; flex-wrap: wrap; }

/* Disabled state — fetched settings indicate `is_active = false`. */
.vb__disabled { padding: 72px 40px; text-align: center; background: var(--color-surface, var(--surface-raised)); border-radius: var(--radius-lg, 20px); border: 1px dashed rgba(0,0,0,0.1); }
.vb__disabled-eyebrow { font-family: var(--font-body); font-size: 11px; font-weight: 600; letter-spacing: 0.16em; text-transform: uppercase; color: rgba(0,0,0,0.5); margin-bottom: 10px; }
.vb__disabled-title { font-family: var(--font-display); font-size: 32px; font-weight: 700; letter-spacing: -0.02em; margin: 0 0 10px; color: #1C1C19; }
.vb__disabled-sub { font-family: var(--font-body); font-size: 15px; color: rgba(0,0,0,0.6); margin: 0; max-width: 480px; margin-left: auto; margin-right: auto; line-height: 1.5; }
.vb__disabled-actions { display: inline-flex; flex-wrap: wrap; gap: 10px; margin-top: 24px; justify-content: center; }
.vb__disabled-action {
  display: inline-flex; align-items: center; gap: 8px;
  padding: 12px 20px;
  background: var(--accent);
  color: var(--accent-ink, #fff);
  border-radius: var(--btn-radius, var(--radius-pill, 999px));
  font-family: var(--font-body); font-size: 14px; font-weight: 600;
  text-decoration: none;
  transition: filter 150ms ease, transform 150ms ease;
}
.vb__disabled-action:hover { filter: brightness(0.95); transform: translateY(-1px); }
.vb__disabled-action--ghost {
  background: transparent;
  color: var(--text-primary);
  border: 1px solid var(--border);
}
.vb__disabled-action--ghost:hover { background: var(--surface-raised); filter: none; }
.vb__steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: row; align-items: center; gap: 12px; }
.vb__step { display: inline-flex; align-items: center; gap: 10px; font-family: var(--font-body); font-size: 14px; color: var(--text-muted); }
.vb__step--active { color: var(--text-primary); font-weight: 600; }
.vb__step--done { color: var(--text-muted); text-decoration: line-through; }
.vb__step-dot { width: 26px; height: 26px; border-radius: var(--radius-pill, 999px); display: inline-flex; align-items: center; justify-content: center; background: #fff; border: 1px solid var(--border); color: var(--text-muted); font-family: var(--font-mono); font-size: 11px; font-weight: 700; }
.vb__step--active .vb__step-dot { background: var(--color-accent, var(--surface-ink)); color: #fff; border-color: var(--color-accent, var(--text-primary)); }
.vb__step--done .vb__step-dot { background: var(--color-success); color: #fff; border-color: var(--color-success); }
.vb__step-line { width: 36px; height: 1px; background: var(--border); }
.vb__step-line--done { background: var(--color-success); }
.vb__context { display: inline-flex; align-items: center; gap: 8px; padding: 6px 14px; border-radius: var(--radius-pill, 999px); background: var(--surface-raised); font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: var(--text-muted); text-transform: uppercase; }
.vb__context-dot { width: 7px; height: 7px; border-radius: var(--radius-pill, 999px); background: var(--brand); }
.vb__context-dot--white { background: #fff; }

/* Head */
.vb__head { display: flex; flex-direction: column; gap: 8px; }
.vb__eyebrow { font-family: var(--font-mono); font-size: 11px; font-weight: 700; letter-spacing: 0.16em; color: var(--text-muted); text-transform: uppercase; }
/* Brief 154 — theme type-scale multiplier. */
.vb__title { margin: 0; font-family: var(--font-display); font-size: calc(56px * var(--type-scale-factor, 1)); font-weight: 700; line-height: 100%; letter-spacing: -0.02em; color: var(--text-primary); }

.vb__body { display: grid; grid-template-columns: 1fr 420px; gap: 32px; align-items: flex-start; }

/* Calendar */
.vb__calendar { background: #fff; border: 1px solid var(--border); border-radius: var(--radius-md, 16px); padding: 20px; }
.vb__cal-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-bottom: 14px; border-bottom: 1px solid var(--border); margin-bottom: 10px; }
.vb__cal-month { display: inline-flex; align-items: center; gap: 10px; padding: 6px 10px; background: var(--surface-raised); border-radius: var(--radius-md, 10px); }
.vb__cal-nav { width: 24px; height: 24px; display: inline-flex; align-items: center; justify-content: center; background: #fff; border: 1px solid var(--border); border-radius: var(--radius-pill, 999px); color: var(--color-graphite); cursor: pointer; font-size: 14px; line-height: 1; }
.vb__cal-nav:hover { background: var(--surface-ink); color: #fff; border-color: var(--text-primary); }
.vb__cal-month-name { font-family: var(--font-body); font-size: 14px; font-weight: 600; color: var(--text-primary); }
.vb__legend { display: flex; gap: 14px; font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: var(--text-muted); text-transform: uppercase; }
.vb__legend-item { display: inline-flex; align-items: center; gap: 6px; }
.vb__legend-sw { width: 10px; height: 10px; border-radius: var(--radius-xs, 3px); display: inline-block; }
.vb__legend-sw--free { background: #DCFCE7; }
.vb__legend-sw--mute { background: var(--surface-raised); border: 1px solid var(--border); }
.vb__cal-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; }
.vb__cal-dow { padding: 8px 0; font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: var(--text-muted); text-transform: uppercase; text-align: center; }
.vb__cal-day { aspect-ratio: 1 / 0.9; border: 1px solid transparent; background: #F0FDF4; border-radius: var(--radius-md, 10px); display: flex; flex-direction: column; align-items: flex-start; justify-content: space-between; padding: 8px 10px; cursor: pointer; font-family: var(--font-body); color: var(--text-primary); transition: transform 120ms; text-align: left; }
.vb__cal-day:hover:not(:disabled) { transform: translateY(-1px); }
.vb__cal-day-n { font-family: var(--font-display); font-size: 15px; font-weight: 700; }
.vb__cal-day-sub { font-family: var(--font-mono); font-size: 9px; font-weight: 700; letter-spacing: 0.14em; color: var(--color-success); text-transform: uppercase; }
.vb__cal-day--out { visibility: hidden; cursor: default; }
.vb__cal-day--muted { background: var(--surface-raised); color: var(--text-muted); cursor: not-allowed; }
.vb__cal-day--muted .vb__cal-day-sub { color: var(--text-muted); }
.vb__cal-day--free { background: #F0FDF4; }
.vb__cal-day--full { background: #FEF2F2; color: var(--text-muted); cursor: not-allowed; }
.vb__cal-day-sub--full { color: #B91C1C; }
.vb__cal-day--selected { background: var(--color-accent, var(--surface-ink)); color: #fff; border-color: var(--color-accent, var(--text-primary)); }
.vb__cal-day--selected .vb__cal-day-sub { color: rgba(255,255,255,0.7); }

/* Slot rail */
.vb__slot-rail { display: flex; flex-direction: column; gap: 12px; }
.vb__selected-card { padding: 20px; border-radius: var(--radius-md, 14px); background: var(--surface-ink); color: #fff; display: flex; flex-direction: column; gap: 6px; }
.vb__selected-card--empty { background: var(--surface-raised); color: var(--text-muted); border: 1px dashed var(--border); }
.vb__selected-eyebrow { font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; display: inline-flex; align-items: center; gap: 8px; color: rgba(255,255,255,0.72); }
.vb__selected-card--empty .vb__selected-eyebrow { color: var(--text-muted); }
.vb__selected-name { font-family: var(--font-display); font-size: 22px; font-weight: 700; letter-spacing: -0.01em; }
.vb__selected-sub { font-family: var(--font-body); font-size: 13px; color: rgba(255,255,255,0.72); }
.vb__selected-card--empty .vb__selected-sub { color: var(--text-muted); }
.vb__selected-eyebrow--inline { color: var(--text-muted); }

.vb__slot-head { font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: var(--text-muted); text-transform: uppercase; padding: 4px 2px; }
.vb__slot-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 8px; }
.vb__slot { display: flex; align-items: center; gap: 12px; padding: 14px 16px; background: #fff; border: 1px solid var(--border); border-radius: var(--radius-md, 12px); cursor: pointer; transition: border 120ms, background 120ms; }
.vb__slot:hover { border-color: var(--color-graphite); }
.vb__slot--selected { background: var(--accent-soft); border-color: var(--accent); }
.vb__slot--disabled { opacity: 0.4; cursor: not-allowed; }
.vb__slot-copy { flex: 1; display: flex; flex-direction: column; gap: 2px; }
.vb__slot-badge {
  align-self: flex-start;
  margin-bottom: 4px;
  padding: 2px 8px;
  border-radius: var(--radius-pill, 999px);
  background: var(--color-accent, var(--accent));
  color: #fff;
  font-family: var(--font-mono);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
}
.vb__slot-label { font-family: var(--font-body); font-size: 14px; font-weight: 600; color: var(--text-primary); }
.vb__slot-sub { font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: var(--text-muted); text-transform: uppercase; }
.vb__slot-sub--taken { color: #B91C1C; margin-top: 2px; }
.vb__slot-check { width: 22px; height: 22px; border-radius: var(--radius-pill, 999px); border: 1px solid var(--border); display: inline-flex; align-items: center; justify-content: center; color: #fff; background: #fff; flex-shrink: 0; }
.vb__slot--selected .vb__slot-check { background: var(--accent); border-color: var(--accent); }

/* Total card */
.vb__total-card { background: var(--surface-raised); border-radius: var(--radius-md, 14px); padding: 18px 20px; display: flex; flex-direction: column; gap: 14px; margin-top: 8px; }
.vb__total-row { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; }
.vb__total-label { font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: var(--text-muted); text-transform: uppercase; }
.vb__total-sub { font-family: var(--font-body); font-size: 11px; color: var(--text-muted); margin-top: 2px; }
.vb__total-value { font-family: var(--font-display); font-size: 36px; font-weight: 700; letter-spacing: -0.01em; line-height: 1; }
.vb__primary { display: inline-flex; align-items: center; justify-content: center; gap: 8px; padding: 14px 20px; background: var(--color-accent, var(--surface-ink)); color: #fff; border: 0; border-radius: var(--radius-pill, 999px); font-family: var(--font-body); font-size: 14px; font-weight: 600; cursor: pointer; }
.vb__primary:hover:not(:disabled) { filter: brightness(0.95); }
.vb__primary:disabled { background: var(--text-muted); cursor: not-allowed; }
.vb__secondary { padding: 12px 18px; background: transparent; border: 1px solid var(--border); color: var(--text-primary); border-radius: var(--radius-pill, 999px); font-family: var(--font-body); font-size: 13px; font-weight: 500; cursor: pointer; }
.vb__secondary:hover { background: var(--surface-raised); }

/* Form cards */
.vb__form-col { display: flex; flex-direction: column; gap: 16px; }
.vb__card { background: #fff; border: 1px solid var(--border); border-radius: var(--radius-md, 16px); padding: 24px; display: flex; flex-direction: column; gap: 16px; }
.vb__card-head { display: inline-flex; align-items: center; gap: 10px; }
.vb__card-head--split { justify-content: space-between; }
.vb__card-num { padding: 2px 8px; background: var(--surface-raised); border-radius: var(--radius-sm, 6px); font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: var(--text-muted); }
.vb__card-title { margin: 0; font-family: var(--font-display); font-size: 20px; font-weight: 700; letter-spacing: -0.01em; color: var(--text-primary); }
.vb__field { display: flex; flex-direction: column; gap: 6px; flex: 1; }
.vb__field-row { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
.vb__field-label { font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: var(--text-muted); text-transform: uppercase; }
.vb__field-label em { color: var(--text-muted); font-style: normal; text-transform: none; letter-spacing: 0; }
.vb__field input, .vb__field select, .vb__field textarea { padding: 12px 14px; border: 1px solid var(--border); border-radius: var(--radius-md, 10px); font-family: var(--font-body); font-size: 14px; color: var(--text-primary); background: #fff; }
/* Theme-driven focus glow — matches TornySelect + the honour-board
 * search input so every form control on the site shows the same
 * accent-tinted ring when focused. color-mix produces a soft 20%
 * accent halo on top of the border recolouring. */
.vb__field input:focus, .vb__field select:focus, .vb__field textarea:focus {
  outline: none;
  border-color: var(--accent, var(--color-accent));
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--accent, var(--color-accent)) 20%, transparent);
}
.vb__field textarea { resize: vertical; min-height: 72px; }

/* Chip row */
.vb__chip-row { display: flex; flex-wrap: wrap; gap: 6px; }
.vb__chip { padding: 8px 14px; border-radius: var(--radius-pill, 999px); background: transparent; border: 1px solid var(--border); font-family: var(--font-body); font-size: 13px; color: var(--color-graphite); cursor: pointer; }
.vb__chip:hover { background: var(--surface-raised); color: var(--text-primary); }
.vb__chip--active { background: var(--color-accent, var(--surface-ink)); color: #fff; border-color: var(--color-accent, var(--text-primary)); font-weight: 600; }
/* Active chip hover — the base :hover above would otherwise swap the
 * background to light while --active keeps the text white, making the
 * label disappear. Flip to a readable outlined state. */
.vb__chip--active:hover { background: var(--surface-raised); color: var(--text-primary); border-color: var(--border); }

/* Stepper */
.vb__stepper { display: inline-flex; align-items: stretch; gap: 6px; }
.vb__stepper input { flex: 1; }
.vb__step-btn { width: 36px; border-radius: var(--radius-md, 10px); background: #fff; border: 1px solid var(--border); cursor: pointer; font-family: var(--font-body); font-size: 16px; color: var(--color-graphite); display: inline-flex; align-items: center; justify-content: center; }
.vb__step-btn:hover { background: var(--surface-raised); }
.vb__step-btn--dark { background: var(--color-accent, var(--surface-ink)); color: #fff; border-color: var(--color-accent, var(--text-primary)); }
.vb__step-btn--dark:hover { background: var(--color-graphite); }

/* Add-ons */
.vb__addons { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 10px; }
.vb__addon { display: grid; grid-template-columns: 32px 1fr auto auto; gap: 12px; align-items: center; padding: 14px 16px; border: 1px solid var(--border); border-radius: var(--radius-md, 12px); background: #fff; }
.vb__addon--on { background: var(--accent-soft); border-color: var(--accent); }
.vb__addon-check { width: 24px; height: 24px; border-radius: var(--radius-sm, 6px); background: #fff; border: 1px solid var(--border); display: inline-flex; align-items: center; justify-content: center; color: #fff; cursor: pointer; }
.vb__addon--on .vb__addon-check { background: var(--accent); border-color: var(--accent); }
.vb__addon-copy { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.vb__addon-name { font-family: var(--font-body); font-size: 14px; font-weight: 600; color: var(--text-primary); }
.vb__addon-desc { font-family: var(--font-body); font-size: 12px; color: var(--text-muted); }
.vb__addon-price { font-family: var(--font-display); font-size: 16px; font-weight: 700; color: var(--text-primary); white-space: nowrap; }
.vb__addon-suffix { font-family: var(--font-mono); font-size: 10px; font-weight: 500; color: var(--text-muted); margin-left: 4px; letter-spacing: 0; }
.vb__addon-qty { display: inline-flex; align-items: center; gap: 6px; font-family: var(--font-display); font-size: 15px; font-weight: 700; color: var(--text-primary); }
.vb__addon-qty .vb__step-btn { width: 28px; height: 28px; font-size: 14px; }

/* Summary rail */
.vb__summary { background: var(--surface-ink); color: #fff; padding: 20px; border-radius: var(--radius-md, 14px); display: flex; flex-direction: column; gap: 12px; }
.vb__summary-eyebrow { font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: rgba(255,255,255,0.6); text-transform: uppercase; display: inline-flex; align-items: center; gap: 8px; }
.vb__summary-eyebrow--inline { color: rgba(255,255,255,0.6); display: block; }
.vb__summary-name { font-family: var(--font-display); font-size: 24px; font-weight: 700; letter-spacing: -0.01em; }
.vb__summary-sub { font-family: var(--font-body); font-size: 13px; color: rgba(255,255,255,0.72); }
.vb__summary-lines { list-style: none; padding: 14px 0; margin: 8px 0 0; border-top: 1px solid rgba(255,255,255,0.14); display: flex; flex-direction: column; gap: 6px; }
.vb__summary-lines li { display: flex; justify-content: space-between; font-family: var(--font-body); font-size: 13px; color: rgba(255,255,255,0.86); }
.vb__summary-lines li span:last-child { font-family: var(--font-mono); color: rgba(255,255,255,0.72); }
.vb__summary-foot { padding-top: 12px; border-top: 1px solid rgba(255,255,255,0.14); display: flex; flex-direction: column; gap: 6px; }
.vb__summary-deposit { display: flex; justify-content: space-between; align-items: baseline; }
.vb__summary-total { font-family: var(--font-display); font-size: 32px; font-weight: 700; letter-spacing: -0.02em; }
.vb__summary-balance { display: flex; justify-content: space-between; font-family: var(--font-body); font-size: 12px; color: rgba(255,255,255,0.72); }
.vb__summary-note { margin-top: 10px; display: inline-flex; align-items: center; gap: 8px; padding: 10px 14px; background: rgba(255,255,255,0.08); border-radius: var(--radius-md, 10px); font-family: var(--font-body); font-size: 12px; color: rgba(255,255,255,0.86); }
.vb__summary-note svg { color: #2E5D3C; }

/* Nav row */
.vb__nav-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; margin-top: 8px; }
.vb__error { padding: 10px 14px; background: #FEE2E2; border: 1px solid #FCA5A5; border-radius: var(--radius-md, 10px); color: #991B1B; font-family: var(--font-body); font-size: 13px; }

/* Confirmation */
.vb__confirm-hero { background: var(--surface-ink); color: #fff; border-radius: var(--radius-lg, 20px); padding: 48px 32px 32px; text-align: center; position: relative; display: flex; flex-direction: column; align-items: center; gap: 10px; }
.vb__confirm-ref { position: absolute; top: 20px; left: 24px; font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: rgba(255,255,255,0.65); }
.vb__confirm-badge { position: absolute; top: 18px; right: 20px; padding: 5px 12px; background: rgba(16,185,129,0.14); color: #86EFAC; border-radius: var(--radius-pill, 999px); font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; }
.vb__confirm-check { width: 60px; height: 60px; border-radius: var(--radius-pill, 999px); background: rgba(16,185,129,0.14); color: #86EFAC; display: inline-flex; align-items: center; justify-content: center; border: 2px solid rgba(16,185,129,0.5); }
.vb__confirm-eyebrow { font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: rgba(255,255,255,0.65); text-transform: uppercase; }
.vb__confirm-title { margin: 0; font-family: var(--font-display); font-size: 48px; font-weight: 700; letter-spacing: -0.02em; line-height: 100%; max-width: 720px; }
.vb__confirm-sub { font-family: var(--font-body); font-size: 15px; color: rgba(255,255,255,0.72); max-width: 520px; line-height: 155%; margin: 4px 0 0; }
.vb__confirm-ctas { display: flex; gap: 10px; margin-top: 12px; }
.vb__confirm-ghost { padding: 10px 18px; background: #fff; color: var(--text-primary); border-radius: var(--radius-pill, 999px); font-family: var(--font-body); font-size: 13px; font-weight: 600; text-decoration: none; }

.vb__confirm-body { display: grid; grid-template-columns: 1fr 400px; gap: 16px; }
.vb__card--details { gap: 20px; }
.vb__pill { padding: 4px 10px; border-radius: var(--radius-pill, 999px); font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; }
.vb__pill--ok { background: #DCFCE7; color: var(--color-success); }
.vb__detail-list { margin: 0; padding: 0; display: flex; flex-direction: column; gap: 10px; }
.vb__detail-list > div { display: grid; grid-template-columns: 100px 1fr; gap: 16px; padding: 10px 0; border-top: 1px solid var(--border); }
.vb__detail-list > div:first-child { border-top: 0; }
.vb__detail-list dt { font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: var(--text-muted); text-transform: uppercase; margin: 0; }
.vb__detail-list dd { margin: 0; font-family: var(--font-body); font-size: 14px; color: var(--text-primary); font-weight: 600; }
.vb__muted { color: var(--text-muted); font-weight: 400; }
.vb__detail-lines { list-style: none; padding: 14px 0 0; margin: 0; border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 6px; font-family: var(--font-body); font-size: 13px; color: var(--color-graphite); }
.vb__detail-lines li { display: flex; justify-content: space-between; }
.vb__detail-lines li span:last-child { font-family: var(--font-mono); }
.vb__detail-total { padding-top: 10px; border-top: 1px solid var(--border); color: var(--text-primary); font-weight: 700; }
.vb__detail-deposit { color: var(--color-success); }
.vb__detail-balance { color: var(--text-primary); font-weight: 700; }

/* Confirmation timeline */
.vb__timeline { background: #fff; border: 1px solid var(--border); border-radius: var(--radius-md, 16px); padding: 20px; display: flex; flex-direction: column; gap: 14px; }
.vb__timeline-eyebrow { font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: var(--text-muted); text-transform: uppercase; }
.vb__timeline-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 10px; }
.vb__timeline-item { display: grid; grid-template-columns: 32px 1fr; gap: 12px; padding: 12px 14px; border: 1px solid var(--border); border-radius: var(--radius-md, 12px); }
.vb__timeline-item--done { background: #F0FDF4; border-color: #BBF7D0; }
.vb__timeline-item--active { background: var(--accent-soft); border-color: var(--accent); }
.vb__timeline-dot { width: 26px; height: 26px; border-radius: var(--radius-pill, 999px); background: #fff; border: 1px solid var(--border); color: var(--text-muted); font-family: var(--font-mono); font-size: 11px; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; }
.vb__timeline-item--done .vb__timeline-dot { background: var(--color-success); border-color: var(--color-success); color: #fff; }
.vb__timeline-item--active .vb__timeline-dot { background: var(--accent); border-color: var(--accent); color: #fff; }
.vb__timeline-title { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--text-primary); }
.vb__timeline-sub { font-family: var(--font-body); font-size: 12px; color: var(--text-muted); margin-top: 2px; }
.vb__host-card { display: grid; grid-template-columns: 36px 1fr auto; gap: 12px; align-items: center; padding: 12px 14px; background: var(--surface-raised); border-radius: var(--radius-md, 12px); }
.vb__host-avatar { width: 36px; height: 36px; border-radius: var(--radius-pill, 999px); background: var(--accent); color: #fff; display: inline-flex; align-items: center; justify-content: center; font-family: var(--font-body); font-size: 12px; font-weight: 700; }
.vb__host-name { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--text-primary); }
.vb__host-role { font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: var(--text-muted); text-transform: uppercase; }
.vb__host-phone { font-family: var(--font-mono); font-size: 12px; color: var(--text-primary); }

/* Mobile */
@media (max-width: 1023px) {
  .vb { padding: 32px 20px 48px; gap: 24px; }
  .vb__title { font-size: calc(40px * var(--type-scale-factor, 1)); }
  .vb__body { grid-template-columns: 1fr; }
  .vb__confirm-body { grid-template-columns: 1fr; }
  .vb__confirm-title { font-size: 36px; }
  .vb__field-row { grid-template-columns: 1fr; }
  .vb__addon { grid-template-columns: 28px 1fr; grid-template-rows: auto auto; gap: 10px; }
  .vb__addon-price { grid-column: 2; }
  .vb__addon-qty { grid-column: 2; justify-self: start; }
}

/* ── Phone ─────────────────────────────────────────────────────
   At 396px viewport the 7-column calendar grid can't sit at desktop
   sizes — cells overflow the right edge and the day sub-label wraps.
   Tighten padding + fonts + gap so every column fits on-screen, and
   stack the calendar head so the legend doesn't crowd the month nav. */
@media (max-width: 599px) {
  .vb { padding: 28px 12px 40px; }
  .vb__title { font-size: calc(32px * var(--type-scale-factor, 1)); }
  .vb__cal-head {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
    padding-bottom: 10px;
  }
  .vb__legend { font-size: 9px; gap: 10px; }
  .vb__cal-grid { gap: 3px; }
  .vb__cal-dow { font-size: 9px; padding: 6px 0; letter-spacing: 0.08em; }
  .vb__cal-day {
    aspect-ratio: 1 / 1.05;
    padding: 4px 2px;
    border-radius: 7px;
    align-items: center;
    justify-content: center;
    gap: 1px;
  }
  .vb__cal-day-n { font-size: 14px; line-height: 1; }
  .vb__cal-day-sub {
    font-size: 7px;
    letter-spacing: 0.06em;
    text-align: center;
    width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}
</style>
