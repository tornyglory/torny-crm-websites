<script setup lang="ts">
/**
 * Upcoming Tournaments · List — compact strip for a club homepage.
 *
 * Paper: "Upcoming Tournaments · List block". Editorial title + subtitle,
 * "View all" pill, then N stacked rows with a big color-tinted date tile
 * on the left, meta + description in the middle, and a progress bar +
 * Enter CTA on the right.
 *
 * Reads brief 47's `/public/tournaments` sorted by `entries_close_asc`,
 * scoped to the current club via `BlockContext.clubSlug`.
 */
import { computed, inject, isRef, onMounted, ref, watch, type Ref } from 'vue'
import {
  tournaments,
  type PublicTournamentCard,
  type PublicTournamentsListResponse,
} from '@torny/api-client'
import Skeleton from '../components/Skeleton.vue'
import {
  BLOCK_CONTEXT_KEY,
  type BlockContext,
  type UpcomingTournamentsListProps,
} from '../types'
import {
  entriesOpen,
  entryStatus,
  entryStatusCopy,
  type EntryStatus,
} from '../utils/tournamentStatus'

const props = withDefaults(defineProps<UpcomingTournamentsListProps>(), {
  eyebrow: '',
  heading: 'Grab your spot.',
  description: '',
  limit: 3,
  ctaLabel: 'View all tournaments',
  ctaHref: '/tournaments',
  scope: 'club',
})

const ctxRef = inject<Ref<BlockContext> | BlockContext | null>(BLOCK_CONTEXT_KEY, null)
const ctx = computed<BlockContext | null>(() => {
  if (!ctxRef) return null
  return isRef(ctxRef) ? ctxRef.value : ctxRef
})
// Brief 110 — tournaments.publicList is a global SAM-stack call;
// the client-side `t.club.slug` filter compares against whatever
// shape the response carries, which is historically subdomain.
// Prefer `clubSubdomain` for the comparison (falls back to `clubSlug`).
const clubSlug = computed<string | null>(
  () => ctx.value?.clubSubdomain ?? ctx.value?.clubSlug ?? null,
)
const brand = computed(() => ctx.value?.brandPrimary ?? '#16A34A')

const needsSlug = computed(() => props.scope === 'club' && !clubSlug.value)

const results = ref<PublicTournamentCard[]>([])
const loading = ref(true)

async function load() {
  if (needsSlug.value) {
    results.value = []
    loading.value = false
    return
  }
  loading.value = true
  try {
    // Two-tier fetch to avoid the "No open tournaments" dead-end state
    // when a club has tournaments on the calendar but none are actively
    // taking entries right now (common for clubs with annual flagship
    // events, pennant seasons, etc.).
    //
    //   1. Prefer tournaments with open entries, sorted by soonest to
    //      close — these are the most actionable ("enter before X").
    //   2. If that returns zero (for this club if scoped, or globally
    //      if network), widen to any status and sort by nearest start.
    //      Still better than an empty state; cards can show "Entries
    //      coming soon" / "Starts in N days" status copy.
    let list: PublicTournamentsListResponse['tournaments'] = []
    const openRes = await tournaments.publicList({
      open_only: true,
      limit: 20,
      sort: 'entries_close_asc',
    })
    list = openRes.tournaments
    if (props.scope === 'club' && clubSlug.value) {
      list = list.filter((t) => t.club.slug === clubSlug.value)
    }
    if (list.length === 0) {
      const widenedRes = await tournaments.publicList({
        open_only: false,
        limit: 20,
        sort: 'starts_asc',
      })
      list = widenedRes.tournaments
      if (props.scope === 'club' && clubSlug.value) {
        list = list.filter((t) => t.club.slug === clubSlug.value)
      }
      // Drop tournaments that have already started — "upcoming" shouldn't
      // feature anything running or finished.
      const nowIso = new Date().toISOString()
      list = list.filter((t) => !t.starts_at || t.starts_at >= nowIso)
    }
    results.value = list.slice(0, props.limit)
  } catch {
    results.value = []
  } finally {
    loading.value = false
  }
}

onMounted(load)
watch(clubSlug, load)

// ── Helpers ────────────────────────────────────────────────────

function formatMoney(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-NZ', { maximumFractionDigits: 0 })}`
}
function splitDate(iso: string | null): { weekday: string; day: string; month: string } {
  if (!iso) return { weekday: '', day: 'TBC', month: '' }
  const d = new Date(iso)
  return {
    weekday: d.toLocaleDateString('en-NZ', { weekday: 'short' }).toUpperCase(),
    day: String(d.getDate()),
    month: d.toLocaleDateString('en-NZ', { month: 'short' }).toUpperCase(),
  }
}
function timeOf(iso: string | null): string {
  if (!iso) return 'TBC'
  return new Date(iso).toLocaleTimeString('en-NZ', { hour: 'numeric', minute: '2-digit' })
}
/** Row visuals — brief 139. Chip label + tone come from the shared
 *  entryStatus helper; "closes soon" urgency is layered on top only
 *  when the tournament is actually taking entries. */
function rowChip(t: PublicTournamentCard): { tone: 'mint' | 'tangerine' | 'violet' | 'fog'; label: string; tint: string } {
  const status = entryStatus(t)
  if (status === 'taking_entries' && t.entries_close_at) {
    const daysLeft = Math.round((new Date(t.entries_close_at).getTime() - Date.now()) / 86400_000)
    if (daysLeft <= 1) return { tone: 'tangerine', label: daysLeft === 0 ? 'Closes today' : 'Closes tomorrow', tint: 'rgba(234,88,12,0.08)' }
    if (daysLeft <= 5) return { tone: 'tangerine', label: `Closes in ${daysLeft} days`, tint: 'rgba(234,88,12,0.08)' }
    return { tone: 'mint', label: entryStatusCopy(t).label, tint: 'rgba(22,163,74,0.08)' }
  }
  const copy = entryStatusCopy(t)
  const tone: 'violet' | 'fog' | 'tangerine' = status === 'coming_soon' || status === 'in_progress'
    ? 'violet'
    : status === 'cancelled'
      ? 'tangerine'
      : 'fog'
  const tint = tone === 'violet'
    ? 'rgba(124,58,237,0.08)'
    : tone === 'tangerine'
      ? 'rgba(234,88,12,0.08)'
      : 'rgba(107,107,114,0.08)'
  return { tone, label: copy.label, tint }
}
function capacityPct(t: PublicTournamentCard): number {
  if (t.entry_cap <= 0) return 0
  const confirmed = t.stats?.confirmed_count ?? 0
  return Math.min(100, Math.round((confirmed / t.entry_cap) * 100))
}
function href(t: PublicTournamentCard): string {
  return `/tournaments/${t.slug}/enter`
}
</script>

<template>
  <section class="ut-list" :data-block-tone="tone">
    <div class="ut-list__inner">
      <header class="ut-list__head">
        <div class="ut-list__head-copy">
          <div class="ut-list__eyebrow">
            <span class="ut-list__eyebrow-dot"></span>
            <template v-if="eyebrow">{{ eyebrow }}</template>
            <template v-else>{{ results.length }} upcoming</template>
          </div>
          <h2 class="ut-list__heading" :data-sh="headingSize">{{ heading }}</h2>
          <p v-if="description" class="ut-list__desc">{{ description }}</p>
        </div>
        <a v-if="ctaLabel && ctaHref" :href="ctaHref" class="ut-list__cta">
          {{ ctaLabel }}
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2 6H10M10 6L7 3M10 6L7 9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </a>
      </header>

      <div v-if="needsSlug" class="ut-list__stub">
        Tournaments will render here when this page is live on the site.
      </div>
      <div v-else-if="loading" class="ut-list__body">
        <Skeleton v-for="i in limit" :key="i" height="130px" style="border-radius: var(--radius-lg, 20px);" />
      </div>
      <div v-else-if="results.length === 0" class="ut-list__stub">
        No open tournaments right now — check back closer to the season.
      </div>
      <div v-else class="ut-list__body">
        <a v-for="t in results" :key="t.id" :href="href(t)" class="ut-list__row">
          <div class="ut-list__date" :class="`ut-list__date--${rowChip(t).tone}`" :style="{ backgroundColor: rowChip(t).tint }">
            <div class="ut-list__date-weekday">{{ splitDate(t.starts_at).weekday }}</div>
            <div class="ut-list__date-day">{{ splitDate(t.starts_at).day }}</div>
            <div class="ut-list__date-month">{{ splitDate(t.starts_at).month }}</div>
          </div>
          <div class="ut-list__body-col">
            <div class="ut-list__row-meta">
              <span class="ut-list__row-pill" :class="`ut-list__row-pill--${rowChip(t).tone}`">{{ rowChip(t).label }}</span>
              <span class="ut-list__row-eyebrow">{{ t.format.toUpperCase() }} · {{ t.category.toUpperCase() }} · {{ formatMoney(t.entry_fee_cents) }}</span>
            </div>
            <div class="ut-list__row-title">{{ t.title }}</div>
            <div class="ut-list__row-sub">
              <template v-if="t.subtitle">{{ t.subtitle }}</template>
              <template v-else-if="t.prize_pool_cents">{{ formatMoney(t.prize_pool_cents) }} prize pool<template v-if="t.sanctioned_by"> · Sanctioned by {{ t.sanctioned_by }}</template></template>
              <template v-else>{{ timeOf(t.starts_at) }}<template v-if="t.club.suburb"> · {{ t.club.suburb }}</template></template>
            </div>
          </div>
          <div class="ut-list__stats">
            <div class="ut-list__stats-numbers">
              <span class="ut-list__stats-val">{{ t.stats?.confirmed_count ?? 0 }} <span class="ut-list__stats-cap">/ {{ t.entry_cap }}</span></span>
              <span class="ut-list__stats-label" :class="{ 'is-warn': rowChip(t).tone === 'tangerine' }">{{ rowChip(t).tone === 'tangerine' ? `${t.stats?.spots_remaining ?? 0} spots left` : 'Teams entered' }}</span>
            </div>
            <div class="ut-list__progress">
              <div class="ut-list__progress-fill" :class="`ut-list__progress-fill--${rowChip(t).tone}`" :style="{ width: `${capacityPct(t)}%` }"></div>
            </div>
            <!-- Brief 139 — only live when entriesOpen; otherwise the
                 row still clicks through to the detail/entry page
                 but doesn't promise an entry affordance. -->
            <span v-if="entriesOpen(t)" class="ut-list__row-enter">Enter team →</span>
            <span v-else class="ut-list__row-enter ut-list__row-enter--muted">View details →</span>
          </div>
        </a>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* Full-bleed escape — matches FaqAccordionBlock / HeroBlock so the
 * block paints its background edge-to-edge instead of sitting inside
 * the PageRenderer gutter. Inner wrapper keeps the 1240px content
 * column centered. */
.ut-list {
  width: 100vw;
  margin-left: calc(50% - 50vw);
  margin-right: calc(50% - 50vw);
  padding: 80px max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
  box-sizing: border-box;
  background: var(--surface-page);
  color: var(--text-primary);
}
/* The outer already pads to match the PageRenderer container
 * (1280px via --container-content). Letting the inner fill 100%
 * means the content column matches every other block's width —
 * previously the extra `max-width: 1240px` pinched it 40px
 * narrower than the siblings. */
.ut-list__inner { width: 100%; box-sizing: border-box; display: flex; flex-direction: column; gap: 32px; }

.ut-list__head { display: flex; align-items: flex-end; justify-content: space-between; gap: 40px; }
.ut-list__head-copy { max-width: 540px; }
.ut-list__eyebrow { display: inline-flex; align-items: center; gap: 8px; font-family: var(--font-mono); font-size: 11px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--accent); font-weight: 600; margin-bottom: 12px; }
.ut-list__eyebrow-dot { width: 6px; height: 6px; border-radius: var(--radius-pill, 999px); background: var(--accent); }
.ut-list__heading { font-family: var(--font-display); font-weight: var(--weight-semibold, 600); font-size: clamp(36px, 5vw, 48px); letter-spacing: -0.03em; line-height: 100%; margin: 0 0 10px; color: var(--text-primary); }
.ut-list__desc { font-family: var(--font-body); font-size: 15px; color: var(--text-muted); line-height: 150%; margin: 0; }
.ut-list__cta { display: inline-flex; align-items: center; gap: 8px; padding: 12px 20px; background: var(--surface-page); border: 1px solid var(--border); border-radius: var(--radius-pill, 999px); font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--text-primary); text-decoration: none; }
.ut-list__cta:hover { background: var(--surface-ink); color: var(--surface-page); border-color: var(--text-primary); }

.ut-list__stub { padding: 48px 32px; border: 1px dashed var(--border); border-radius: var(--radius-md, 16px); text-align: center; font-family: var(--font-body); color: var(--text-muted); }

.ut-list__body { background: var(--surface-page); border: 1px solid var(--border); border-radius: var(--radius-lg, 20px); overflow: hidden; }
.ut-list__row { display: flex; align-items: center; gap: 24px; padding: 24px 28px; text-decoration: none; color: inherit; border-bottom: 1px solid var(--border); transition: background-color 0.15s ease; }
.ut-list__row:last-child { border-bottom: 0; }
.ut-list__row:hover { background: #FAFAF7; }

.ut-list__date { width: 88px; padding: 12px 8px; border-radius: var(--radius-md, 12px); text-align: center; flex-shrink: 0; }
.ut-list__date-weekday, .ut-list__date-month { font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.14em; font-weight: 700; }
.ut-list__date-day { font-family: var(--font-display); font-weight: 700; font-size: 32px; letter-spacing: -0.03em; line-height: 100%; margin: 2px 0; }
.ut-list__date--mint, .ut-list__date--mint .ut-list__date-weekday, .ut-list__date--mint .ut-list__date-day, .ut-list__date--mint .ut-list__date-month { color: #16A34A; }
.ut-list__date--tangerine, .ut-list__date--tangerine .ut-list__date-weekday, .ut-list__date--tangerine .ut-list__date-day, .ut-list__date--tangerine .ut-list__date-month { color: #EA580C; }
.ut-list__date--violet, .ut-list__date--violet .ut-list__date-weekday, .ut-list__date--violet .ut-list__date-day, .ut-list__date--violet .ut-list__date-month { color: #7C3AED; }
.ut-list__date--fog, .ut-list__date--fog .ut-list__date-weekday, .ut-list__date--fog .ut-list__date-day, .ut-list__date--fog .ut-list__date-month { color: var(--text-muted); }

.ut-list__body-col { flex: 1; min-width: 0; }
.ut-list__row-meta { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; flex-wrap: wrap; }
.ut-list__row-pill { padding: 3px 8px; border-radius: var(--radius-pill, 999px); font-family: var(--font-mono); font-size: 9px; letter-spacing: 0.14em; font-weight: 600; }
.ut-list__row-pill--mint { background: rgba(22,163,74,0.12); color: #16A34A; }
.ut-list__row-pill--tangerine { background: rgba(234,88,12,0.12); color: #EA580C; }
.ut-list__row-pill--violet { background: rgba(124,58,237,0.12); color: #7C3AED; }
.ut-list__row-pill--fog { background: rgba(107,107,114,0.12); color: var(--text-muted); }
.ut-list__row-eyebrow { font-family: var(--font-mono); font-size: 10px; color: var(--text-muted); letter-spacing: 0.14em; font-weight: 600; }
.ut-list__row-title { font-family: var(--font-display); font-weight: 700; font-size: 24px; color: var(--text-primary); letter-spacing: -0.02em; line-height: 105%; margin-bottom: 6px; }
.ut-list__row-sub { font-family: var(--font-body); font-size: 12px; color: var(--text-muted); }

.ut-list__stats { width: 200px; display: flex; flex-direction: column; align-items: flex-end; gap: 8px; flex-shrink: 0; }
.ut-list__stats-numbers { text-align: right; }
.ut-list__stats-val { font-family: var(--font-display); font-weight: 700; font-size: 24px; color: var(--text-primary); letter-spacing: -0.02em; line-height: 100%; }
.ut-list__stats-cap { font-family: var(--font-body); font-size: 12px; color: var(--text-muted); font-weight: 500; }
.ut-list__stats-label { display: block; font-family: var(--font-mono); font-size: 9px; color: var(--text-muted); letter-spacing: 0.14em; font-weight: 600; margin-top: 4px; text-transform: uppercase; }
.ut-list__stats-label.is-warn { color: #EA580C; }

.ut-list__progress { width: 100%; height: 3px; background: var(--surface-raised); border-radius: var(--radius-pill, 999px); overflow: hidden; }
.ut-list__progress-fill { height: 100%; }
.ut-list__progress-fill--mint { background: #16A34A; }
.ut-list__progress-fill--tangerine { background: #EA580C; }
.ut-list__progress-fill--violet { background: #7C3AED; }
.ut-list__progress-fill--fog { background: var(--text-muted); }

.ut-list__row-enter { padding: 8px 16px; background: var(--color-accent, var(--surface-ink)); color: #FFFFFF; border-radius: var(--radius-pill, 999px); font-family: var(--font-body); font-size: 12px; font-weight: 600; }
.ut-list__row-enter--muted { background: transparent; color: var(--text-muted); border: 1px solid var(--border); }

@media (max-width: 760px) {
  /* Keep the horizontal escape — only trim vertical padding and tighten
   * the gutter. The old rule zeroed horizontal padding, which jammed
   * content against the viewport edges. */
  .ut-list { padding: 56px 20px; }
  .ut-list__inner { gap: 24px; }
  .ut-list__head { flex-direction: column; align-items: flex-start; gap: 16px; }
  .ut-list__heading { font-size: clamp(30px, 8vw, 40px); }
  .ut-list__body { border-radius: var(--radius-md, 16px); }

  /* Stack each row vertically — the 88px date, body, and stats columns
   * all competed for the same ~335px row on narrow screens, which is
   * what produced the title/button overlap. */
  .ut-list__row {
    display: grid;
    grid-template-columns: 56px 1fr;
    grid-template-areas:
      "date   meta"
      "body   body"
      "stats  stats";
    gap: 10px 14px;
    padding: 18px;
    align-items: center;
  }
  .ut-list__date {
    grid-area: date;
    width: 56px;
    padding: 8px 4px;
  }
  .ut-list__date-day { font-size: 22px; }
  .ut-list__body-col { grid-area: body; }
  .ut-list__row-meta { grid-area: meta; margin-bottom: 0; align-self: center; }
  .ut-list__row-title { font-size: 20px; }

  /* Stats row sits at the bottom: numbers left, Enter CTA right,
   * progress bar wraps onto its own full-width line below. */
  .ut-list__stats {
    grid-area: stats;
    width: 100%;
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px 12px;
    margin-top: 6px;
  }
  .ut-list__stats-numbers { text-align: left; order: 1; flex: 1; min-width: 0; }
  .ut-list__row-enter { order: 2; flex-shrink: 0; }
  .ut-list__progress { order: 3; flex-basis: 100%; }
}
</style>
