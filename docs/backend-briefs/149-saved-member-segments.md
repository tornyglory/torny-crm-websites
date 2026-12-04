# Brief 149 — Saved member segments (club-wide)

> **STATUS — FE SHIPPING FIRST.** The Members page + Compose recipient picker both land with segments backed by `localStorage` in the admin's browser. Once this brief ships we swap one composable (`useSegments`) over to the API in a follow-up PR. **No FE surface changes on the swap** — the composable's shape is designed to match the API contract 1:1.

**Prereq:** none (depends on brief 143's filter plumbing but that's already live).

**Related briefs:**
- Brief 143 — members pagination (serves the filtered list once a segment is applied).
- Brief 144 — season picker (season_id is part of the saved filter shape).
- Brief 105 — custom facets (facet filters are part of the saved filter shape too).
- Brief 148 — custom-facet reads + writes on members (the facet keys we're persisting).

---

## 1. Why

A segment is a **saved filter query** against the member list. Admins set up a filter they'd reuse — "2026 Pennant Squad A", "Life members", "First-year players who haven't paid" — name it, and it shows up in two places:

1. **Members page**: a "Load segment" dropdown applies the saved filter to the roster.
2. **Compose campaign** (Step 1 — Recipients): alongside the existing presets, each segment becomes a one-click audience target. The compose step sends the filter straight through to the bulk-email endpoint's recipient resolver.

Segments are **club-wide** (every admin on the club sees the same list), **auto-updating** (filter re-runs live each time it's applied, so a new Grade A player automatically lands in the next email), and are **saved filter queries, not static lists** of user ids.

---

## 2. Data model

A segment is a thin row — all the interesting shape is the filter payload stored as JSON.

```sql
CREATE TABLE member_segments (
    segment_id   BIGINT PRIMARY KEY AUTO_INCREMENT,
    club_id      BIGINT NOT NULL,
    name         VARCHAR(80) NOT NULL,
    filters      JSON NOT NULL,
    created_by   BIGINT NOT NULL,       -- users.user_id
    created_at   DATETIME NOT NULL,
    updated_at   DATETIME NOT NULL,
    deleted_at   DATETIME NULL,
    INDEX idx_club (club_id, deleted_at),
    FOREIGN KEY (club_id) REFERENCES clubs_data(id),
    FOREIGN KEY (created_by) REFERENCES users(user_id)
);
```

`name` is unique per `(club_id, deleted_at IS NULL)` — no two active segments share a name within a club. Soft-delete so admins can recover a segment they bin by mistake (a 30-day sweeper purges for real).

### 2.1 The `filters` JSON shape

Matches `ListRosterParams` from `packages/api-client/src/resources/members.ts` 1:1 so the same filter can be sent straight to `GET /clubs/:id/members` without translation:

```jsonc
{
    "status":               "active",                                    // optional — 'all' | 'active' | 'pending' | 'lapsed' | 'lead'
    "role":                 null,                                        // optional — 'owner' | 'admin' | 'member' | 'player'
    "search":               null,                                        // optional — case-insensitive string
    "membership_type_slug": ["social-member", "playing-member"],         // optional — comma-list of tier slugs; the literal 'none' matches tier-less
    "season_id":            9,                                           // optional — scope payment column + lapsed/active to this season (brief 144)
    "exclude_revoked":      true,                                        // optional — default false
    "facets":               {                                            // optional — brief 105 + 148 custom-facet filters
        "seat":           ["board"],
        "playing_level":  ["grade-a", "grade-b"]
    },
    "sort":                 "-joined_at"                                 // optional — brief 143 §2.1
}
```

**Validation on write:**
- `status` ∈ the roster's accepted values; unknown → 400 `invalid_filter_shape`.
- `facets` keys must be active facet slugs on the club; unknown → 400 `invalid_facet_slug` (echo offending slug in the body).
- `season_id` must belong to the club; cross-club → 400 `invalid_season_id`.
- `sort` must be a known key (brief 143 §2.1); unknown → 400 `invalid_sort`.

Unknown fields pass through silently — forward-compat for future `ListRosterParams` additions without a 400 wall.

---

## 3. Base URL cheat sheet

| Endpoint | Method | Base URL |
|---|---|---|
| `/clubs/{club_id}/segments` | `GET`, `POST` | `CRM` (`https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod/`) |
| `/clubs/{club_id}/segments/{segment_id}` | `GET`, `PATCH`, `DELETE` | `CRM` |

---

## 4. Endpoints

### 4.1 `GET /clubs/:cid/segments`

Lists active segments for the club, ordered by `updated_at DESC` so the most-recently-touched one ranks first. Admin+ auth; no additional permission needed.

```jsonc
{
    "status": "success",
    "data": {
        "segments": [
            {
                "segment_id": 12,
                "name":       "2026 Pennant Squad A",
                "filters":    { "facets": { "seat": ["player"], "playing_level": ["grade-a"] } },
                "created_by": { "user_id": 8,  "name": "Nev Rodda" },
                "created_at": "2026-11-18T06:12:04Z",
                "updated_at": "2026-12-02T20:04:58Z"
            }
        ]
    }
}
```

### 4.2 `POST /clubs/:cid/segments`

```jsonc
{
    "name":    "Life members",
    "filters": { "facets": { "seat": ["life"] } }
}
```

Response (201) is the created row in the same shape as a list row. 400 shape errors per §2.1. 409 `name_in_use` when the admin picks a name that's already taken (case-insensitive match).

### 4.3 `PATCH /clubs/:cid/segments/:segment_id`

Partial update — send only what's changing. Admins can rename a segment and/or update the filter payload. Every PATCH bumps `updated_at` so the segment surfaces first in the dropdown.

```jsonc
{
    "name":    "Pennant Squad A — 2027",
    "filters": { "facets": { "seat": ["player"], "playing_level": ["grade-a"] } }
}
```

### 4.4 `DELETE /clubs/:cid/segments/:segment_id`

Soft delete — row stays in the table with `deleted_at = NOW()`. A nightly sweeper purges rows older than 30 days. `GET` excludes deleted; `POST` can reuse a deleted name immediately (rare but allowed).

### 4.5 Error codes (shared)

| HTTP | code | When |
|---|---|---|
| 400 | `name_missing` | name empty / whitespace-only |
| 400 | `name_too_long` | name > 80 chars |
| 400 | `invalid_filter_shape` | filters payload doesn't parse / has an unknown enum value |
| 400 | `invalid_facet_slug` | filters.facets uses a slug not in the club's active facets. Body includes `slug` |
| 400 | `invalid_season_id` | season_id doesn't belong to the club |
| 400 | `invalid_sort` | sort value not in the §143 §2.1 accepted set |
| 401 | `unauthenticated` | — |
| 403 | `forbidden` | caller not admin+ on the club |
| 404 | `not_found` | segment_id not on this club (includes soft-deleted) |
| 409 | `name_in_use` | create or rename collides with an active segment name |

---

## 5. Compose integration (no changes on your side, FYI)

The compose bulk-email endpoint already accepts a `recipients` shape that mirrors `ListRosterParams`. When an admin picks a segment in the Compose picker, the FE sends the segment's `filters` payload directly as the recipient resolver — no new API needed on your side. Same filter JSON, same recipients, same tokens. The segment entity only exists to persist + name the filter; it doesn't change how recipients get resolved for an email.

---

## 6. Verification

```bash
CRM="https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod"
TOKEN="…admin+ JWT…"
CLUB=5

# 1. Create a segment
curl -s -X POST "$CRM/clubs/$CLUB/segments" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Life members","filters":{"facets":{"seat":["life"]}}}' \
  | jq '.data | {segment_id, name, filters}'
# → { "segment_id": N, "name": "Life members", "filters": { "facets": { "seat": ["life"] } } }

# 2. List
curl -s "$CRM/clubs/$CLUB/segments" -H "Authorization: Bearer $TOKEN" \
  | jq '[.data.segments[] | {segment_id, name, updated_at}]'

# 3. Rename
SEG_ID=…
curl -s -X PATCH "$CRM/clubs/$CLUB/segments/$SEG_ID" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Honorary + Life members"}' \
  | jq '.data.name'
# → "Honorary + Life members"

# 4. Apply as a roster filter — same JSON body as the segment's filters
curl -s "$CRM/clubs/$CLUB/members?facet_seat=life" \
  -H "Authorization: Bearer $TOKEN" \
  | jq '.data.pagination.total_items'

# 5. Duplicate name → 409
curl -s -X POST "$CRM/clubs/$CLUB/segments" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Honorary + Life members","filters":{"facets":{"seat":["life"]}}}' \
  | jq '.code'
# → "name_in_use"

# 6. Soft delete
curl -s -o /dev/null -w "%{http_code}\n" -X DELETE "$CRM/clubs/$CLUB/segments/$SEG_ID" \
  -H "Authorization: Bearer $TOKEN"
# → 204

# 7. Deleted segments don't appear in list
curl -s "$CRM/clubs/$CLUB/segments" -H "Authorization: Bearer $TOKEN" \
  | jq '.data.segments | map(.segment_id) | index('$SEG_ID') // "not present"'
# → "not present"
```

---

## 7. Pass criteria

- ✓ Create / list / rename / delete round-trip against the schema.
- ✓ `name` unique per `(club, active)`; collision returns 409.
- ✓ `filters` passthrough: whatever JSON you POST comes back untouched on GET (apart from stripped unknown root keys that'd never survive a `ListRosterParams` round-trip).
- ✓ Invalid facet slug / season id / sort are rejected with a specific code.
- ✓ Soft delete keeps the row; sweeper hard-deletes after 30 days.
- ✓ The FE's localStorage fallback and the API's response share the same TS types — no interface churn on the eventual swap.

---

## 8. Non-goals

- Per-admin segments (private to one admin). All segments are club-wide.
- Scheduled / recurring segment runs (e.g. "email everyone in segment X every Monday"). Out of scope; cron-driven email is a separate conversation.
- Nested segments or boolean composition (`segmentA AND NOT segmentB`). The filter JSON is flat.
- Public read access. Owner / admin / member roles can read + write; player cannot.
- Permission flag `members:segments` or similar — segments inherit from the member-write gate.

---

## 9. FE migration plan (reference)

When this brief ships:

1. FE's `useSegments(clubId)` composable has one local function that today reads/writes `localStorage[torny.segments.club.<cid>]`. Swap that one function to call the API. No consumer surface changes.
2. On first boot after the swap, the FE reads localStorage once, POSTs any existing local segments to the API (if the admin has write access), then stops touching localStorage. Avoids a day-zero data loss.
3. Delete the localStorage fallback a release later.

Estimated effort on our side after you ship: half a day for the composable swap + migration script. Tests + Members / Compose consumers already in place — no UI work needed.

---

## 10. Contact

Nev on Slack (`#torny-eng`). FE is live with the localStorage stub so admins can already use segments in a single-browser workflow. Backend work makes them cross-device + cross-admin.
