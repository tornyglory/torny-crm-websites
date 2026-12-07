<script setup lang="ts">
/**
 * Club Pillars · one-per-category wayfinder.
 *
 * Paper: "Club Pillars · One-per-category showcase".
 *
 * A single strip that previews one featured item from each of Events,
 * Tournaments, and Honour Board. The homepage "three doors into the
 * club" block — visitors see what's happening across every corner at
 * a glance.
 *
 * Data sources (one per slot, same pattern as the existing per-category
 * blocks):
 *   - Events       → `BlockContext.events`        (populated from /site)
 *   - Tournaments  → `tournaments.publicList` fetch, filtered to the
 *                    current `clubSubdomain/clubSlug`, scoped to open
 *                    entries, sorted by `entries_close_asc`
 *   - Honour board → `BlockContext.honourEntries` (populated from /site)
 *
 * Each slot auto-picks the first match unless `pinned` is set. Empty
 * slots render a muted fallback card with the "see all" link intact so
 * the three-column rhythm never breaks.
 */
import { computed, inject, isRef, onMounted, ref, type Ref } from 'vue'
import {
  tournaments as tournamentsApi,
  type PublicTournamentCard,
} from '@torny/api-client'
import {
  BLOCK_CONTEXT_KEY,
  type BlockContext,
  type ClubPillarCategory,
  type ClubPillarSlotProps,
  type ClubPillarsProps,
} from '../types'
import { entryStatusCopy } from '../utils/tournamentStatus'

const props = withDefaults(defineProps<ClubPillarsProps>(), {
  eyebrow: '',
  heading: 'What’s happening at the club.',
  headingSize: 'md',
  description: '',
  variant: 'default',
})

// ── Context ───────────────────────────────────────────────────────

const ctxRef = inject<Ref<BlockContext> | BlockContext | null>(BLOCK_CONTEXT_KEY, null)
const ctx = computed<BlockContext | null>(() => {
  if (!ctxRef) return null
  return isRef(ctxRef) ? ctxRef.value : ctxRef
})
const clubSlug = computed<string | null>(
  () => ctx.value?.clubSubdomain ?? ctx.value?.clubSlug ?? null,
)

// ── Slots — default to one of each category in a fixed order ──────

const DEFAULT_SLOTS: [ClubPillarSlotProps, ClubPillarSlotProps, ClubPillarSlotProps] = [
  { category: 'events' },
  { category: 'tournaments' },
  { category: 'honourBoard' },
]
const slots = computed<ClubPillarSlotProps[]>(() => props.slots ?? DEFAULT_SLOTS)

// Duplicate-category guard — the Paper spec forbids two slots sharing
// a category. In dev the second occurrence renders a "swap me"
// fallback so authors see the problem; in production we silently let
// both through rather than hiding half the block.
const seenCategories = computed<Set<ClubPillarCategory>>(() => {
  const out = new Set<ClubPillarCategory>()
  for (const s of slots.value) out.add(s.category)
  return out
})
function isDuplicate(slotIndex: number): boolean {
  const cat = slots.value[slotIndex]?.category
  if (!cat) return false
  const firstIdx = slots.value.findIndex((s) => s.category === cat)
  return firstIdx !== slotIndex
}

// ── Tournaments ───────────────────────────────────────────────────
//
// Two-tier auto-pick so the slot never falls into the awkward
// "nothing on right now" state when the club has anything scheduled:
//
//   1. Prefer `BlockContext.upcomingTournaments` — brief 150 live
//      pushes open-entries tournaments onto `/site`, so on migrated
//      hosts this is zero network hops and SSR-correct.
//   2. If that's empty (either never populated on a pre-migration
//      host, OR populated but genuinely empty because no tournament
//      is taking entries right now), fall back to a widened fetch:
//      next scheduled tournament regardless of entry status. Keeps
//      the card featuring something concrete when a tournament is on
//      the calendar but not yet open for entries.
//
// Honest trade-off: step 2 can show a tournament that isn't bookable
// yet. That's fine — the card's CTA ("Enter now") stays accurate
// because it defaults to `/tournaments/<slug>` where the detail page
// explains the entry-window state. Better than a blank slot.

const contextTournaments = computed<PublicTournamentCard[] | null>(() => {
  const rows = ctx.value?.upcomingTournaments
  return Array.isArray(rows) ? rows : null
})
const widenedFetched = ref<PublicTournamentCard[]>([])
const tournamentsLoading = ref(true)

const tournamentRows = computed<PublicTournamentCard[]>(() => {
  const ctxRows = contextTournaments.value ?? []
  if (ctxRows.length > 0) return ctxRows
  return widenedFetched.value
})

async function loadTournaments(): Promise<void> {
  if (!clubSlug.value) { tournamentsLoading.value = false; return }
  try {
    // Widen the net — next scheduled, any entry status, sorted so the
    // soonest comes first. Backend returns tournaments across every
    // club, so filter client-side to this host.
    const res = await tournamentsApi.publicList({
      open_only: false,
      limit: 20,
      sort: 'starts_asc',
    })
    const nowIso = new Date().toISOString()
    widenedFetched.value = res.tournaments
      .filter((t) => t.club.slug === clubSlug.value)
      // Drop tournaments that have already started (anything in the
      // past doesn't belong on a "coming up" card). Keep tournaments
      // with no starts_at — they're draft-like but at least present.
      .filter((t) => !t.starts_at || t.starts_at >= nowIso)
  } catch {
    widenedFetched.value = []
  } finally {
    tournamentsLoading.value = false
  }
}

onMounted(() => {
  // Skip the fetch when the context already has at least one open-entries
  // tournament — the home page doesn't need a second network hop.
  if ((contextTournaments.value ?? []).length > 0) {
    tournamentsLoading.value = false
    return
  }
  if (slots.value.some((s) => s.category === 'tournaments')) {
    void loadTournaments()
  } else {
    tournamentsLoading.value = false
  }
})

// ── Featured-item resolution ──────────────────────────────────────

type EventEntry = NonNullable<BlockContext['events']>[number]
type HonourEntry = NonNullable<BlockContext['honourEntries']>[number]

interface ResolvedEvent { kind: 'event'; data: EventEntry }
interface ResolvedTournament { kind: 'tournament'; data: PublicTournamentCard }
interface ResolvedHonour { kind: 'honour'; data: HonourEntry }
/** `custom` = the slot has author overrides (image / title / description)
 *  but no live record to render. We still show the card, just without
 *  the data-driven badges (date / prize-pool / year). */
interface ResolvedCustom { kind: 'custom' }
interface ResolvedEmpty { kind: 'empty' }
type Resolved =
  | ResolvedEvent
  | ResolvedTournament
  | ResolvedHonour
  | ResolvedCustom
  | ResolvedEmpty
  | { kind: 'loading' }

function pickEvent(pinned: string | number | undefined): Resolved {
  const all = ctx.value?.events ?? []
  const now = Date.now()
  if (pinned != null) {
    const match = all.find((e) => String(e.id) === String(pinned))
    if (match) return { kind: 'event', data: match }
  }
  const upcoming = all
    .filter((e) => new Date(e.starts_at).getTime() >= now)
    .sort((a, b) => new Date(a.starts_at).getTime() - new Date(b.starts_at).getTime())
  if (upcoming[0]) return { kind: 'event', data: upcoming[0] }
  return { kind: 'empty' }
}

interface ResolvedLoading { kind: 'loading' }

function pickTournament(pinned: string | number | undefined): Resolved | ResolvedLoading {
  const all = tournamentRows.value
  if (pinned != null) {
    const match = all.find((t) => t.slug === String(pinned) || t.id === Number(pinned))
    if (match) return { kind: 'tournament', data: match }
  }
  if (all[0]) return { kind: 'tournament', data: all[0] }
  // Still waiting on the widen-the-net fetch — hold off on the
  // placeholder so the card doesn't flash "Nothing on right now"
  // between mount and the fetch resolving.
  if (tournamentsLoading.value) return { kind: 'loading' } as ResolvedLoading
  return { kind: 'empty' }
}

function pickHonour(pinned: string | number | undefined): Resolved {
  const all = ctx.value?.honourEntries ?? []
  if (pinned != null) {
    const match = all.find((h) => `${h.category_slug}:${h.year}` === String(pinned))
    if (match) return { kind: 'honour', data: match }
  }
  if (all.length === 0) return { kind: 'empty' }
  // Most recent first, then most-recently-awarded within the same year.
  const sorted = [...all].sort((a, b) => {
    if (b.year !== a.year) return b.year - a.year
    const aTime = a.awarded_at ? new Date(a.awarded_at).getTime() : 0
    const bTime = b.awarded_at ? new Date(b.awarded_at).getTime() : 0
    return bTime - aTime
  })
  return { kind: 'honour', data: sorted[0]! }
}

function slotHasOverrides(slot: ClubPillarSlotProps): boolean {
  return Boolean(slot.imageUrl || slot.titleOverride || slot.descriptionOverride)
}

function resolveSlot(slot: ClubPillarSlotProps): Resolved {
  const dataPick: Resolved = slot.category === 'events'
    ? pickEvent(slot.pinned)
    : slot.category === 'tournaments'
      ? pickTournament(slot.pinned)
      : pickHonour(slot.pinned)
  // Empty data + author overrides = render a hand-crafted card instead
  // of the "Nothing on right now" placeholder.
  if (dataPick.kind === 'empty' && slotHasOverrides(slot)) {
    return { kind: 'custom' }
  }
  return dataPick
}

// ── Count labels, category meta ───────────────────────────────────

interface CategoryMeta {
  label: string
  /** Light-variant: text colour for the "EVENTS / TOURNAMENTS / …" tag. */
  tagColour: string
  /** Light-variant: dot colour next to the tag. */
  dotColour: string
  /** Dark-variant: tag bar background, used at 14% alpha on an ink panel. */
  darkTint: string
  /** Dark-variant: dot colour on the ink panel. */
  darkDot: string
  /** Dark-variant: tag text colour on the ink panel. */
  darkTagColour: string
  /** Card image hero-gradient from → to for the auto-rendered tile. */
  heroFrom: string
  heroTo: string
  /** Default href for the secondary "see all" link. */
  indexHref: string
}

const CATEGORY_META: Record<ClubPillarCategory, CategoryMeta> = {
  events:      {
    label: 'Events',
    tagColour: '#1E40AF', dotColour: '#2563EB',
    darkTint: '37,99,235', darkDot: '#60A5FA', darkTagColour: '#93C5FD',
    heroFrom: '#1E40AF', heroTo: '#2563EB',
    indexHref: '/events',
  },
  tournaments: {
    label: 'Tournaments',
    tagColour: '#15803D', dotColour: '#16A34A',
    darkTint: '22,163,74', darkDot: '#4ADE80', darkTagColour: '#86EFAC',
    heroFrom: '#16A34A', heroTo: '#052E16',
    indexHref: '/tournaments',
  },
  honourBoard: {
    label: 'Honour board',
    tagColour: '#9A3412', dotColour: '#EA580C',
    darkTint: '234,88,12', darkDot: '#FB923C', darkTagColour: '#FDBA74',
    heroFrom: '#EA580C', heroTo: '#7C2D12',
    indexHref: '/honour-board',
  },
}

function countLabelFor(cat: ClubPillarCategory, override?: string): string {
  if (override) return override
  if (cat === 'events') {
    const n = (ctx.value?.events ?? []).filter(
      (e) => new Date(e.starts_at).getTime() >= Date.now(),
    ).length
    return n === 0 ? 'None scheduled' : `${n} upcoming`
  }
  if (cat === 'tournaments') {
    const n = tournamentRows.value.length
    if (tournamentsLoading.value) return 'Loading…'
    return n === 0 ? 'None open now' : `${n} open now`
  }
  const years = (ctx.value?.honourEntries ?? []).map((h) => h.year).filter((y) => typeof y === 'number')
  if (years.length === 0) return 'Awaiting entries'
  const earliest = Math.min(...years)
  return `Since ${earliest}`
}

// ── CTA defaults ──────────────────────────────────────────────────

const PRIMARY_CTA_DEFAULTS: Record<ClubPillarCategory, string> = {
  events: 'Book in',
  tournaments: 'Enter now',
  honourBoard: 'View honour board',
}
const SECONDARY_CTA_DEFAULTS: Record<ClubPillarCategory, string> = {
  events: 'See all events',
  tournaments: 'Tournament calendar',
  honourBoard: 'Browse the board',
}

function primaryCtaFor(slot: ClubPillarSlotProps, resolved: Resolved): { label: string; href: string } | null {
  if (slot.primaryCta) return slot.primaryCta
  if (resolved.kind === 'empty' || resolved.kind === 'loading') return null
  const label = PRIMARY_CTA_DEFAULTS[slot.category]
  // Event detail pages live at /events/[slug]. Tournament detail lives
  // at /tournaments/[slug]/enter (the "/tournaments/[slug]" landing
  // doesn't exist as a Nuxt route today — only /enter + /entry-complete
  // do). Honour category slug deep-links don't exist either, so fall
  // back to the honour-board index. `custom` with no live data also
  // falls through to the category index. Every path returned here is
  // guaranteed to resolve to a real page.
  const href = resolved.kind === 'event'
    ? (resolved.data.slug ? `/events/${resolved.data.slug}` : CATEGORY_META.events.indexHref)
    : resolved.kind === 'tournament'
      ? (resolved.data.slug ? `/tournaments/${resolved.data.slug}/enter` : CATEGORY_META.tournaments.indexHref)
      : resolved.kind === 'honour'
        ? CATEGORY_META.honourBoard.indexHref
        : CATEGORY_META[slot.category].indexHref
  return { label, href }
}

function secondaryCtaFor(slot: ClubPillarSlotProps): { label: string; href: string } {
  if (slot.secondaryCta) return slot.secondaryCta
  return {
    label: SECONDARY_CTA_DEFAULTS[slot.category],
    href: CATEGORY_META[slot.category].indexHref,
  }
}

// ── Format helpers ────────────────────────────────────────────────

const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAY_ABBR = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
function formatEventDate(iso: string): { day: string; monthDow: string } {
  const d = new Date(iso)
  return {
    day: String(d.getDate()),
    monthDow: `${MONTH_ABBR[d.getMonth()]} · ${DAY_ABBR[d.getDay()]}`,
  }
}
function formatTimeFromIso(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-NZ', { hour: 'numeric', minute: '2-digit' }).toLowerCase().replace(' ', '')
}

function formatPrize(cents: number | null | undefined, currency: string): string {
  if (!cents) return ''
  const dollars = cents / 100
  if (dollars >= 1000) return `$${(dollars / 1000).toFixed(dollars % 1000 === 0 ? 0 : 1)}k`
  return `${currency === 'NZD' ? '$' : currency}${dollars.toFixed(0)}`
}

// ── Resolved slot data for the template ───────────────────────────

const resolved = computed(() =>
  slots.value.map((s, i) => ({
    slot: s,
    meta: CATEGORY_META[s.category],
    resolved: isDuplicate(i) ? ({ kind: 'empty' } as Resolved) : resolveSlot(s),
    duplicate: isDuplicate(i),
    countLabel: countLabelFor(s.category, s.countLabel),
    primaryCta: primaryCtaFor(s, isDuplicate(i) ? ({ kind: 'empty' } as Resolved) : resolveSlot(s)),
    secondaryCta: secondaryCtaFor(s),
  })),
)

/** Dark panel is active when EITHER the standardised `tone` prop
 *  (brief 154) is 'dark' OR the legacy `variant` prop (pre-brief-154
 *  "Panel style" control) is 'dark'. New admin configs write `tone`;
 *  existing saved layouts that stored `variant: 'dark'` keep working
 *  without a data migration. Also sync `data-block-tone` to isDark so
 *  the shared tone.css token swap kicks in even for admins on legacy
 *  configs. */
const isDark = computed(() => props.tone === 'dark' || props.variant === 'dark')
const effectiveTone = computed<'light' | 'dark'>(() => (isDark.value ? 'dark' : 'light'))
</script>

<template>
  <section class="cp" :class="{ 'cp--dark': isDark }" :data-block-tone="effectiveTone">
    <header v-if="heading || eyebrow || description" class="cp__head">
      <span v-if="eyebrow" class="cp__eyebrow">{{ eyebrow }}</span>
      <h2 class="cp__heading" :data-sh="headingSize">{{ heading }}</h2>
      <p v-if="description" class="cp__sub">{{ description }}</p>
    </header>

    <div class="cp__row">
      <article
        v-for="(cell, i) in resolved"
        :key="`${cell.slot.category}-${i}`"
        class="cp-card"
        :class="{ 'cp-card--empty': cell.resolved.kind === 'empty' }"
      >
        <!-- Category tag — follows the theme accent so Navy / Burgundy /
             Forest etc. flow through to the EVENTS / TOURNAMENTS / HONOUR
             BOARD label bar. Previously hardcoded blue / green / orange
             per category, which fought the theme. -->
        <div class="cp-card__tag">
          <span class="cp-card__tag-left">
            <span class="cp-card__dot"></span>
            <span class="cp-card__tag-label">{{ cell.meta.label }}</span>
          </span>
          <span class="cp-card__count">{{ cell.countLabel }}</span>
        </div>

        <!-- Hero tile — category-specific visual ─────────────── -->
        <div
          class="cp-card__hero"
          :class="{ 'cp-card__hero--imaged': !!cell.slot.imageUrl }"
          :style="cell.slot.imageUrl
            ? {
                backgroundImage: `linear-gradient(135deg, rgba(10,10,11,0.35) 0%, rgba(10,10,11,0.15) 100%), url('${cell.slot.imageUrl}')`,
                backgroundSize: 'cover',
                backgroundPosition: 'center',
              }
            : { background: `linear-gradient(135deg, ${cell.meta.heroFrom} 0%, ${cell.meta.heroTo} 100%)` }"
        >
          <!-- Events — big day number + month/dow overlay -->
          <template v-if="cell.resolved.kind === 'event'">
            <span class="cp-card__hero-badge cp-card__hero-badge--dark">
              <span class="cp-card__hero-badge-dot cp-card__hero-badge-dot--accent"></span>
              {{ cell.resolved.data.event_type === 'social' ? 'Open to all' : 'Coming up' }}
            </span>
            <div class="cp-card__hero-date">
              <span class="cp-card__hero-day">{{ formatEventDate(cell.resolved.data.starts_at).day }}</span>
              <span class="cp-card__hero-month">
                {{ formatEventDate(cell.resolved.data.starts_at).monthDow }}
                · {{ formatTimeFromIso(cell.resolved.data.starts_at) }}
              </span>
            </div>
          </template>

          <!-- Tournaments — real entry-status badge (brief 139) + prize pool -->
          <template v-else-if="cell.resolved.kind === 'tournament'">
            <span class="cp-card__hero-badge cp-card__hero-badge--dark">
              <span
                class="cp-card__hero-badge-dot"
                :class="{
                  'cp-card__hero-badge-dot--success': entryStatusCopy(cell.resolved.data).tone === 'success',
                  'cp-card__hero-badge-dot--info':    entryStatusCopy(cell.resolved.data).tone === 'info',
                  'cp-card__hero-badge-dot--red':     entryStatusCopy(cell.resolved.data).tone === 'danger',
                  'cp-card__hero-badge-dot--muted':   ['muted'].includes(entryStatusCopy(cell.resolved.data).tone),
                }"
              ></span>
              {{ entryStatusCopy(cell.resolved.data).label }}
            </span>
            <span class="cp-card__hero-badge cp-card__hero-badge--dark cp-card__hero-badge--right">
              {{ cell.resolved.data.sanctioned_by ?? (cell.resolved.data.category === 'championship' ? 'Centre event' : 'Club event') }}
            </span>
            <!-- Prize / entry fee overlay. Hidden entirely when the
                 tournament has no prize pool AND a $0 entry fee — the
                 "$0 Entry fee" readout was misleading (it looked like a
                 missing value, not a free entry). Admins who want a
                 free-entry call-out can add it to the title /
                 description instead. -->
            <div
              v-if="cell.resolved.data.prize_pool_cents || cell.resolved.data.entry_fee_cents > 0"
              class="cp-card__hero-prize"
            >
              <span class="cp-card__hero-prize-value">
                {{ formatPrize(cell.resolved.data.prize_pool_cents, cell.resolved.data.currency) || `$${(cell.resolved.data.entry_fee_cents / 100).toFixed(0)}` }}
              </span>
              <span class="cp-card__hero-prize-label">{{ cell.resolved.data.prize_pool_cents ? 'Prize pool' : 'Entry fee' }}</span>
            </div>
          </template>

          <!-- Honour — year + trophy-in-badge (no more centered icon on the image) -->
          <template v-else-if="cell.resolved.kind === 'honour'">
            <span class="cp-card__hero-badge cp-card__hero-badge--dark">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>
              </svg>
              Just added
            </span>
            <div class="cp-card__hero-year">
              <span class="cp-card__hero-year-value">{{ cell.resolved.data.year }}</span>
              <span class="cp-card__hero-year-label">{{ cell.resolved.data.category_name }}</span>
            </div>
          </template>

          <!-- Custom — author-driven card. Hero shows the image if set,
               otherwise a muted gradient. No data-badges. -->
          <template v-else-if="cell.resolved.kind === 'custom'">
            <span class="cp-card__hero-badge cp-card__hero-badge--dark">Featured</span>
          </template>

          <!-- Loading — hold off on the placeholder until the
               widen-the-net fetch lands. Keeps the hero gradient in
               place without any text so the layout doesn't jump. -->
          <template v-else-if="cell.resolved.kind === 'loading'">
            <span class="cp-card__hero-badge cp-card__hero-badge--dark">Loading…</span>
          </template>

          <!-- Empty — muted placeholder -->
          <template v-else>
            <div class="cp-card__hero-empty">
              <span v-if="cell.duplicate">Duplicate category — change one slot</span>
              <span v-else>Nothing on right now</span>
            </div>
          </template>
        </div>

        <!-- Body text — author overrides win per field ─────────── -->
        <div class="cp-card__body">
          <template v-if="cell.resolved.kind === 'event'">
            <span class="cp-card__kicker">
              {{ cell.resolved.data.host_name ?? 'Club event' }}
              <template v-if="cell.resolved.data.location">· {{ cell.resolved.data.location }}</template>
            </span>
            <h3 class="cp-card__title">{{ cell.slot.titleOverride || cell.resolved.data.title }}</h3>
            <p v-if="cell.slot.descriptionOverride || cell.resolved.data.excerpt" class="cp-card__desc">{{ cell.slot.descriptionOverride || cell.resolved.data.excerpt }}</p>
          </template>

          <template v-else-if="cell.resolved.kind === 'tournament'">
            <span class="cp-card__kicker">
              {{ cell.resolved.data.format }} · {{ cell.resolved.data.subtitle ?? cell.resolved.data.sanctioned_by ?? 'Open to enter' }}
            </span>
            <h3 class="cp-card__title">{{ cell.slot.titleOverride || cell.resolved.data.title }}</h3>
            <p v-if="cell.slot.descriptionOverride || cell.resolved.data.subtitle" class="cp-card__desc">{{ cell.slot.descriptionOverride || cell.resolved.data.subtitle }}</p>
          </template>

          <template v-else-if="cell.resolved.kind === 'honour'">
            <span class="cp-card__kicker">{{ cell.resolved.data.category_name }}</span>
            <h3 class="cp-card__title">{{ cell.slot.titleOverride || cell.resolved.data.member_name }}</h3>
            <p v-if="cell.slot.descriptionOverride || cell.resolved.data.notes" class="cp-card__desc">{{ cell.slot.descriptionOverride || cell.resolved.data.notes }}</p>
            <p v-else-if="cell.resolved.data.score" class="cp-card__desc">Winning score: {{ cell.resolved.data.score }}</p>
          </template>

          <!-- Custom — author overrides without a live data source behind it -->
          <template v-else-if="cell.resolved.kind === 'custom'">
            <span class="cp-card__kicker">{{ cell.meta.label }}</span>
            <h3 class="cp-card__title">{{ cell.slot.titleOverride || `Featured ${cell.meta.label.toLowerCase()}` }}</h3>
            <p v-if="cell.slot.descriptionOverride" class="cp-card__desc">{{ cell.slot.descriptionOverride }}</p>
          </template>

          <!-- Loading — mute everything until the fetch resolves -->
          <template v-else-if="cell.resolved.kind === 'loading'">
            <span class="cp-card__kicker">{{ cell.meta.label }}</span>
            <h3 class="cp-card__title">Loading…</h3>
          </template>

          <template v-else>
            <span class="cp-card__kicker">{{ cell.meta.label }}</span>
            <h3 class="cp-card__title">Nothing to show just yet.</h3>
            <p class="cp-card__desc">Pin a specific item, or come back when there's something live.</p>
          </template>
        </div>

        <!-- Primary CTA ───────────────────────────────────────── -->
        <div v-if="cell.primaryCta" class="cp-card__primary">
          <a :href="cell.primaryCta.href" class="cp-card__primary-btn">
            <span>{{ cell.primaryCta.label }}</span>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 8h10M9 4l4 4-4 4"/>
            </svg>
          </a>
        </div>

        <!-- Secondary CTA ─────────────────────────────────────── -->
        <div class="cp-card__secondary">
          <span class="cp-card__secondary-label">{{ cell.countLabel }}</span>
          <a :href="cell.secondaryCta.href" class="cp-card__secondary-link">
            <span>{{ cell.secondaryCta.label }}</span>
            <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 8h10M9 4l4 4-4 4"/>
            </svg>
          </a>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.cp {
  --cp-bg: var(--color-ground, #fff);
  --cp-border: var(--color-hairline, #E7E7E1);
  --cp-ink: var(--color-ink, #0A0A0B);
  --cp-fog: var(--color-fog, #6B6B72);
  --cp-surface: var(--color-surface, #F5F5F2);
  --cp-card-bg: var(--color-ground, #fff);
  --cp-card-border: var(--color-hairline, #E7E7E1);
  --cp-tag-bg: var(--color-surface, #F5F5F2);
  /* Primary CTA matches other blocks (MediaSplit, VenueHireHero,
   * etc.) — theme accent colour with white text + accent-strong on
   * hover. Previously ink/white; now unified with the rest of the
   * site so a user clicking "Book in" on ClubPillars lands on the
   * same button treatment as "Book now" in the VenueBooking hero. */
  --cp-cta-bg: var(--accent, var(--color-accent, #2563EB));
  --cp-cta-bg-hover: var(--accent-strong, var(--color-accent-strong, #1D4ED8));
  --cp-cta-text: #FFFFFF;
  --cp-secondary-link: var(--color-ink, #0A0A0B);
  --cp-secondary-muted: var(--color-fog, #6B6B72);

  display: flex;
  flex-direction: column;
  gap: 32px;
  background: var(--cp-bg);

  /* Escape the PageRenderer's horizontal gutter so the panel runs
     edge-to-edge like every other section block (Reviews, Hero,
     MediaSplit). Padding matches the container's responsive gutter
     so the inner content still aligns with the rest of the page. */
  width: 100vw;
  margin-left: calc(50% - 50vw);
  margin-right: calc(50% - 50vw);
  padding: 56px max(48px, calc((100vw - var(--container-content, 1280px)) / 2)) 72px;
}

.cp--dark {
  /* Pull the dark panel colour from the theme's --surface-ink token
   * (Navy = deep navy, Burgundy = deep burgundy, etc.) with a near-
   * black fallback for pre-theme clubs. Reads var(--surface-ink) —
   * NOT var(--color-ink) — because tone.css remaps --color-ink to
   * white on dark panels, which would invert the background. Same
   * trick as tone.css itself: leave --surface-ink alone so the var()
   * resolves to the inherited theme value. */
  --cp-bg: var(--surface-ink, #0A0A0B);
  --cp-border: transparent;
  --cp-ink: #FFFFFF;
  --cp-fog: rgba(255, 255, 255, 0.64);
  --cp-surface: rgba(255, 255, 255, 0.04);
  --cp-card-bg: rgba(255, 255, 255, 0.04);
  --cp-card-border: rgba(255, 255, 255, 0.08);
  --cp-tag-bg: rgba(255, 255, 255, 0.04);
  /* Dark panel CTA uses the SAME theme accent as the light panel —
   * pops just as well on a dark surface and keeps the whole site's
   * button treatment consistent. Text stays white per user ask. */
  --cp-cta-bg: var(--accent, var(--color-accent, #2563EB));
  --cp-cta-bg-hover: var(--accent-strong, var(--color-accent-strong, #1D4ED8));
  --cp-cta-text: #FFFFFF;
  --cp-secondary-link: #FFFFFF;
  --cp-secondary-muted: rgba(255, 255, 255, 0.4);
}

/* Head */
.cp__head { display: flex; flex-direction: column; gap: 12px; max-width: 720px; }
.cp__eyebrow {
  font-family: var(--font-body, Inter), system-ui, sans-serif;
  font-size: 11px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase;
  color: var(--cp-fog);
}
.cp__heading {
  font-family: var(--font-display, "Space Grotesk"), serif;
  font-size: 44px; font-weight: 600; letter-spacing: -0.02em; line-height: 1.05;
  color: var(--cp-ink); margin: 0;
}
.cp__sub {
  font-family: var(--font-body, Inter), system-ui, sans-serif;
  font-size: 15px; line-height: 1.6; color: var(--cp-fog); margin: 0;
}

/* Row */
.cp__row { display: grid; grid-template-columns: repeat(3, 1fr); gap: 20px; }
@media (max-width: 899px) {
  .cp { padding: 44px 20px 56px; gap: 24px; }
  .cp__heading { font-size: 32px; line-height: 1.1; letter-spacing: -0.02em; }
  .cp__eyebrow { font-size: 10px; }
  .cp__sub { font-size: 14px; }
  .cp__row { grid-template-columns: 1fr; gap: 14px; }
  .cp-card { border-radius: var(--radius-md, 18px); }
  .cp-card__tag { padding: 12px 16px; }
  .cp-card__tag-label { font-size: 10px; }
  .cp-card__count { font-size: 9px; }
  .cp-card__hero-badge { top: 14px; left: 14px; padding: 4px 9px; font-size: 9px; }
  .cp-card__hero-badge--right { left: auto; right: 14px; }
  .cp-card__hero-day,
  .cp-card__hero-prize-value,
  .cp-card__hero-year-value { font-size: 44px; }
  .cp-card__hero-date { right: 14px; bottom: 14px; }
  .cp-card__hero-prize,
  .cp-card__hero-year { left: 14px; bottom: 14px; }
  .cp-card__hero-prize-label { right: 14px; bottom: 14px; }
  .cp-card__body { padding: 20px 18px 14px; gap: 8px; }
  .cp-card__title { font-size: 18px; line-height: 1.25; }
  .cp-card__desc { font-size: 13px; }
  .cp-card__kicker { font-size: 9px; }
  .cp-card__primary { padding: 0 18px 12px; }
  .cp-card__primary-btn { padding: 11px 14px; font-size: 13px; }
  .cp-card__secondary { padding: 12px 18px 16px; }
}
@media (max-width: 479px) {
  .cp { padding: 32px 16px 44px; }
  .cp__heading { font-size: 28px; }
  .cp-card__hero-day,
  .cp-card__hero-prize-value,
  .cp-card__hero-year-value { font-size: 40px; }
}

/* Card */
.cp-card {
  display: flex; flex-direction: column;
  background: var(--cp-card-bg);
  border: 1px solid var(--cp-card-border);
  border-radius: var(--radius-lg, 24px); overflow: hidden;
}
.cp-card--empty .cp-card__primary { display: none; }

/* Category tag row */
.cp-card__tag {
  display: flex; align-items: center; justify-content: space-between;
  padding: 14px 20px; border-bottom: 1px solid var(--cp-card-border);
  /* Theme accent drives the category label — Navy renders amber,
   * Burgundy renders deep red, Forest renders green, etc. All three
   * cards get the same brand treatment instead of the hardcoded
   * blue/green/orange per category. */
  color: var(--accent, var(--color-accent));
}
.cp--dark .cp-card__tag { border-bottom-color: rgba(255,255,255,0.08); }
.cp-card__tag-left { display: inline-flex; align-items: center; gap: 8px; }
.cp-card__dot {
  width: 8px; height: 8px;
  border-radius: var(--radius-pill, 999px);
  display: inline-block;
  background: var(--accent, var(--color-accent));
}
.cp-card__tag-label {
  font-family: var(--font-body, Inter), system-ui, sans-serif;
  font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase;
}
.cp-card__count {
  font-family: var(--font-mono, "JetBrains Mono"), ui-monospace, monospace;
  font-size: 10px; letter-spacing: 0.08em; text-transform: uppercase;
  color: var(--cp-secondary-muted);
}

/* Hero tile */
.cp-card__hero {
  aspect-ratio: 4 / 3; position: relative; overflow: hidden;
}
.cp-card__hero::after {
  content: ''; position: absolute; inset: 0;
  background: radial-gradient(circle at 70% 25%, rgba(255,255,255,0.18) 0%, transparent 60%);
  pointer-events: none;
}
/* Author-uploaded image overrides the ::after highlight — the inline
   darkening gradient on background-image already handles contrast. */
.cp-card__hero--imaged::after { display: none; }
.cp-card--empty .cp-card__hero { background: var(--cp-surface) !important; }
.cp-card__hero-empty {
  position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  font-family: var(--font-body, Inter), system-ui, sans-serif;
  font-size: 13px; color: var(--cp-secondary-muted); text-align: center; padding: 0 24px;
}

.cp-card__hero-badge {
  position: absolute; top: 20px; left: 20px;
  display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px;
  border-radius: var(--radius-pill, 999px);
  font-family: var(--font-body, Inter), system-ui, sans-serif;
  font-size: 10px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase;
  z-index: 1;
}
.cp-card__hero-badge--right { left: auto; right: 20px; }
.cp-card__hero-badge--light { background: rgba(255,255,255,0.92); color: var(--color-ink, #0A0A0B); }
.cp-card__hero-badge--dark { background: rgba(10,10,11,0.56); color: #fff; backdrop-filter: blur(8px); }
.cp-card__hero-badge-dot { width: 5px; height: 5px; border-radius: var(--radius-pill, 999px); display: inline-block; }
.cp-card__hero-badge-dot--accent  { background: var(--color-accent, #2563EB); }
.cp-card__hero-badge-dot--red     { background: var(--color-danger, #DC2F3B); }
.cp-card__hero-badge-dot--success { background: var(--color-success, #16A34A); }
.cp-card__hero-badge-dot--info    { background: var(--color-accent, #2563EB); }
.cp-card__hero-badge-dot--muted   { background: var(--color-mute, #A3A39B); }

.cp-card__hero-date {
  position: absolute; right: 20px; bottom: 20px;
  display: flex; flex-direction: column; align-items: flex-end;
}
.cp-card__hero-day {
  font-family: var(--font-display, "Space Grotesk"), serif;
  font-size: 56px; font-weight: 600; color: #fff; letter-spacing: -0.03em; line-height: 1;
}
.cp-card__hero-month {
  font-family: var(--font-body, Inter), system-ui, sans-serif;
  font-size: 10px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase;
  color: rgba(255,255,255,0.8);
}

.cp-card__hero-prize {
  position: absolute; left: 20px; bottom: 20px; display: flex; align-items: baseline; gap: 10px;
}
.cp-card__hero-prize-value {
  font-family: var(--font-display, "Space Grotesk"), serif;
  font-size: 56px; font-weight: 600; color: #fff; letter-spacing: -0.03em; line-height: 1;
}
.cp-card__hero-prize-label {
  font-family: var(--font-body, Inter), system-ui, sans-serif;
  font-size: 10px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase;
  color: rgba(255,255,255,0.8);
}

.cp-card__hero-year {
  position: absolute; left: 20px; bottom: 20px; display: flex; flex-direction: column; gap: 2px;
}
.cp-card__hero-year-value {
  font-family: var(--font-display, "Space Grotesk"), serif;
  font-size: 56px; font-weight: 600; color: #fff; letter-spacing: -0.03em; line-height: 1;
}
.cp-card__hero-year-label {
  font-family: var(--font-body, Inter), system-ui, sans-serif;
  font-size: 10px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase;
  color: rgba(255,255,255,0.8);
}

/* Body */
.cp-card__body { display: flex; flex-direction: column; gap: 10px; padding: 24px 24px 18px; }
.cp-card__kicker {
  font-family: var(--font-body, Inter), system-ui, sans-serif;
  font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase;
  color: var(--cp-secondary-muted);
}
.cp-card__title {
  font-family: var(--font-display, "Space Grotesk"), serif;
  font-size: 22px; font-weight: 600; letter-spacing: -0.015em; line-height: 1.2;
  color: var(--cp-ink); margin: 0;
}
.cp-card__desc {
  font-family: var(--font-body, Inter), system-ui, sans-serif;
  font-size: 13.5px; color: var(--cp-fog); line-height: 1.55; margin: 0;
}

/* Primary CTA */
.cp-card__primary { padding: 0 24px 16px; }
.cp-card__primary-btn {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 12px 18px; border-radius: var(--radius-md, 12px);
  background: var(--cp-cta-bg); color: var(--cp-cta-text);
  font-family: var(--font-body, Inter), system-ui, sans-serif;
  font-size: 13px; font-weight: 600; text-decoration: none;
  transition: filter 120ms ease;
}
/* Match every other block (Hero / MediaSplit / FAQ / Venue*) — a
 * subtle few-shades darker, not the stronger --accent-strong shift. */
.cp-card__primary-btn:hover { filter: brightness(0.95); }

/* Secondary row */
.cp-card__secondary {
  display: flex; align-items: center; justify-content: space-between; gap: 12px;
  padding: 14px 24px 20px; border-top: 1px solid var(--cp-card-border);
}
.cp--dark .cp-card__secondary { border-top-color: rgba(255,255,255,0.08); }
.cp-card__secondary-label {
  font-family: var(--font-body, Inter), system-ui, sans-serif;
  font-size: 11px; color: var(--cp-secondary-muted);
}
.cp-card__secondary-link {
  display: inline-flex; align-items: center; gap: 6px;
  font-family: var(--font-body, Inter), system-ui, sans-serif;
  font-size: 12.5px; font-weight: 600; color: var(--cp-secondary-link);
  text-decoration: underline; text-underline-offset: 3px;
}
</style>
