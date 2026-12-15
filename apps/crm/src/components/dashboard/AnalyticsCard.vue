<script setup lang="ts">
/**
 * Dashboard analytics card — brief 132.
 *
 * One multi-series chart card covering:
 *   - Range selector (7 / 30 / 90 / 180 days)
 *   - Totals strip with the four key numbers owners care about
 *     (views, venue bookings, active members, emails sent)
 *   - Hand-rolled SVG chart — views as a filled background area
 *     (primary scale), conversions as thin lines on a shared
 *     secondary scale, active_members as a dashed line with its
 *     own label annotation
 *   - Top-5 pages list on the right (stacks under the chart on mobile)
 *   - Empty state when there's no data in the window
 *
 * No chart library — the CRM doesn't carry one and the shapes here
 * are simple enough that scoped SVG + d-string math is honest. Keeps
 * bundle size flat and the design-token theme flows through naturally.
 */
import { computed, onMounted, ref, watch } from 'vue'
import SkeletonStatTile from '@/components/skeletons/SkeletonStatTile.vue'
import SkeletonStatRow from '@/components/skeletons/SkeletonStatRow.vue'
import SkeletonChart from '@/components/skeletons/SkeletonChart.vue'
import SkeletonPanel from '@/components/skeletons/SkeletonPanel.vue'
import {
  ApiError,
  analyticsOverview,
  type AnalyticsOverviewDaily,
  type AnalyticsOverviewResponse,
  type AnalyticsOverviewTopPage,
} from '@torny/api-client'

const props = defineProps<{
  clubId: number | null | undefined
}>()

// ── Range selector ────────────────────────────────────────────────

type RangeKey = 7 | 30 | 90 | 180
const RANGE_OPTIONS: Array<{ key: RangeKey; label: string }> = [
  { key: 7, label: '7d' },
  { key: 30, label: '30d' },
  { key: 90, label: '90d' },
  { key: 180, label: '180d' },
]
const selectedRange = ref<RangeKey>(30)

function isoDate(d: Date): string {
  return d.toISOString().slice(0, 10)
}
function rangeBounds(days: RangeKey): { from: string; to: string } {
  const to = new Date()
  const from = new Date()
  // Inclusive bounds → subtract `days - 1` so a 7-day pick covers 7 rows.
  from.setUTCDate(from.getUTCDate() - (days - 1))
  return { from: isoDate(from), to: isoDate(to) }
}

// ── Fetch ─────────────────────────────────────────────────────────

const loading = ref(true)
const error = ref<string | null>(null)
const data = ref<AnalyticsOverviewResponse | null>(null)

async function load() {
  const cid = props.clubId
  if (cid == null) return
  loading.value = true
  error.value = null
  const { from, to } = rangeBounds(selectedRange.value)
  try {
    data.value = await analyticsOverview.getOverview(cid, { from, to })
  } catch (err) {
    data.value = null
    error.value = err instanceof ApiError
      ? err.message
      : 'Could not load analytics.'
  } finally {
    loading.value = false
  }
}

onMounted(load)
watch(() => props.clubId, load)
watch(selectedRange, load)

function pickRange(key: RangeKey) {
  if (selectedRange.value === key) return
  selectedRange.value = key
}

// ── Totals strip ──────────────────────────────────────────────────

const totals = computed(() => data.value?.totals ?? null)

const nf = new Intl.NumberFormat('en-NZ')
function fmt(n: number | undefined | null): string {
  if (n == null) return '—'
  return nf.format(n)
}

/** Brief 132 §3.5 — `*_revenue_cents` fields are integer cents. Format
 *  as $NZ (never share this formatter with the count series — a
 *  numeric 965 members ≠ $9.65). */
const cf = new Intl.NumberFormat('en-NZ', { style: 'currency', currency: 'NZD' })
const cfInt = new Intl.NumberFormat('en-NZ', {
  style: 'currency',
  currency: 'NZD',
  maximumFractionDigits: 0,
})
function fmtCents(cents: number | undefined | null): string {
  if (cents == null) return '—'
  return cf.format(cents / 100)
}
function fmtCentsCompact(cents: number | undefined | null): string {
  if (cents == null) return '—'
  // Headline strip gets the compact form when the value is a round
  // number of dollars — $2,747 reads cleaner than $2,747.00 at display
  // size, with the decimal form kept for mid-text tooltips.
  if (cents % 100 === 0) return cfInt.format(cents / 100)
  return cf.format(cents / 100)
}

// ── Chart data ────────────────────────────────────────────────────

/** The six per-day series rendered on the secondary axis + views on
 *  the primary axis. Keep in a single array so looping through for
 *  legend + line generation shares one source. */
interface SeriesDef {
  key: keyof AnalyticsOverviewDaily
  label: string
  color: string
  /** Primary series = views; filled area in the background. */
  variant: 'primary' | 'conversion' | 'membership'
}
const SERIES: SeriesDef[] = [
  { key: 'views',              label: 'Views',              color: 'var(--color-accent)',   variant: 'primary' },
  { key: 'venue_bookings',     label: 'Function bookings',  color: '#16A34A',               variant: 'conversion' },
  { key: 'booking_enquiries',  label: 'Booking enquiries',  color: '#EA580C',               variant: 'conversion' },
  { key: 'tournament_entries', label: 'Tournament entries', color: '#7C3AED',               variant: 'conversion' },
  { key: 'emails_sent',        label: 'Emails sent',        color: '#DC2626',               variant: 'conversion' },
  { key: 'new_members',        label: 'New members',        color: '#0891B2',               variant: 'conversion' },
  { key: 'active_members',     label: 'Active members',     color: 'var(--color-ink)',      variant: 'membership' },
]

const daily = computed<AnalyticsOverviewDaily[]>(() => data.value?.daily ?? [])

/** Views y-axis max — used for the background filled area. Rounded up
 *  so the area never clips to the top edge. Falls back to 1 so a zero
 *  window still renders as a flat 0 line, not a NaN. */
const viewsMax = computed(() => {
  const m = Math.max(0, ...daily.value.map((d) => d.views))
  return m > 0 ? Math.ceil(m * 1.1) : 1
})

/** Shared conversion-series max — all five conversion series share
 *  one axis to keep the chart legible. */
const conversionMax = computed(() => {
  const vals: number[] = []
  for (const d of daily.value) {
    vals.push(
      d.venue_bookings,
      d.booking_enquiries,
      d.tournament_entries,
      d.emails_sent,
      d.new_members,
    )
  }
  const m = Math.max(0, ...vals)
  return m > 0 ? Math.ceil(m * 1.1) : 1
})

/** Active-members scale is its own thing — show the range over the
 *  window with a bit of headroom above + below so flat windows read
 *  as a horizontal line rather than being clamped to the top/bottom. */
const activeMembersRange = computed(() => {
  const vals = daily.value.map((d) => d.active_members)
  if (vals.length === 0) return { min: 0, max: 1 }
  const min = Math.min(...vals)
  const max = Math.max(...vals)
  if (min === max) {
    // Flat line — pad by ±5 so the line sits in the middle.
    const pad = Math.max(5, Math.round(min * 0.02))
    return { min: Math.max(0, min - pad), max: max + pad }
  }
  const pad = Math.round((max - min) * 0.2)
  return { min: Math.max(0, min - pad), max: max + pad }
})

// ── Chart geometry ────────────────────────────────────────────────

const CHART_W = 760
const CHART_H = 220
const PAD_X = 8
const PAD_Y = 14

/** Revenue mini-chart dimensions — shorter than the main chart and
 *  rendered as stacked columns rather than lines. Brief 132 §4.4. */
const MINI_H = 90
const BAR_SLOT_MAX = 14

/** Max daily total revenue in the window (venue + tournament) scales
 *  the bar heights. Falls back to 1 to avoid NaN on a zero-revenue
 *  window — the bars just render at zero height. */
const revenueMax = computed(() => {
  const m = Math.max(
    0,
    ...daily.value.map((d) => d.venue_revenue_cents + d.tournament_revenue_cents),
  )
  return m > 0 ? m * 1.1 : 1
})

/** Pre-computed bar geometry for the revenue mini-chart. Doing the
 *  math here (rather than in template-side helper functions) means
 *  the template references stay as plain property lookups — no
 *  function calls at render time, which keeps Vue's HMR happy and
 *  lets the layout pipeline see one reactive dep instead of four
 *  function invocations per row. */
interface RevenueBar {
  key: string
  x: number
  width: number
  baselineY: number
  venueY: number
  venueH: number
  tournamentY: number
  tournamentH: number
  hasVenue: boolean
  hasTournament: boolean
}

const revenueBars = computed<RevenueBar[]>(() => {
  const rows = daily.value
  if (rows.length === 0) return []
  const slot = (CHART_W - PAD_X * 2) / rows.length
  const width = Math.max(2, Math.min(BAR_SLOT_MAX, slot * 0.7))
  const avail = MINI_H - 20 // baseline at MINI_H - 10 + 10px top gutter
  const baselineY = MINI_H - 10
  const max = revenueMax.value
  return rows.map((row, i) => {
    const venueH = Math.max(0, (row.venue_revenue_cents / max) * avail)
    const tournamentH = Math.max(0, (row.tournament_revenue_cents / max) * avail)
    const x = PAD_X + slot * (i + 0.5) - width / 2
    return {
      key: row.date,
      x,
      width,
      baselineY,
      venueY: baselineY - venueH,
      venueH,
      tournamentY: baselineY - venueH - tournamentH,
      tournamentH,
      hasVenue: row.venue_revenue_cents > 0,
      hasTournament: row.tournament_revenue_cents > 0,
    }
  })
})

function pointsFor(series: SeriesDef): string {
  const rows = daily.value
  if (rows.length === 0) return ''
  let axisMax: number
  let axisMin = 0
  if (series.variant === 'primary') axisMax = viewsMax.value
  else if (series.variant === 'membership') {
    axisMin = activeMembersRange.value.min
    axisMax = activeMembersRange.value.max
  } else axisMax = conversionMax.value
  const dx = rows.length > 1 ? (CHART_W - PAD_X * 2) / (rows.length - 1) : 0
  const h = CHART_H - PAD_Y * 2
  return rows
    .map((row, i) => {
      const x = PAD_X + i * dx
      const raw = row[series.key] as number
      const t = axisMax === axisMin ? 0 : (raw - axisMin) / (axisMax - axisMin)
      const y = PAD_Y + h - t * h
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
}

/** Views area needs a closed polygon — line across the top of the
 *  bars + down to the baseline + back to start. */
const viewsAreaPath = computed(() => {
  const line = pointsFor(SERIES[0]!)
  if (!line) return ''
  const points = line.split(' ')
  const first = points[0]!.split(',')
  const last = points[points.length - 1]!.split(',')
  const baseline = CHART_H - PAD_Y
  return (
    `M ${first[0]},${baseline} L ${line.replace(/ /g, ' L ')} L ${last[0]},${baseline} Z`
  )
})

const viewsLinePoints = computed(() => pointsFor(SERIES[0]!))
const conversionSeries = computed(() => SERIES.filter((s) => s.variant === 'conversion'))
const membershipSeries = computed(() => SERIES.find((s) => s.variant === 'membership')!)

// ── Hover tooltip ─────────────────────────────────────────────────

const hoverIdx = ref<number | null>(null)
const hoveredRow = computed<AnalyticsOverviewDaily | null>(() => {
  if (hoverIdx.value == null) return null
  return daily.value[hoverIdx.value] ?? null
})
const hoveredX = computed(() => {
  const rows = daily.value
  if (hoverIdx.value == null || rows.length === 0) return 0
  const dx = rows.length > 1 ? (CHART_W - PAD_X * 2) / (rows.length - 1) : 0
  return PAD_X + hoverIdx.value * dx
})

function onChartMove(e: MouseEvent) {
  const target = e.currentTarget as SVGElement
  const rect = target.getBoundingClientRect()
  const xRatio = (e.clientX - rect.left) / rect.width
  const rows = daily.value
  if (rows.length === 0) return
  const i = Math.round(xRatio * (rows.length - 1))
  hoverIdx.value = Math.max(0, Math.min(rows.length - 1, i))
}
function onChartLeave() {
  hoverIdx.value = null
}

const shortDate = new Intl.DateTimeFormat('en-NZ', { day: '2-digit', month: 'short' })
function formatDate(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`)
  return shortDate.format(d)
}

// ── X-axis ticks (every ~5 points) ────────────────────────────────

const xTicks = computed(() => {
  const rows = daily.value
  if (rows.length === 0) return []
  const dx = rows.length > 1 ? (CHART_W - PAD_X * 2) / (rows.length - 1) : 0
  const step = Math.max(1, Math.floor(rows.length / 6))
  const ticks: Array<{ x: number; label: string }> = []
  for (let i = 0; i < rows.length; i += step) {
    ticks.push({ x: PAD_X + i * dx, label: formatDate(rows[i]!.date) })
  }
  // Always include the final label.
  const last = rows.length - 1
  if (ticks[ticks.length - 1]?.label !== formatDate(rows[last]!.date)) {
    ticks.push({ x: PAD_X + last * dx, label: formatDate(rows[last]!.date) })
  }
  return ticks
})

// ── Top pages ─────────────────────────────────────────────────────

/** Brief 132 §3.4 slug → friendly label map. Unknown slugs fall
 *  through as literal custom-page slugs. */
const SLUG_LABELS: Record<string, string> = {
  _home: 'Homepage (shell)',
  _site_payload: 'Homepage',
  _events: 'Events',
  _team_selections: 'Team selections',
  _membership_types: 'Membership types',
  _honour_board: 'Honour board',
  _special_achievements: 'Special achievements',
  _join_submit: 'Join form submits',
  _booking_enquiry_submit: 'Enquiry submits',
}
function slugLabel(slug: string): string {
  return SLUG_LABELS[slug] ?? slug
}

const topPages = computed<AnalyticsOverviewTopPage[]>(() => data.value?.top_pages ?? [])

// ── Empty state detection ─────────────────────────────────────────

const isWindowEmpty = computed(() => {
  const t = totals.value
  if (!t) return false
  return (
    t.views === 0 &&
    t.tournament_entries === 0 &&
    t.venue_bookings === 0 &&
    t.booking_enquiries === 0 &&
    t.emails_sent === 0 &&
    t.new_members === 0 &&
    t.revoked_members === 0
  )
})
</script>

<template>
  <section class="ana">
    <!-- ── Head ─────────────────────────────────────────────────── -->
    <div class="ana__head">
      <div>
        <div class="ana__eyebrow">Dashboard</div>
        <h2 class="ana__heading">Last {{ selectedRange }} days</h2>
      </div>
      <div class="ana__range" role="group" aria-label="Date range">
        <button
          v-for="r in RANGE_OPTIONS"
          :key="r.key"
          type="button"
          class="ana__range-btn"
          :class="{ 'ana__range-btn--active': r.key === selectedRange }"
          @click="pickRange(r.key)"
        >{{ r.label }}</button>
      </div>
    </div>

    <!-- ── Loading skeleton ─────────────────────────────────────── -->
    <template v-if="loading && !data">
      <div class="ana__totals">
        <SkeletonStatTile variant="headline" show-sub />
        <SkeletonStatTile v-for="n in 3" :key="n" />
      </div>
      <div class="ana__subtotals">
        <SkeletonStatRow v-for="n in 4" :key="n" :show-money="n <= 2" />
      </div>
      <div class="ana__body">
        <SkeletonChart />
        <SkeletonPanel />
      </div>
    </template>

    <!-- ── Error ────────────────────────────────────────────────── -->
    <div v-else-if="error && !data" class="ana__error">
      {{ error }}
      <button type="button" class="ana__retry" @click="load">Retry</button>
    </div>

    <!-- Brief 132 §4.3 — four primary totals in the order owners care
         about most. Stripe revenue leads; count-plus-revenue pairs for
         function bookings + tournament entries sit in the secondary row
         below. -->
    <div v-if="totals" class="ana__totals">
      <div class="ana__tot ana__tot--headline">
        <div class="ana__tot-label">Stripe revenue</div>
        <div class="ana__tot-value">{{ fmtCentsCompact(totals.total_stripe_revenue_cents) }}</div>
        <div class="ana__tot-sub">Deposits + entry fees processed</div>
      </div>
      <div class="ana__tot">
        <div class="ana__tot-label">Views</div>
        <div class="ana__tot-value">{{ fmt(totals.views) }}</div>
      </div>
      <div class="ana__tot">
        <div class="ana__tot-label">Active members</div>
        <div class="ana__tot-value">{{ fmt(totals.active_members) }}</div>
      </div>
      <div class="ana__tot">
        <div class="ana__tot-label">Emails sent</div>
        <div class="ana__tot-value">{{ fmt(totals.emails_sent) }}</div>
      </div>
    </div>

    <!-- Secondary row — the count-plus-money pairs per brief 132 §4.3. -->
    <div v-if="totals" class="ana__subtotals">
      <div class="ana__subtot">
        <span class="ana__subtot-label">Function bookings</span>
        <span class="ana__subtot-value">{{ fmt(totals.venue_bookings) }}</span>
        <span class="ana__subtot-money">{{ fmtCentsCompact(totals.venue_revenue_cents) }}</span>
      </div>
      <div class="ana__subtot">
        <span class="ana__subtot-label">Tournament entries</span>
        <span class="ana__subtot-value">{{ fmt(totals.tournament_entries) }}</span>
        <span class="ana__subtot-money">{{ fmtCentsCompact(totals.tournament_revenue_cents) }}</span>
      </div>
      <div class="ana__subtot">
        <span class="ana__subtot-label">Booking enquiries</span>
        <span class="ana__subtot-value">{{ fmt(totals.booking_enquiries) }}</span>
      </div>
      <div class="ana__subtot">
        <span class="ana__subtot-label">New members</span>
        <span class="ana__subtot-value">{{ fmt(totals.new_members) }}</span>
        <span v-if="totals.revoked_members > 0" class="ana__subtot-money ana__subtot-money--neg">
          −{{ fmt(totals.revoked_members) }} revoked
        </span>
      </div>
    </div>

    <!-- ── Chart + Top pages ────────────────────────────────────── -->
    <div v-if="totals" class="ana__body">
      <div class="ana__chart-wrap">
        <!-- Legend above the chart -->
        <div class="ana__legend">
          <span
            v-for="s in SERIES"
            :key="s.key"
            class="ana__legend-chip"
            :class="`ana__legend-chip--${s.variant}`"
          >
            <span class="ana__legend-dot" :style="{ background: s.color }" />
            <span class="ana__legend-label">{{ s.label }}</span>
          </span>
        </div>

        <!-- Chart -->
        <div v-if="isWindowEmpty" class="ana__empty">
          No activity in this window — try a longer range.
        </div>
        <div v-else class="ana__chart">
          <svg
            :viewBox="`0 0 ${CHART_W} ${CHART_H + 20}`"
            preserveAspectRatio="none"
            class="ana__svg"
            role="img"
            aria-label="Daily analytics chart"
            @mousemove="onChartMove"
            @mouseleave="onChartLeave"
          >
            <!-- Horizontal gridlines -->
            <g class="ana__grid">
              <line :x1="PAD_X" :x2="CHART_W - PAD_X" :y1="PAD_Y" :y2="PAD_Y" />
              <line :x1="PAD_X" :x2="CHART_W - PAD_X" :y1="PAD_Y + (CHART_H - PAD_Y * 2) * 0.25" :y2="PAD_Y + (CHART_H - PAD_Y * 2) * 0.25" />
              <line :x1="PAD_X" :x2="CHART_W - PAD_X" :y1="PAD_Y + (CHART_H - PAD_Y * 2) * 0.5"  :y2="PAD_Y + (CHART_H - PAD_Y * 2) * 0.5" />
              <line :x1="PAD_X" :x2="CHART_W - PAD_X" :y1="PAD_Y + (CHART_H - PAD_Y * 2) * 0.75" :y2="PAD_Y + (CHART_H - PAD_Y * 2) * 0.75" />
              <line :x1="PAD_X" :x2="CHART_W - PAD_X" :y1="CHART_H - PAD_Y" :y2="CHART_H - PAD_Y" />
            </g>

            <!-- Views: filled background area + line on top -->
            <path
              class="ana__views-area"
              :d="viewsAreaPath"
              :style="{ fill: 'var(--color-accent-soft, #DBEAFE)' }"
            />
            <polyline
              class="ana__views-line"
              :points="viewsLinePoints"
              :stroke="SERIES[0]!.color"
            />

            <!-- Conversion series lines -->
            <polyline
              v-for="s in conversionSeries"
              :key="s.key"
              class="ana__line"
              :points="pointsFor(s)"
              :stroke="s.color"
            />

            <!-- Membership running total — dashed to signal "total, not per-day" -->
            <polyline
              class="ana__line ana__line--dashed"
              :points="pointsFor(membershipSeries)"
              :stroke="membershipSeries.color"
            />

            <!-- Hover guide + dot -->
            <g v-if="hoveredRow" class="ana__hover-group">
              <line
                class="ana__hover-line"
                :x1="hoveredX" :x2="hoveredX"
                :y1="PAD_Y" :y2="CHART_H - PAD_Y"
              />
            </g>

            <!-- X-axis labels -->
            <g class="ana__xticks">
              <text
                v-for="(t, i) in xTicks"
                :key="i"
                :x="t.x" :y="CHART_H + 12"
                text-anchor="middle"
              >{{ t.label }}</text>
            </g>
          </svg>

          <!-- Hover tooltip panel -->
          <div v-if="hoveredRow" class="ana__tooltip">
            <div class="ana__tooltip-date">{{ formatDate(hoveredRow.date) }}</div>
            <div class="ana__tooltip-rows">
              <div v-for="s in SERIES" :key="s.key" class="ana__tooltip-row">
                <span class="ana__tooltip-dot" :style="{ background: s.color }" />
                <span class="ana__tooltip-label">{{ s.label }}</span>
                <span class="ana__tooltip-value">{{ fmt(hoveredRow[s.key] as number) }}</span>
              </div>
              <div class="ana__tooltip-row ana__tooltip-row--revenue">
                <span class="ana__tooltip-dot" style="background: #16A34A" />
                <span class="ana__tooltip-label">Function revenue</span>
                <span class="ana__tooltip-value">{{ fmtCents(hoveredRow.venue_revenue_cents) }}</span>
              </div>
              <div class="ana__tooltip-row ana__tooltip-row--revenue">
                <span class="ana__tooltip-dot" style="background: #7C3AED" />
                <span class="ana__tooltip-label">Tournament revenue</span>
                <span class="ana__tooltip-value">{{ fmtCents(hoveredRow.tournament_revenue_cents) }}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- Brief 132 §4.4 — revenue mini-chart. Separate from the main
             chart because dollars share no unit with the count series.
             Stacked columns (venue + tournament) per day, hover-synced
             with the main chart via shared `hoveredRow`. -->
        <div v-if="!isWindowEmpty" class="ana__mini">
          <div class="ana__mini-label">
            Stripe revenue over time
            <span class="ana__mini-legend">
              <span class="ana__mini-key"><span class="ana__mini-dot" style="background: #16A34A" /> Function bookings</span>
              <span class="ana__mini-key"><span class="ana__mini-dot" style="background: #7C3AED" /> Tournament entries</span>
            </span>
          </div>
          <svg
            :viewBox="`0 0 ${CHART_W} ${MINI_H}`"
            preserveAspectRatio="none"
            class="ana__mini-svg"
            role="img"
            aria-label="Stripe revenue over time"
            @mousemove="onChartMove"
            @mouseleave="onChartLeave"
          >
            <!-- Baseline -->
            <line
              class="ana__mini-baseline"
              :x1="PAD_X" :x2="CHART_W - PAD_X"
              :y1="MINI_H - 10" :y2="MINI_H - 10"
            />
            <g class="ana__mini-bars">
              <template v-for="b in revenueBars" :key="b.key">
                <!-- Venue revenue stacks on the baseline; tournament
                     revenue stacks on top of venue. Both widths share a
                     narrow slot so tall windows stay readable. -->
                <rect
                  v-if="b.hasVenue"
                  :x="b.x"
                  :y="b.venueY"
                  :width="b.width"
                  :height="b.venueH"
                  fill="#16A34A"
                  class="ana__mini-bar"
                />
                <rect
                  v-if="b.hasTournament"
                  :x="b.x"
                  :y="b.tournamentY"
                  :width="b.width"
                  :height="b.tournamentH"
                  fill="#7C3AED"
                  class="ana__mini-bar"
                />
              </template>
            </g>
            <!-- Hover guide -->
            <line
              v-if="hoveredRow"
              class="ana__hover-line"
              :x1="hoveredX" :x2="hoveredX"
              :y1="4" :y2="MINI_H - 10"
            />
          </svg>
        </div>
      </div>

      <!-- Top pages panel -->
      <aside class="ana__top-pages">
        <div class="ana__panel-eyebrow">Top pages</div>
        <ul v-if="topPages.length" class="ana__pages">
          <li v-for="p in topPages" :key="p.page_slug" class="ana__page">
            <span class="ana__page-label">{{ slugLabel(p.page_slug) }}</span>
            <span class="ana__page-views">{{ fmt(p.views) }}</span>
          </li>
        </ul>
        <div v-else class="ana__pages-empty">No pageviews yet in this window.</div>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.ana {
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 16px;
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.ana__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.ana__eyebrow {
  font-family: var(--font-body);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.16em;
  text-transform: uppercase;
  color: var(--color-fog);
}
.ana__heading {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.015em;
  color: var(--color-ink);
  margin: 4px 0 0;
}

.ana__range {
  display: inline-flex;
  padding: 4px;
  border-radius: 999px;
  background: var(--color-surface);
  border: 1px solid var(--color-hairline);
}
.ana__range-btn {
  padding: 6px 14px;
  border: 0;
  background: transparent;
  color: var(--color-graphite);
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: 600;
  border-radius: 999px;
  cursor: pointer;
}
.ana__range-btn:hover { color: var(--color-ink); }
.ana__range-btn--active {
  background: var(--color-ink);
  color: #fff;
}

.ana__loading, .ana__error {
  padding: 32px;
  text-align: center;
  color: var(--color-fog);
  font-family: var(--font-body);
  font-size: 13px;
}
.ana__error { color: var(--color-danger, #DC2F3B); }
.ana__retry {
  margin-left: 10px;
  padding: 6px 12px;
  border: 1px solid var(--color-hairline);
  border-radius: 999px;
  background: #fff;
  color: var(--color-ink);
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

/* Totals strip */
.ana__totals {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 16px;
}
.ana__tot {
  padding: 14px 16px;
  background: var(--color-surface);
  border-radius: 12px;
}
/* Headline Stripe-revenue tile — tinted + slightly taller so the
 * number lands as the card's hero. Brief 132 §4.3. */
.ana__tot--headline {
  background: color-mix(in srgb, var(--color-feature-mint, #16A34A) 8%, var(--color-surface));
  border: 1px solid color-mix(in srgb, var(--color-feature-mint, #16A34A) 25%, transparent);
}
.ana__tot-label {
  font-family: var(--font-body);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-fog);
}
.ana__tot-value {
  font-family: var(--font-display);
  font-size: 28px;
  font-weight: 700;
  color: var(--color-ink);
  margin-top: 4px;
  font-variant-numeric: tabular-nums;
}
.ana__tot-sub {
  font-family: var(--font-body);
  font-size: 11px;
  color: var(--color-fog);
  margin-top: 4px;
}

/* Secondary row — counts paired with revenue per brief 132 §4.3. */
.ana__subtotals {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 16px;
}
.ana__subtot {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 8px 14px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  font-family: var(--font-body);
}
.ana__subtot-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-fog);
}
.ana__subtot-value {
  font-size: 18px;
  font-weight: 700;
  color: var(--color-ink);
  font-variant-numeric: tabular-nums;
  margin-left: auto;
}
.ana__subtot-money {
  font-size: 12px;
  font-weight: 500;
  color: var(--color-graphite);
  font-variant-numeric: tabular-nums;
}
.ana__subtot-money--neg { color: var(--color-danger, #DC2F3B); }

/* Body = chart + top pages */
.ana__body { display: grid; grid-template-columns: 1fr 240px; gap: 24px; align-items: stretch; }
.ana__chart-wrap { display: flex; flex-direction: column; gap: 12px; min-width: 0; }

/* Legend */
.ana__legend { display: flex; flex-wrap: wrap; gap: 10px 16px; }
.ana__legend-chip { display: inline-flex; align-items: center; gap: 6px; font-family: var(--font-body); font-size: 12px; color: var(--color-graphite); }
.ana__legend-dot { width: 10px; height: 10px; border-radius: 999px; flex-shrink: 0; }
.ana__legend-chip--membership .ana__legend-label::after {
  content: ' (total)';
  color: var(--color-fog);
  font-size: 11px;
}

/* Chart */
.ana__chart {
  position: relative;
  background: #fff;
  border-radius: 10px;
}
.ana__svg { display: block; width: 100%; height: 240px; }
.ana__grid line { stroke: var(--color-hairline); stroke-width: 1; stroke-dasharray: 2 4; }
.ana__views-area { opacity: 0.55; }
.ana__views-line, .ana__line {
  fill: none;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.ana__line--dashed { stroke-dasharray: 4 4; stroke-width: 1.5; }
.ana__xticks text {
  font-family: var(--font-mono, monospace);
  font-size: 10px;
  fill: var(--color-fog);
}
.ana__hover-line { stroke: var(--color-ink); stroke-width: 1; stroke-dasharray: 2 3; opacity: 0.6; }

.ana__empty {
  padding: 48px 24px;
  text-align: center;
  color: var(--color-fog);
  font-family: var(--font-body);
  font-size: 14px;
  border-radius: 10px;
  background: var(--color-surface);
}

/* Revenue mini-chart — stacked columns below the main chart, syncs
 * hover state. Brief 132 §4.4. */
.ana__mini {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--color-hairline);
  margin-top: 4px;
}
.ana__mini-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-family: var(--font-body);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-fog);
  flex-wrap: wrap;
}
.ana__mini-legend {
  display: inline-flex;
  gap: 14px;
  letter-spacing: 0;
  text-transform: none;
  font-weight: 500;
  font-size: 12px;
  color: var(--color-graphite);
}
.ana__mini-key { display: inline-flex; align-items: center; gap: 6px; }
.ana__mini-dot { width: 8px; height: 8px; border-radius: 999px; }
.ana__mini-svg { display: block; width: 100%; height: 100px; }
.ana__mini-baseline { stroke: var(--color-hairline); stroke-width: 1; }
.ana__mini-bar { opacity: 0.9; }
.ana__mini-bar:hover { opacity: 1; }

/* Tooltip */
.ana__tooltip {
  position: absolute;
  top: 8px;
  right: 8px;
  padding: 10px 12px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  box-shadow: 0 8px 20px -6px rgba(15, 23, 42, 0.12);
  font-family: var(--font-body);
  font-size: 12px;
  min-width: 180px;
}
.ana__tooltip-date {
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  color: var(--color-fog);
  letter-spacing: 0.08em;
  text-transform: uppercase;
  margin-bottom: 6px;
}
.ana__tooltip-rows { display: flex; flex-direction: column; gap: 4px; }
.ana__tooltip-row { display: grid; grid-template-columns: 10px 1fr auto; align-items: center; gap: 8px; }
.ana__tooltip-dot { width: 8px; height: 8px; border-radius: 999px; }
.ana__tooltip-label { color: var(--color-graphite); font-size: 12px; }
.ana__tooltip-value { font-weight: 600; color: var(--color-ink); font-variant-numeric: tabular-nums; }

/* Top pages */
.ana__top-pages {
  background: var(--color-surface);
  border-radius: 12px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.ana__panel-eyebrow {
  font-family: var(--font-body);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-fog);
}
.ana__pages { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 2px; }
.ana__page {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 0;
  border-bottom: 1px solid var(--color-hairline);
  font-family: var(--font-body);
  font-size: 13px;
}
.ana__page:last-child { border-bottom: 0; }
.ana__page-label { color: var(--color-ink); }
.ana__page-views { color: var(--color-fog); font-variant-numeric: tabular-nums; }
.ana__pages-empty { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); }

/* Responsive */
@media (max-width: 900px) {
  .ana__totals { grid-template-columns: repeat(2, 1fr); }
  .ana__subtotals { grid-template-columns: repeat(2, 1fr); }
  .ana__body { grid-template-columns: 1fr; }
  .ana__top-pages { order: 2; }
  .ana__tooltip { position: static; margin-top: 10px; }
}

/* Phone — tighten card padding, drop tile grids to 1-up so headline
 * values don't crunch, scale down the chart + mini-chart, and let the
 * legend wrap onto its own rows. */
@media (max-width: 560px) {
  .ana { padding: 18px; gap: 16px; border-radius: 14px; }
  .ana__head { gap: 10px; }
  .ana__heading { font-size: 18px; }
  .ana__range-btn { padding: 5px 10px; font-size: 11px; }
  .ana__totals { grid-template-columns: 1fr 1fr; gap: 10px; }
  .ana__tot { padding: 12px 14px; }
  .ana__tot--headline { grid-column: 1 / -1; }
  .ana__tot-value { font-size: 24px; }
  .ana__tot-sub { font-size: 10px; }
  .ana__subtotals { grid-template-columns: 1fr; gap: 8px; }
  .ana__subtot { padding: 10px 12px; }
  .ana__subtot-label { font-size: 10px; }
  .ana__subtot-value { font-size: 16px; }
  .ana__svg { height: 180px; }
  .ana__mini-svg { height: 72px; }
  .ana__mini-label { font-size: 10px; }
  .ana__mini-legend { font-size: 11px; gap: 10px; }
  .ana__legend { gap: 8px 12px; }
  .ana__legend-chip { font-size: 11px; }
  .ana__top-pages { padding: 14px; }
  .ana__tooltip { font-size: 11px; min-width: unset; }
}
</style>
