# Brief 135 — Expose `analytics` on the public `/site` payload

**Status:** ~~proposed~~ **SUPERSEDED 2026-12-03** — backend shipped the §5 extension on `TornyCrmStack` the same day this was scoped. The updated brief 100 confirms it: _"TornyCrmStack deployed with the extended `/public/clubs/{slug}/site` payload. Verified live against `naenae-bowling-club` + `melbourne-bowling-club`."_ Keeping this file for historical reference; do not implement. Any analytics gap after 2026-12-03 is likely a stale Nuxt dev-server cache — hard-refresh or restart the layout before investigating further.

~~**Status:** proposed. Finishes brief 100 §5, which was shipped only in part.~~

**Feature:** add an `analytics` key to the response from `GET /public/clubs/{slug}/site` so the public club sites can inject GA4 / GTM. The CRUD half of brief 100 is already live on VenueStack (we confirmed with a successful PATCH from the CRM on 2026-12-03), but the public payload on CRM_BASE hasn't been extended yet. Without the field in `/site`, the saved IDs never reach the browser and nothing lands in GA4.

**Prereq:** brief 100 §3 + §4 shipped (migration 178 on `clubs_data`, `GET` + `PATCH /clubs/{id}/analytics` on VenueStack, `settings:integrations` gate). Those are live.

**Related briefs:**
- Brief 100 §5 — the original spec of this exact field. Nothing new here; this brief just carves §5 out as a self-contained ship because the write path landed and the read path didn't.
- Brief 115 — footer config. Same pattern (per-club settings block on `/site`); use whatever glue code wires `footer` there.

---

## 1. The gap

Current `GET {CRM_BASE}/public/clubs/{slug}/site` response — top-level keys on `data`:

```
club, contact, hours, membership_tiers, cadence, first_year_discount,
events_upcoming, honour_board_recent, pages_enabled, pages, footer
```

**No `analytics` key.** The FE reads `site.analytics` and receives `undefined`, so `<AnalyticsHead>` mounts as a no-op and nothing injects into `<head>`. Verified from the live `__NUXT_DATA__` blob on the Nuxt-rendered Naenae page.

---

## 2. The ask

Extend the `/site` response so clubs with analytics configured expose their IDs to the public site. **Zero new endpoints**, zero new tables — the data is already in `clubs_data` from brief 100 §3.

### 2.1 When the club has nothing configured

Both IDs null AND cookie_banner false (defaults):

```jsonc
{
    "data": {
        "club": { ... },
        "analytics": null,
        ...
    }
}
```

Explicit `null`, not an omitted key. Lets the FE short-circuit the whole `<AnalyticsHead>` render in one branch.

### 2.2 When the club has anything configured

**At least one of** `ga4_measurement_id` / `gtm_container_id` is non-null, **OR** `cookie_banner` is true:

```jsonc
{
    "data": {
        "club": { ... },
        "analytics": {
            "ga4_measurement_id": "G-ABC123XYZ4",   // may be null if only GTM is set
            "gtm_container_id":   null,             // may be null if only GA4 is set
            "cookie_banner":      true
        },
        ...
    }
}
```

Shape matches brief 100 §5 verbatim. Three fields, same keys the authed `GET /clubs/{id}/analytics` returns — minus `club_id` (public callers already know which slug they queried).

### 2.3 Rule for "is there anything configured?"

Any of these makes `analytics` non-null:

```sql
analytics IS NOT NULL
  WHERE ga4_measurement_id IS NOT NULL
     OR gtm_container_id   IS NOT NULL
     OR analytics_cookie_banner = true
```

A club that just flipped the cookie banner on (without pasting any IDs) still gets a non-null `analytics` block with both IDs `null` and `cookie_banner: true`. The FE renders no scripts but still shows the consent bar — useful for owners who want baseline consent chrome even before they've pasted an ID.

---

## 3. Public, not authed

`/public/clubs/{slug}/site` has no auth (it's the renderer path). The analytics values are already safe to surface publicly — GA4 Measurement IDs and GTM container IDs are designed to be seen by every visitor in page source. No PII, no secrets, no leak.

The server-side regex validation on brief 100 §4.2 guarantees the strings landing in the payload match `^G-[A-Z0-9]{8,10}$` / `^GTM-[A-Z0-9]{7,8}$`. The FE still escapes before injecting (defence in depth), but the values arriving from this endpoint can be trusted structurally.

---

## 4. Cache + revalidation

Brief 100 §4.2 already notes: on any successful PATCH `/clubs/{id}/analytics`, the backend fires `revalidateClubSite({ purge: 'all', reason: 'settings.analytics_updated' })`. That revalidation rebuilds the `/site` cache — which is exactly where this new field lives. So the moment §2 of this brief ships, the existing revalidate hook from brief 100 PATCH is already correct; nothing new to wire.

---

## 5. Verification

```bash
CRM="https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod"

# Club with nothing configured
curl -s "$CRM/public/clubs/kelburn-bowls/site" | jq '.data.analytics'
# → null

# Club with GA4 set (use whichever slug has data today)
curl -s "$CRM/public/clubs/naenae-bowling-club/site" | jq '.data.analytics'
# → { "ga4_measurement_id": "G-...", "gtm_container_id": null, "cookie_banner": true }

# Confirm the key is always present (either value or null)
curl -s "$CRM/public/clubs/naenae-bowling-club/site" | jq '.data | has("analytics")'
# → true
```

---

## 6. Pass criteria

- ✓ `/public/clubs/{slug}/site` response always has a top-level `analytics` key on `data`.
- ✓ When all three source columns are at their defaults, `analytics === null`.
- ✓ Otherwise `analytics` is an object with `ga4_measurement_id`, `gtm_container_id`, `cookie_banner` — same shape as the authed GET.
- ✓ A PATCH on the authed endpoint invalidates the public cache (via existing `revalidateClubSite` hook — already wired by brief 100 §4.2).

---

## 7. Non-goals

- No change to the authed `GET` / `PATCH /clubs/{id}/analytics` on VenueStack — those are correct.
- No new permission gate — the public payload has always been public.
- No preview-mode handling — the FE already suppresses the whole analytics block when `?preview=1` is in the URL (brief 100 §7.4). Backend emits the field unconditionally.
- No analytics data **reporting** inside the CRM — that's a GA4 Data API story, separate brief. This is just ingestion wiring.

---

## 8. Contact

Nev on Slack (`#torny-eng`). Small, surgical change — one shaping function in the `/site` handler to project the three columns into the response envelope. Matches the pattern already used for `footer` (brief 115). Should ship same day.
