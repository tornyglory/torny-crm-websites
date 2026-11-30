# Brief 128 — Sport-agnostic honour-board formats & default categories

> **STATUS — PHASES 1 + 2 SHIPPED 2026-11-30** (commits `7560f7e`, `3558b38`).
>
> Clubs can own their own custom formats (XI / Senior Seven /
> Service Award) alongside the global sport-scoped presets. The
> empty-state "Seed standard categories" button is now driven off
> a per-sport preset table instead of the hard-coded bowls list, so
> product can onboard a new sport by migrating preset rows — no
> code deploy required.
>
> **Base URL:** everything in this brief lives on **TornyVenueStack**
> (`https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod/`).
> ⚠️ **Not** the SAM API at `ieg3lhlyy0...` — that one is the login /
> register / etc. surface and has no honour-board routes. Hitting it
> gets you a 403 "MissingAuthenticationToken" (API Gateway's response
> for unmatched paths) which the browser misreads as a CORS failure.
> The original GET also lives on TornyCdkStack at `s3vagc0pma...` and
> still works, but there's no reason for the FE to use it now that
> every method sits on VenueStack.
>
> **Prereq chain closed:** honour-board tables, the sport linkage,
> and seedDefaults all existed before this brief; `clubs_data.sport`
> is the FK — no new column on `clubs` was needed.

**Scope shipped (Phase 1):**
- `ALTER honour_board_formats` — `club_id` + `deleted_at`, unique constraint widened to `(sport_id, club_id, code)` so a club-owned row can override a global on the same code.
- `GET /clubs/{club_id}/honour-board-formats` — extended. Returns the union of (global presets for the club's sport + cross-sport `sport_id IS NULL` rows) + (club-owned customs). Deduped by code, club-owned wins on clash. Every row carries `club_id` + `is_editable` for the FE to render the edit/delete affordances.
- `POST /clubs/{club_id}/honour-board-formats` — create a club-owned custom format.
- `PATCH /clubs/{club_id}/honour-board-formats/{format_id}` — rename / recode / repopulate `player_count` / toggle `is_active`. Only works on club-owned rows.
- `DELETE /clubs/{club_id}/honour-board-formats/{format_id}` — soft-delete. Refuses with `409 format_in_use` when any `club_honour_categories` row still points at the format.

**Scope shipped (Phase 2):**
- `CREATE TABLE honour_board_category_presets` — per-sport standard-category seed data. Bowls seeded with the 11 rows the old `seedDefaults` code was emitting.
- `GET /clubs/{club_id}/honour-board/category-presets` — feeds the new "Add standard categories" multi-select. Returns `{ sport_id, sport_label, presets: [...] }` or `{ sport_id: null, sport_label: null, presets: [] }` if the club has no sport set or the sport has no presets yet.
- `POST /clubs/{club_id}/honour-board/categories/apply-presets` — materialises selected presets into `club_honour_categories`. Returns `{ created, skipped }`.
- Legacy `POST /clubs/{club_id}/honour-categories/seed-defaults` — kept alive. Now reads the same preset table and applies every active preset for the club's sport. Same response shape. Safe for the FE to flip over to `apply-presets` on launch; removal of the legacy path is a follow-up.

**Deviations from the original brief:**
- Brief §2.3 proposed a new `primary_sport_id` column on `clubs`. Not needed — the existing `clubs_data.sport → sports.sport_id` linkage works and both honour-board handlers already use it. Brief §7 open-question #1 is closed.
- Paths for Phase 2 use `/honour-board/category-presets` and `/honour-board/categories/apply-presets` exactly as the brief specifies — the write routes for formats are at the sibling `/honour-board-formats` path per the existing convention.

---

## 1. Base URL cheat sheet

Everything below resolves against **`VENUE_BASE`** = `https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod`.

| Endpoint | Method |
|---|---|
| `/clubs/{club_id}/honour-board-formats` | `GET` |
| `/clubs/{club_id}/honour-board-formats` | `POST` |
| `/clubs/{club_id}/honour-board-formats/{format_id}` | `PATCH` |
| `/clubs/{club_id}/honour-board-formats/{format_id}` | `DELETE` |
| `/clubs/{club_id}/honour-board/category-presets` | `GET` |
| `/clubs/{club_id}/honour-board/categories/apply-presets` | `POST` |
| `/clubs/{club_id}/honour-categories/seed-defaults` *(legacy)* | `POST` (lives on `CDK_BASE` `s3vagc0pma...` — kept for backwards compatibility) |

---

## 2. Formats (Phase 1)

### 2.1 GET — list formats visible to the club

```
GET /clubs/{club_id}/honour-board-formats
```

**Auth:** any authed member of the club (same as the existing endpoint).

**Response:**

```json
{
    "status": "success",
    "data": [
        {
            "format_id": 1,
            "sport_id": 1,
            "club_id": null,
            "code": "singles",
            "label": "Singles",
            "player_count": 1,
            "sort_order": 10,
            "is_active": 1,
            "is_editable": false
        },
        {
            "format_id": 42,
            "sport_id": 1,
            "club_id": 5,
            "code": "service-award",
            "label": "Service Award",
            "player_count": null,
            "sort_order": 120,
            "is_active": 1,
            "is_editable": true
        }
    ]
}
```

- `club_id === null` → **global preset**. Read-only to clubs. Render without edit/delete affordances.
- `club_id === :club_id` → **club-owned custom**. Show edit/delete buttons gated on `is_editable`.
- Dedup already happens server-side — if a club-owned row shares a `code` with a global, you only get the club-owned row back.
- Soft-deleted + `is_active = 0` rows are excluded.

### 2.2 POST — create a club-owned custom format

```
POST /clubs/{club_id}/honour-board-formats
```

**Auth:** `owner` or `admin` on the club + `honour_board:edit` permission. `401` or `403` otherwise.

**Request:**

```jsonc
{
    "label": "XI",
    "code": "xi",              // optional — slugified from label if omitted
    "player_count": 11,        // optional — null allowed for unsized formats
    "sort_order": null         // optional — appends to end (max(sort_order) + 10) if null
}
```

**201 response** — the full created row in the `GET` shape, with `is_editable: true`.

**Errors:**
- `400 bad_label` — label missing or > 60 chars.
- `400 bad_player_count` — not a positive integer.
- `400 bad_sort_order` — not an integer.
- `409 label_conflict` — case-insensitive label match against an existing club-owned row.
- `409 code_conflict` — code match against an existing club-owned row. Codes can still collide with globals (that's the override mechanism).

### 2.3 PATCH — rename / retune a club-owned format

```
PATCH /clubs/{club_id}/honour-board-formats/{format_id}
```

**Auth:** same as POST.

**Request** — any subset of `label`, `code`, `player_count`, `sort_order`, `is_active`. `player_count` accepts `null` to unset.

**Errors:**
- `400 empty_patch` — no updatable fields provided.
- `403 preset_readonly` — attempting to edit a global preset.
- `404 not_found` — format doesn't exist or is already soft-deleted.
- Same `400` / `409` validation errors as POST.

### 2.4 DELETE — soft-delete a club-owned format

```
DELETE /clubs/{club_id}/honour-board-formats/{format_id}
```

- `204 No Content` on success. Row is marked `is_active = 0` and `deleted_at = NOW()`.
- `403 preset_readonly` — attempting to delete a global preset.
- `404 not_found` — format doesn't exist or already deleted.
- `409 format_in_use` — some `club_honour_categories` row still points at this format. Response body:

  ```json
  {
      "status": "error",
      "code": "format_in_use",
      "message": "Reassign the 3 categories using this format before deleting",
      "data": { "category_count": 3 }
  }
  ```

  Use `data.category_count` to drive the "Reassign {n} categories first" copy.

---

## 3. Category presets (Phase 2)

### 3.1 GET — presets available for this club's sport

```
GET /clubs/{club_id}/honour-board/category-presets
```

**Auth:** any authed member of the club.

**Response — club has a sport with presets:**

```json
{
    "status": "success",
    "data": {
        "sport_id": 1,
        "sport_label": "Lawn Bowls",
        "presets": [
            { "preset_id": 1,  "name": "Men's Singles",   "format_code": "singles", "gender": "mens",   "description": null, "sort_order": 10 },
            { "preset_id": 2,  "name": "Men's Pairs",     "format_code": "pairs",   "gender": "mens",   "description": null, "sort_order": 20 },
            ...
        ]
    }
}
```

**Response — club has no sport, or the sport has no presets yet:**

```json
{
    "status": "success",
    "data": {
        "sport_id": null,
        "sport_label": null,
        "presets": []
    }
}
```

FE fallback for `presets: []`: hide the multi-select, show something like *"No standard set is available for your sport yet — add categories manually below."*

### 3.2 POST — apply selected presets

```
POST /clubs/{club_id}/honour-board/categories/apply-presets
```

**Auth:** `owner` or `admin` + `honour_board:edit`.

**Request:**

```json
{ "preset_ids": [1, 2, 3, 4] }
```

**201 response:**

```json
{
    "status": "success",
    "data": {
        "created": [
            { "category_id": 101, "name": "Men's Singles" },
            { "category_id": 102, "name": "Men's Pairs" }
        ],
        "skipped": [
            { "name": "Men's Triples", "reason": "already_exists" }
        ]
    }
}
```

**`skipped` reasons:**
- `already_exists` — the club already has a category with this name (case-insensitive).
- `not_found` — preset id didn't resolve; FE shouldn't normally see this unless the preset table has drifted.
- `wrong_sport` — preset exists but belongs to a different sport than the calling club. Client-side filter should prevent this; backend enforces regardless.
- `format_missing` — preset references a `format_code` that isn't available for this club's sport. Shouldn't happen for the seeded bowls presets since all 4 codes exist. Could occur in the future if a club deletes a club-owned format and a preset still points at that code.

**Errors:**
- `400 bad_preset_ids` — request body missing / not an array / contains non-positive-integer.
- `401` / `403` — auth.

### 3.3 Legacy `seed-defaults` — keep it working, flip at your own pace

```
POST /clubs/{club_id}/honour-categories/seed-defaults
```

Still live. Same auth, same response shape as before. Internally applies every active preset for the club's sport. Response shape unchanged (object with `created` + `skipped`). Any FE code currently calling this keeps working. Removal of the legacy path is a follow-up ship once FE is confident `apply-presets` is landed everywhere.

---

## 4. FE suggestions (non-binding)

### 4.1 Format dropdown in the "Add a category" modal

The dropdown is populated by `GET /clubs/{club_id}/honour-board-formats` (unchanged URL, extended response). The dropdown:
- Groups by `is_editable` so club-owned rows cluster together (optional — the existing order works fine too).
- Last item is **"+ Add a new format…"** — opens an inline form. On save, POST to the new endpoint, refresh the list, auto-select the new row's `format_id`.
- Club-owned rows get a hover-reveal edit/delete icon (gated on `is_editable`). PATCH + DELETE land on the `VENUE_BASE` URL.

### 4.2 "Add standard categories" empty-state

1. On honour-board page open with zero categories, call `GET /category-presets`.
2. If `presets.length > 0`, render a modal: title "Standard {sport_label} categories", pre-checked multi-select.
3. "Add selected" → `POST /apply-presets` with checked `preset_ids`.
4. Report `created` + `skipped` counts in a toast.
5. If `presets.length === 0`, hide the "Standard set" CTA and show the fallback copy from §3.1.

### 4.3 Error surfacing

- `409 format_in_use` on DELETE — copy comes from `data.category_count`. Button label stays "Delete", confirm dialog text says "Reassign the N categor{y|ies} using this format first."
- `409 label_conflict` / `409 code_conflict` on POST/PATCH — inline field errors.
- `403 preset_readonly` — should never happen in the UI because global rows render without edit/delete affordances. If it fires, it's a bug — log it.

### 4.4 `player_count` is a number, not a string

Validation lives in the handler: `player_count` must be a JSON integer ≥ 1 or `null`. Don't `.trim()` it or stringify it — pass the raw number from your form. If the field is empty, send `null` (unsized format, e.g. Service Award).

---

## 5. Verification

```bash
VENUE=https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod
# GET now lives on VENUE too — the older CdkStack path is left as a fallback for non-browser callers.
TOKEN=<admin JWT for a club you own>
CLUB=5

# 1. GET the format dropdown.
curl -s "$VENUE/clubs/$CLUB/honour-board-formats" -H "Authorization: Bearer $TOKEN" | jq
# Expect: bowls formats (sport_id=1) + "Other" (sport_id=null). is_editable: false on all.

# 2. Create a club-owned custom.
curl -s -X POST "$VENUE/clubs/$CLUB/honour-board-formats" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"label":"XI","player_count":11}' | jq
# Expect: 201 with is_editable: true.

# 3. GET again — new row shows up.
curl -s "$VENUE/clubs/$CLUB/honour-board-formats" -H "Authorization: Bearer $TOKEN" | jq '.data[] | select(.is_editable)'

# 4. List presets for this club's sport.
curl -s "$VENUE/clubs/$CLUB/honour-board/category-presets" -H "Authorization: Bearer $TOKEN" | jq
# Expect: sport_id: 1, sport_label: "Lawn Bowls", 11 bowls presets.

# 5. Apply the first two.
PIDS=$(curl -s "$VENUE/clubs/$CLUB/honour-board/category-presets" -H "Authorization: Bearer $TOKEN" | jq '[.data.presets[0].preset_id, .data.presets[1].preset_id]')
curl -s -X POST "$VENUE/clubs/$CLUB/honour-board/categories/apply-presets" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d "{\"preset_ids\": $PIDS}" | jq
# Expect: 201 with created: [2 rows], skipped: [].

# 6. Apply again — now skipped.
curl -s -X POST "$VENUE/clubs/$CLUB/honour-board/categories/apply-presets" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d "{\"preset_ids\": $PIDS}" | jq
# Expect: 201 with created: [], skipped: [{reason: 'already_exists'}, ...].
```

---

## 6. Non-goals + future work

**Non-goals shipped:**
- No admin UI for editing the per-sport preset list. Changes land via migration for now.
- No reorder endpoint for presets or formats. `sort_order` is a column, PATCH it.
- No bulk-rename of club_honour_categories when a format is renamed — categories keep their stored name.

**Future ships to expect:**
- Non-bowls preset content (cricket, netball, …) will land as additive migrations once product signs off the row-level content. The handler already handles empty sports correctly (`presets: []` + FE fallback).
- `/admin/sports/{sport_id}/honour-board-presets` CRUD so platform owners can tune the seed list per sport without a deploy — Brief 128 §6 step 4, P1.
- Legacy `seed-defaults` endpoint deletion. Flip the FE first; the endpoint's removal is a 1-line commit afterward.
- If multi-sport clubs become a thing, the honour-board stays single-sport-per-club via `clubs_data.sport`; a separate `club_sports` M:N would be its own brief.

---

## 7. Open questions closed by shipping

| Brief §7 Q | Answer |
|---|---|
| Sport linkage on a club | Use existing `clubs_data.sport → sports.sport_id`. No new column. |
| Club overriding a global preset by code | Allowed. The read-path dedup prefers club-owned on clash. |
| Admin preset edits retroactive to seeded clubs? | No — new seeds only. Existing clubs keep what they picked. |
| Service Award / unsized formats — `player_count` default | `NULL`. Matches brief 127 convention. |

---

## 8. Contact

Nev on `#torny-eng`. Preset content for a new sport = one migration + a product sign-off. Open a PR, I'll merge.
