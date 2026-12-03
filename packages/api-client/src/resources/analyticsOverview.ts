// Club analytics overview — dashboard chart + totals + top pages.
// See docs/backend-briefs/132-club-site-basic-analytics-live.md
// (shipped 2026-12-04).
//
// Lives on VENUE_BASE because CrmStack hit the 500-resource CFN cap —
// same stack-split pattern as brief 128 (honour-board writes) and
// brief 129 (chrome variants).

import { VENUE_BASE } from '../config'
import { authedFetch } from '../http'

// ── Types ─────────────────────────────────────────────────────────

/** Sums over the requested window, except `active_members` which is a
 *  snapshot at `to` (current roster size, not a sum over days). Brief
 *  132 §3.1 + §3.5 — `*_revenue_cents` fields are Stripe-processed
 *  money only (venue deposits + tournament entry fees net of refunds),
 *  not the gross booking value. */
export interface AnalyticsOverviewTotals {
  views: number
  tournament_entries: number
  /** Brief 132 §3.5 — SUM(paid_cents - refunded_cents) for confirmed /
   *  pending entries with `paid_cents > 0`. Stripe revenue, not gross
   *  booking value. */
  tournament_revenue_cents: number
  venue_bookings: number
  /** Brief 132 §3.5 — SUM(deposit_cents) for confirmed / completed
   *  bookings with a `stripe_payment_intent_id`. Deposit only; balance
   *  paid offline doesn't contribute. */
  venue_revenue_cents: number
  /** venue + tournament. Use this for the headline "revenue" strip. */
  total_stripe_revenue_cents: number
  booking_enquiries: number
  emails_sent: number
  new_members: number
  revoked_members: number
  /** Roster snapshot at `to`. Don't sum `daily[].active_members` —
   *  use this field. */
  active_members: number
}

/** One row per day in `[from, to]`, zero-filled server-side. The
 *  `active_members` field is a running total (baseline + daily net
 *  movement); every other field is a per-day count or per-day Stripe
 *  revenue in cents. Brief 132 §3.2. */
export interface AnalyticsOverviewDaily {
  date: string
  views: number
  tournament_entries: number
  tournament_revenue_cents: number
  venue_bookings: number
  venue_revenue_cents: number
  booking_enquiries: number
  emails_sent: number
  new_members: number
  revoked_members: number
  active_members: number
}

/** Top 5 page slugs by SUM(views) over the window. Internal slugs are
 *  prefixed with `_` (e.g. `_site_payload`); custom-page slugs come
 *  back as literal page slugs (`about`, `contact`). Brief 132 §3.4
 *  pins the friendly-label map. */
export interface AnalyticsOverviewTopPage {
  page_slug: string
  views: number
}

export interface AnalyticsOverviewResponse {
  club_id: number
  from: string
  to: string
  totals: AnalyticsOverviewTotals
  daily: AnalyticsOverviewDaily[]
  top_pages: AnalyticsOverviewTopPage[]
}

/** Brief 132 §5 error codes the FE can switch on. */
export type AnalyticsOverviewErrorCode =
  | 'missing_range'
  | 'bad_date'
  | 'bad_range'
  | 'range_too_wide'

interface Envelope<T> {
  status: 'success'
  message?: string
  data: T
}

// ── Endpoint ──────────────────────────────────────────────────────

export interface AnalyticsOverviewParams {
  /** `YYYY-MM-DD`, inclusive, UTC day. */
  from: string
  /** `YYYY-MM-DD`, inclusive, UTC day. Must be ≥ `from`, window ≤ 180 days. */
  to: string
}

/** GET /clubs/:clubId/analytics/overview — the dashboard-chart data
 *  payload. Owner/admin only (backend enforces `settings:brand`). */
export async function getOverview(
  clubId: number,
  params: AnalyticsOverviewParams,
  opts: { signal?: AbortSignal } = {},
): Promise<AnalyticsOverviewResponse> {
  const qs = new URLSearchParams({ from: params.from, to: params.to }).toString()
  const res = await authedFetch<Envelope<AnalyticsOverviewResponse>>(
    `${VENUE_BASE}/clubs/${clubId}/analytics/overview?${qs}`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data
}
