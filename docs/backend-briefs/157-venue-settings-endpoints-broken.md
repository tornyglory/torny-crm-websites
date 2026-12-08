# Brief 157 — Venue packages settings endpoints broken for live club

**Feature:** fix two Venue-stack endpoints that are blocking every
venue-hire pause / resume workflow for an existing production club
(naenae-bowling-club, `clubs_data.id = 5`).

**Status:** backend not started. Reproduced today against prod
(Dec 8 2026). End-user symptom: admin flips "Accept venue bookings"
to OFF in the CRM website editor, reloads `/venue-hire/book` on the
public site, the wizard is still rendered and accepting bookings.
Investigation shows the FE never receives the flag because the two
endpoints behind it are both broken.

**Related briefs:**
- brief 73 — the venue_packages_settings table + public response
  shape. Context for the field this brief is trying to reach.
- brief 109 — current `settings.is_active` behaviour on the public
  venue-packages endpoint. Same field, different symptom.
- brief 110 — subdomain vs slug drift; may be relevant to the public
  404 (the club has `slug = "naenae-bowling-club"` and the subdomain
  matches, but a lookup join may still be mismatched).

---

## 1. Reproduction

### 1.1 Admin GET → 500

```
GET /clubs/5/venue-packages/settings
   Authorization: Bearer <admin JWT for felicity@seadigital.co.nz, scope = clubs_data.id=5>

← 500 {
    "status":  "error",
    "code":    "internal",
    "message": "Internal server error",
    "details": "Unknown column 'NaN' in 'where clause'"
}
```

The "Unknown column 'NaN'" SQL fragment implies a numeric parameter
is being parsed to `Number('')` somewhere upstream of the query. The
path param itself is `5` (a valid integer) — the drift is further
in. Likely a session-scoped lookup (eg. `club_id` from JWT claims
resolved as NaN) interpolated into the WHERE clause.

Called from `apps/crm/src/views/venue-packages/VenuePackageSettingsView.vue`
(onMounted → `venuePackagesApi.getSettings(cid)`) and now from the
new Website editor inspector toggle on the VenueBookingBlock
(brief 155's companion).

### 1.2 Public GET → 404

```
GET /public/clubs/naenae-bowling-club/venue-packages

← 404 (body opaque / empty)
```

Called from `packages/content-blocks/src/blocks/VenueBookingBlock.vue`
(`loadFetchedPackages` when `fetchPackages: true` — the live
`/venue-hire/book` page uses this flag). On 404 the block silently
falls back to the hardcoded fallback props and `fetched.value` stays
null — so `venueDisabled = fetched.value?.isActive === false` is
always `false`, and no FE-side pause path works even if the admin
had successfully saved `is_active = false`.

---

## 2. Scope / impact

For every club where **either** endpoint fails:

- Admin CRM Settings → Venue packages → Settings page can't load
  (500 from §1.1). Entire settings form is unusable.
- New inspector toggle in the Website editor silently fails: load
  times out / errors and the switch disables itself (FE guards on
  `venueBookingsOpen === null`).
- Public `/venue-hire/book` on the live site renders the wizard
  regardless of the admin flag (§1.2 404 → fetched state stays
  null → `isActive === false` is never reached).
- Per-block `bookingsPaused` prop (the sibling feature) still works
  because it's a FE-only prop stored on the layout JSON — but only
  for blocks the admin drops on a *CRM-authored* page, not the
  standalone `/venue-hire/book` route.

Any club with a healthy `venue_packages_settings` row on brief 73's
baseline shape is unaffected.

---

## 3. Suggested fixes

### 3.1 `/clubs/:id/venue-packages/settings` — the 500

Trace where `NaN` enters the SQL. Candidate paths:

1. **JWT club-scope claim** parsed as `Number(claim)` without a
   null-guard. If the JWT has multiple club scopes and the lookup
   walks them, a missing one would coerce to NaN.
2. **Path param coercion**: `req.params.club_id` comes in as string
   `"5"`; `Number("5")` is 5, but `Number("")` is NaN. If the route
   is matched incorrectly (wrong order) the path param might be
   empty.
3. **Lazy-upsert insert path**: brief 73 notes this endpoint
   lazy-upserts on first GET. If the upsert runs `INSERT ... WHERE
   club_id = ${some_derived_id}` with the derived id missing, this
   is the matching symptom.

Expected behaviour on GET:
- Returns 200 with the row's current settings, or
- Returns 200 with defaults (`deposit_percent: 15,
  balance_due_days_before: 14, is_active: true, platform_fee_percent: 5`)
  and inserts a row for the club on first touch (brief 73 §4).

### 3.2 `/public/clubs/:slug/venue-packages` — the 404

Expected behaviour:
- Returns 200 with the full response payload (packages + settings)
  for any club with a `venue_packages_settings` row.
- Returns 200 with defaults + empty packages array for clubs that
  haven't configured venue packages yet — so the FE always has a
  settings object to key off.
- 404 is only correct for an unknown slug (no matching club).

For the Naenae case, the club exists. Either the slug lookup is
case-sensitive against a differently-cased slug, or it's requiring
a `venue_packages_settings` row to exist before responding (should
not).

---

## 4. Verification

After the fix:

- `GET /clubs/5/venue-packages/settings` returns 200 with the
  settings row (lazy-upserted if absent).
- `GET /public/clubs/naenae-bowling-club/venue-packages` returns
  200 with `settings.is_active` reflecting the current admin flag.
- Toggling the new "Accept venue bookings" switch in the CRM
  website editor inspector:
  1. Saves successfully (admin PATCH returns 200).
  2. Immediately reflects in the next public GET.
  3. Causes `/venue-hire/book` on the live site to render the
     "Temporarily unavailable" card instead of the wizard, without
     a code deploy.

---

## 5. Non-goals

- **No new fields.** `settings.is_active` already exists (brief 73).
- **No new endpoints.** Just fix the two existing ones.
- **No FE change needed** once the backend lands — the inspector
  toggle + block's fetched-settings read path are already wired.
