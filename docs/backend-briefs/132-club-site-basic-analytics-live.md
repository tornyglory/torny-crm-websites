# Brief 132 — Club-site basic analytics

> **STATUS — SHIPPED 2026-12-04** (commit `8489aa1`).
>
> One dashboard endpoint returns everything the CRM's analytics card
> needs — totals strip, zero-filled daily series, top-5 pages — in a
> single call. Seven count series + two Stripe-revenue
> series over the window: views, tournament entries + revenue,
> function (venue) bookings + revenue, booking enquiries, emails sent,
> new members, revoked members, plus a running `active_members`
> snapshot updated per-day.
>
> **Base URL:** this endpoint lives on **TornyVenueStack**
> (`https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod/`).
> ⚠️ **Not** the SAM API at `ieg3lhlyy0...` — same trap as the honour-
> board + chrome briefs. Same CRM base URL you already use for the
> brief 100 `/analytics` (tag settings) endpoint, just with an
> `/overview` sub-path.
>
> **Prereq:** nothing — the backend ships its own schema + counter
> edit. The CRM dashboard card can mock the response shape today
> and swap to real data by changing a URL.
>
> **Scope expanded from the original backend spec:** email sends +
> member numbers (new joins + revocations + running active total)
> added so the chart tells the full "comms + traffic → signups →
> active roster" story Felicity asked for.

**Scope shipped:**
- Server-side pageview counter wired into every public-site route — `_home`, `_events`, `_team_selections`, `_membership_types`, `_honour_board`, `_special_achievements`, `_join_submit`, `_booking_enquiry_submit`, `_site_payload`, plus literal page slugs for custom pages. Fire-and-forget UPSERT; a slow write doesn't slow the public site, a failed write doesn't surface to visitors.
- Bot filtering via UA regex (Googlebot, Bingbot, AhrefsBot, etc. dropped before the UPSERT fires).
- `GET /clubs/{club_id}/analytics/overview?from=…&to=…` — returns the full dashboard payload (§2).
- Max 180-day window; `settings:brand` permission for owner/admin.

---

## 1. Base URL cheat sheet

| Endpoint | Method | Base URL |
|---|---|---|
| `/clubs/{club_id}/analytics/overview?from=&to=` | `GET` | `VENUE` (`tbqlfxlc0e...`) |
| `/clubs/{club_id}/analytics` *(brief 100 — GA4/GTM tags)* | `GET`/`PATCH` | `VENUE` — unchanged |

Same auth token works for both.

---

## 2. GET — dashboard overview

```
GET /clubs/{club_id}/analytics/overview?from=YYYY-MM-DD&to=YYYY-MM-DD
```

Owner or admin on the club + `settings:brand` permission. `committee`/`player` → `403`.

**Query params:**

| Param | Required | Format | Notes |
|---|---|---|---|
| `from` | ✓ | `YYYY-MM-DD` | Inclusive, UTC day |
| `to` | ✓ | `YYYY-MM-DD` | Inclusive, UTC day |

Range must be ≤ 180 days; otherwise `400 range_too_wide`.

**Response:**

```jsonc
{
    "status": "success",
    "data": {
        "club_id": 5,
        "from": "2026-11-04",
        "to":   "2026-12-04",
        "totals": {
            "views":                      3,
            "tournament_entries":         0,
            "tournament_revenue_cents":   0,         // Stripe-processed, net of refunds
            "venue_bookings":             12,
            "venue_revenue_cents":        274725,    // Stripe-processed deposits only (see §3.5)
            "total_stripe_revenue_cents": 274725,    // venue + tournament
            "booking_enquiries":          0,
            "emails_sent":                6,
            "new_members":                0,
            "revoked_members":            0,
            "active_members":             965        // snapshot as of `to`
        },
        "daily": [
            {
                "date": "2026-11-04",
                "views":                    0,
                "tournament_entries":       0,
                "tournament_revenue_cents": 0,
                "venue_bookings":           5,
                "venue_revenue_cents":      20400,   // $204.00 of deposits that day
                "booking_enquiries":        0,
                "emails_sent":              0,
                "new_members":              0,
                "revoked_members":          0,
                "active_members":           965      // running total — see §3
            }
            // …one row per day in range (zero-filled). 30-day window = 31 rows.
        ],
        "top_pages": [
            { "page_slug": "_site_payload", "views": 3 }
            // …up to 5, ordered by SUM(views) DESC
        ]
    }
}
```

---

## 3. Field vocab + chart semantics

### 3.1 `totals` — the strip above the chart

Direct sums over `[from, to]`, **except `active_members`** which is the snapshot *at `to`* (current roster size at the end of the window, not a sum over days).

### 3.2 `daily[]` — the chart series

Zero-filled: every day in `[from, to]` gets a row, even if nothing happened. No gaps → no FE-side guard against missing dates.

| Field | What it is | Chart suggestion |
|---|---|---|
| `views` | Sum of pageview counter across all page slugs that day | Primary y-axis (usually dwarfs conversions) |
| `tournament_entries` | Count of `tournament_entries` rows created that day via tournaments on this club, filtered to `pending`/`confirmed`/`waitlisted` (not `withdrawn`/`refunded`) | Secondary y-axis, columns or line |
| `tournament_revenue_cents` | **Stripe-processed money.** Sum of `paid_cents - refunded_cents` for `confirmed`/`pending` entries with `paid_cents > 0` that day. See §3.5 | Dollar-axis (dedicated right axis — different unit) |
| `venue_bookings` | Count of non-soft-deleted `venue_bookings` for this club created that day | Secondary y-axis |
| `venue_revenue_cents` | **Stripe-processed money.** Sum of `deposit_cents` for `confirmed`/`completed` bookings with a `stripe_payment_intent_id` that day. See §3.5 | Dollar-axis (dedicated right axis) |
| `booking_enquiries` | Count of `club_booking_enquiries` for this club created that day | Secondary y-axis |
| `emails_sent` | Count of `member_communications` where `channel='email'` AND `status='sent'` (per-recipient, not per-batch) | Secondary y-axis — this is the "did we blast anyone today" series |
| `new_members` | Count of `club_members.joined_at` that day | Secondary y-axis |
| `revoked_members` | Count of `club_members.revoked_at` that day | Optional — render with negative sign or separate color |
| `active_members` | **Running total** — baseline + daily `new - revoked`. See §3.3 | Dedicated right-axis line |

### 3.3 `active_members` is a running total — important

The backend seeds this with `COUNT(*) FROM club_members WHERE club_id = ? AND DATE(joined_at) < from AND (revoked_at IS NULL OR DATE(revoked_at) >= from)` and then, for each day in the window, adds `new_members - revoked_members`.

**What this means for the chart:**
- Even if no one joins or leaves during the window, every daily row carries the same number — safe to plot as a flat line.
- The number changes **only** on days with actual joins or revocations.
- The last row's `active_members` equals `totals.active_members` by construction.
- Don't sum `daily[].active_members` across days — that's meaningless. Use `totals.active_members` for the strip.

### 3.5 Revenue fields — what counts as Stripe revenue

Both `*_revenue_cents` fields are **Stripe-processed money only** — not
the full booking / entry value. This matters because:

- **Venue bookings:** only the **deposit** runs through Stripe (brief
  72 design). The balance is paid offline (bank transfer, in person).
  `venue_revenue_cents` is `SUM(deposit_cents)` for `confirmed` /
  `completed` bookings that have a `stripe_payment_intent_id`
  populated. A confirmed-but-no-Stripe booking (admin manually
  confirmed without a payment link) contributes zero to this number.
- **Tournament entries:** `tournament_revenue_cents` is
  `SUM(paid_cents - refunded_cents)` for `confirmed` or `pending`
  entries with `paid_cents > 0`. Partial refunds reduce the number
  proportionally; a fully-refunded entry contributes zero.

**Totals carry one extra helper key:**
`totals.total_stripe_revenue_cents` = `venue_revenue_cents` +
`tournament_revenue_cents`. Display this as the headline "revenue this
period" number.

**Units:** all `_cents` fields are integers in cents. Format with
`(value / 100).toLocaleString(undefined, { style: 'currency',
currency: 'NZD' })`.

### 3.6 Platform fee (Torny's cut) is NOT shown

The brief deliberately excludes the Torny platform fee from the
dashboard series. If a club wants to know "what did Torny take" they
have Stripe's dashboard or the `/admin/transactions` ledger. Keeping
revenue numbers unambiguously "gross Stripe revenue for the club" is
the right dashboard story.

### 3.4 `top_pages[]` — the right-side table

Top 5 page slugs by `SUM(views)` over the window. Slug display rules for the FE:

| Slug (as returned) | Friendly label |
|---|---|
| `_home` | Homepage shell |
| `_site_payload` | Homepage (full render) |
| `_events` | Events |
| `_team_selections` | Team selections |
| `_membership_types` | Membership types |
| `_honour_board` | Honour board |
| `_special_achievements` | Special achievements |
| `_join_submit` | Join form submits |
| `_booking_enquiry_submit` | Enquiry submits |
| *(any other value)* | Literal — these are owner-created custom page slugs (`about`, `contact`, `coaches`, etc.) |

The two "homepage" buckets exist because the public shell (`GET /public/clubs/{slug}`) and the mega payload (`GET /public/clubs/{slug}/site`) are different routes. Nuxt tends to hit the latter; the former is a legacy shell call. Both count — FE can combine them into "Homepage" in the display table if that reads cleaner.

---

## 4. Chart suggestions — non-binding

### 4.1 One chart, dual axes

A single multi-series line chart is simpler for the owner to parse than tabs. Suggested axes:

- **Left (primary) axis** — `views`. Scale typically 1-3 orders of magnitude larger than conversions.
- **Right (secondary) axis** — `tournament_entries`, `venue_bookings`, `booking_enquiries`, `emails_sent`, `new_members`. Shared scale is fine; conversions are typically single-digit per day.
- **Second right axis (optional)** — `active_members`. This one's a membership total, not a per-day count — dedicated axis prevents it from flattening the conversion series.

Alternatives if dual-axis is awkward in your chart library:
- Render `views` as a filled area in the background and all conversions as lines on top.
- Render conversions as stacked columns underneath the views line.

### 4.2 Range selector

7 / 30 / 90 / 180 days. Each refetches with `to = today` and `from = today - N`.

### 4.3 Totals strip

Four key numbers to show above the chart, in order of what owners care about most:
1. **Stripe revenue** — `totals.total_stripe_revenue_cents` formatted as $NZ. The headline number.
2. **Views** — "how many people visited"
3. **Active members** — "how big is the club" (current snapshot)
4. **Emails sent** — "how much outreach we did"

Below, as a secondary row or in the chart tooltip: `venue_bookings` + `venue_revenue_cents` as a paired count-plus-money; `tournament_entries` + `tournament_revenue_cents` as another pair; booking enquiries; new / revoked members.

### 4.4 Revenue on the chart

Both `*_revenue_cents` series share a unit (NZ cents) that's wildly different from the count series. Suggested treatment:

- **Dedicated right-axis for money** — separate from the "counts" right-axis. Three axes total (views on left, counts in middle-right, dollars on far-right).
- **Alternative** — hide revenue from the primary chart entirely and put it in a dedicated mini-chart below ("Stripe revenue over time") that reuses the same date range. Less busy, usually easier to read.
- The CRM's existing dashboard-card currency formatter should reuse `(cents / 100).toLocaleString('en-NZ', { style: 'currency', currency: 'NZD' })` so chart tooltips show `$2,747.25` not `274725`.

### 4.4 Empty state

If `totals.views === 0` AND every conversion totals is 0, the club has no public-site traffic + no activity in the window. Show "No activity in this window — try a longer range" rather than a flat empty chart.

---

## 5. Errors

| Case | HTTP | `code` |
|---|---|---|
| Missing `from` or `to` | 400 | `missing_range` |
| `from` or `to` not `YYYY-MM-DD` | 400 | `bad_date` |
| `from > to` | 400 | `bad_range` |
| Range > 180 days | 400 | `range_too_wide` |
| Not owner/admin on this club | 403 | `forbidden` |
| Club not found | 404 | `not_found` |
| Missing / invalid JWT | 401 | `unauthorized` |

---

## 6. Verification

```bash
VENUE=https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod
TOKEN=<admin JWT for a club you own>
CLUB=5

# 1. Last 30 days.
TODAY=$(date -u +%F)
FROM=$(date -u -v-30d +%F 2>/dev/null || date -u -d '30 days ago' +%F)
curl -s "$VENUE/clubs/$CLUB/analytics/overview?from=$FROM&to=$TODAY" \
    -H "Authorization: Bearer $TOKEN" | jq
# Expect: 31 days of daily rows, totals populated, top_pages ≤ 5.

# 2. Range too wide (>180 days).
curl -s "$VENUE/clubs/$CLUB/analytics/overview?from=2025-01-01&to=2026-12-04" \
    -H "Authorization: Bearer $TOKEN" | jq
# Expect: 400 { "code": "range_too_wide" }.

# 3. Bad date format.
curl -s "$VENUE/clubs/$CLUB/analytics/overview?from=yesterday&to=today" \
    -H "Authorization: Bearer $TOKEN" | jq
# Expect: 400 { "code": "bad_date" }.

# 4. No auth.
curl -s -o /dev/null -w "status=%{http_code}\n" \
    "$VENUE/clubs/$CLUB/analytics/overview?from=$FROM&to=$TODAY"
# Expect: status=401.
```

**Verified end-to-end against Naenae on 2026-12-04** — see backend commit `8489aa1`. Counter captured 3 smoke-test hits inside the test window; dashboard returned real `venue_bookings: 12`, `emails_sent: 6`, `active_members: 965` for the 30-day window.

---

## 7. Non-goals / what you will NOT get from this ship

- **No per-visitor tracking.** No cookies, no session ids, no fingerprinting. The dashboard shows aggregate counts, not "unique visitors".
- **No referrer / device / country / browser breakdown.** All third-party-analytics-style affordances are out of scope. If owners want that later, we layer Plausible / Fathom / GA on top with its own cookie + consent story.
- **No funnel attribution.** Views and conversions are parallel series — the chart doesn't claim "this pageview caused this booking". That would need per-visitor tracking.
- **No real-time / sub-daily granularity.** Daily buckets only. Conversion events are too low-volume for hourly to be meaningful.
- **No export button.** The JSON payload is the export.
- **No retention sweeper.** The counter table stays small by design; a cleanup job is premature optimisation.

---

## 8. Related briefs

- Brief 100 (`backend-site-analytics-brief`) — GA4/GTM tag settings + consent banner for the public site. Lives in the same module as this brief's handler (`src/handlers/club-analytics/index.js`), different sub-route.
- Brief 128 / 129 — same stack-split pattern (VenueStack hosts the route because CrmStack is at the 500-cap).
- Brief 131 — email sends counted by this dashboard (`emails_sent` series) come from the same `email_batches` + `member_communications` tables brief 131 extended.
- Brief 102 — personal signatures appended to emails. Independent of this chart.

---

## 9. Contact

Nev on `#torny-eng`. Mocking the §2 response shape in `AnalyticsCard.vue` is a good first step; flip to the live URL when the component's done.
