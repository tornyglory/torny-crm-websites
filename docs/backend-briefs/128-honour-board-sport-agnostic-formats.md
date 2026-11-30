# Brief 128 — Sport-agnostic honour-board formats & default categories

**Status:** proposed. Not yet scoped on the backend roadmap.

**Feature:** let a club own its own set of **formats** (the "Singles / Pairs / Triples / Fours" dropdown in the Add-category modal) and have the **default category list** (what the "Seed standard categories" button creates) line up with the club's sport. Bowls clubs keep bowls defaults; cricket clubs get cricket defaults; netball clubs get netball defaults. Any club can add a bespoke format and point a category at it without waiting on a backend deploy.

**Why now:** brief 28 shipped with `honour_board_formats.sport_id` in place but every seeded format is bowls (`Singles / Pairs / Triples / Fours / Other`) and the `seedDefaults` endpoint hardcodes the bowls category set. That worked while every club was bowls. With non-bowls clubs onboarding next, the "Add category" modal's Format dropdown and the empty-state "Seed standard categories" button both produce wrong-sport junk the moment a cricket or netball club touches them.

**Prereq:** brief 28 live — `honour_board_formats` + `honour_board_categories` + `seedDefaults` all exist. Brief 105 live — the club's sport is derivable from the variant config (`vertical` + any future `primary_sport` field).

**Related briefs:**
- Brief 28 — honour-board CRUD. This brief extends the same tables; does not replace them.
- Brief 105 — variant config. Source of truth for "what sport is this club?" — this brief reads from it, never adds a parallel field on `clubs`.
- Brief 127 — honour-board bulk import. Depends on the category list being correct for the sport before an owner can map a CSV; this brief unblocks that for non-bowls clubs.

---

## 1. The two problems, concretely

### 1.1 Format dropdown is bowls-only

The "Add a category" modal (`HonourBoardView.vue`) renders a Format `<select>` populated by `GET /clubs/:id/honour-board-formats`. Every row today is bowls-sport. A cricket club adding a "Premiership XI" category has no matching format — they're forced to pick "Other" or leave it null, which breaks the team-size warning (§3.4 of brief 127) and the public-site format badge.

**What the owner needs:** type "XI" and pick a player count, click Add, and have that live as a club-scoped format they can reuse on the next category.

### 1.2 Seed-defaults button is bowls-only

The empty state ("Seed standard categories") calls `POST /clubs/:id/honour-categories/seed-defaults`. Backend seeds Men's Singles / Pairs / Triples / Fours + Women's variants + Mixed. A cricket club clicking that button gets 11 bowls categories they'll immediately delete.

**What the owner needs:** the button shows a preview of the relevant seed set for their sport (or a multi-select so they can pick which ones to apply), and the backend seeds the right ones.

---

## 2. Data model

### 2.1 `honour_board_formats` — add `club_id`

```sql
ALTER TABLE honour_board_formats
  ADD COLUMN club_id INT REFERENCES clubs(id) ON DELETE CASCADE,
  ADD COLUMN deleted_at TIMESTAMPTZ;
CREATE INDEX ON honour_board_formats (club_id) WHERE deleted_at IS NULL;
```

- `club_id IS NULL` → **global preset**, scoped by `sport_id`. Read-only to clubs; writable by platform admins (P1, not MVP).
- `club_id = 42` → **club-owned custom format**. Writable by `owner` / `admin` on that club. Deleting a custom format soft-deletes; fails with `409 format_in_use` if any `honour_board_categories` still reference it.

**What the dropdown shows per club:** the union of (global presets `WHERE sport_id = club_sport_id OR sport_id IS NULL`) + (club-owned `WHERE club_id = :club_id`). Deduped by `code`; club-owned wins on conflict so a club can override a global preset's label (e.g. "Pairs" → "Pairs (NZ Rules)"). Sorted by `sort_order ASC, label ASC`.

### 2.2 `honour_board_category_presets` — new table

```sql
CREATE TABLE honour_board_category_presets (
  id            BIGSERIAL PRIMARY KEY,
  sport_id      INT NOT NULL REFERENCES sports(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,            -- "Men's Singles" / "Premiership XI" / "Senior Seven"
  format_code   TEXT,                     -- resolves to a global format row at seed time
  gender        TEXT,                     -- 'mens' | 'womens' | 'mixed' | 'open' | null
  description   TEXT,
  sort_order    INT NOT NULL DEFAULT 0,
  UNIQUE (sport_id, name)
);
```

Seed this table via migration with one row per standard category per sport. Starter sports: `bowls` (the 11 current defaults), `cricket` (XI / Second XI / Women's XI / Under 18s / …), `netball` (Senior Seven / Reserve Seven / …). Exact seed content for non-bowls sports gets signed off before migration; the shape is the contract.

When the UI calls "seed defaults", backend looks up `sport_id = clubSportId` and converts each preset to a real `honour_board_categories` row for the club, resolving `format_code` → the matching global format's `format_id`.

**Why a table not a config file:** so platform admins can tune the seed list for a sport without a deploy. Admin UI is P1 (§6); migrations seed the initial rows.

### 2.3 `clubs` / variant — reading the sport

Brief 105's `variant.vertical` is what we have today, always `'club'`. Add a `primary_sport_id` or derive from a `sports` lookup — **out of scope for this brief**, but this brief *assumes* a stable path from a club to a sport id. If the path isn't ready, ship §2.1 (custom formats) only and defer §2.2 (sport-driven presets) until the sport linkage lands. Flag this in §7.

---

## 3. Endpoints

### 3.1 `GET /clubs/:club_id/honour-board-formats` — extend existing

Already live. Behaviour changes: returns the union described in §2.1 (global + club-owned), not every row in the table. Response shape unchanged — the frontend already renders whatever comes back.

Add one field per row so the modal can mark club-owned rows with an "edit" / "delete" affordance:

```json
{
  "format_id": 42,
  "sport_id": 7,
  "club_id": 318,            // null for global presets; set for club-owned
  "code": "xi",
  "label": "XI",
  "player_count": 11,
  "sort_order": 10,
  "is_active": 1,
  "is_editable": true         // convenience — true iff club_id === :club_id
}
```

### 3.2 `POST /clubs/:club_id/honour-board-formats`

Create a club-owned format.

```jsonc
// Request
{
  "label": "XI",
  "code": "xi",              // optional — defaults to slugify(label)
  "player_count": 11,        // optional — null for unsized formats (Service Award etc.)
  "sort_order": null         // optional — appends to end if null
}

// 201 — returns the created row in the §3.1 shape
```

Validation:
- `label` — required, 1..60 chars, unique per `(club_id, label)` (case-insensitive, soft-deleted rows ignored).
- `code` — lowercase kebab, unique per `(club_id, code)`; may collide with a global preset's code (club-owned wins the dedup, §2.1).
- `player_count` — integer ≥ 1 or null.

Errors: `400 bad_label` / `409 label_conflict` / `403 forbidden` / `401`.

### 3.3 `PATCH /clubs/:club_id/honour-board-formats/:format_id`

Rename / change player count / toggle `is_active`. Only works on `club_id = :club_id` rows; global presets return `403 preset_readonly`.

### 3.4 `DELETE /clubs/:club_id/honour-board-formats/:format_id`

Soft-delete a club-owned format. `204 No Content`.

- `409 format_in_use` if any `honour_board_categories` row still points at it. Response body: `{ "code": "format_in_use", "category_count": 3 }` so the UI can say "Reassign 3 categories first."
- `403 preset_readonly` on global presets.

### 3.5 `GET /clubs/:club_id/honour-board/category-presets`

New. Returns the preset list for the club's sport — fuel for a "pick which standard categories to add" multi-select in the empty state.

```json
{
  "status": "success",
  "data": {
    "sport_id": 7,
    "sport_label": "Cricket",
    "presets": [
      { "preset_id": 51, "name": "Premiership XI",   "format_code": "xi",  "gender": "mens",   "sort_order": 0 },
      { "preset_id": 52, "name": "Second XI",        "format_code": "xi",  "gender": "mens",   "sort_order": 1 },
      { "preset_id": 53, "name": "Women's XI",       "format_code": "xi",  "gender": "womens", "sort_order": 2 },
      { "preset_id": 54, "name": "Under 18s",        "format_code": "xi",  "gender": "open",   "sort_order": 3 }
    ]
  }
}
```

If the club's sport isn't resolvable (variant hasn't landed `primary_sport_id`), return `200` with `presets: []` and `sport_id: null` — the frontend falls back to "add categories one at a time" and hides the multi-select.

### 3.6 `POST /clubs/:club_id/honour-board/categories/apply-presets` — replaces `seedDefaults`

Picked by preset id, not a blind "seed everything" blast.

```jsonc
// Request
{ "preset_ids": [51, 52, 53, 54] }

// 200
{
  "status": "success",
  "data": {
    "created": [
      { "category_id": 91, "name": "Premiership XI" },
      { "category_id": 92, "name": "Second XI" }
    ],
    "skipped": [
      { "name": "Women's XI", "reason": "already_exists" }
    ]
  }
}
```

The legacy `POST /clubs/:club_id/honour-categories/seed-defaults` endpoint stays alive **for one release cycle** mapped to "apply all presets for this club's sport" so no in-flight bowls clubs break. Frontend flips to `apply-presets` on launch of this brief; the old endpoint gets deleted in a follow-up sweep.

---

## 4. Auth + rate limits

- All writes (`POST / PATCH / DELETE` formats, `apply-presets`): `owner` or `admin` on the target club. Otherwise `403`.
- Reads (`GET formats`, `GET category-presets`): same as existing honour-board reads — any authed member of the club.
- Rate limits: none at launch. Format edits are small, infrequent, owner-initiated.

---

## 5. Frontend plan

### 5.1 "Add a category" modal — Format dropdown

Replace the hardcoded `<select>` with a dropdown that lists the `GET /clubs/:id/honour-board-formats` union.

- Last item in the dropdown: **"+ Add a new format…"** — opens a small inline form (label + optional player count + Add button). On save, POST `/honour-board-formats`, refresh the dropdown, auto-select the new row.
- Each club-owned row gets a trailing edit / delete affordance (only when `is_editable: true`).
- "Other" preset stays as a global `sport_id = NULL` row so every sport sees it as a fallback.

### 5.2 "Seed standard categories" button → "Add standard categories"

Empty-state button (and the header's "+ Standard set" button) opens a new modal:

- Title: "Standard {sport_label} categories"
- Multi-select list of presets (all pre-checked by default).
- "Add selected" CTA → `POST .../categories/apply-presets`.
- Fallback copy when `presets: []`: "No standard set is available for your sport yet. Add categories manually — you'll be able to save your own presets soon."

### 5.3 "Manage formats" — later

A tiny settings subpage (or a modal from the honour-board header) that lists all editable formats + buttons to add/edit/delete. Nice to have, not launch-blocking — the inline "+ Add a new format…" in the Add-category modal covers 95% of the need.

---

## 6. Rollout plan

1. **Migration** — `ALTER honour_board_formats`, `CREATE honour_board_category_presets`, seed presets for `bowls` (copy the current `seedDefaults` list), stub `cricket` + `netball` with a minimal 3–5 row preset each (exact rows signed off with product before migration).
2. **Backend** — ship §3.1 (extended GET), §3.2–3.4 (format CRUD), §3.5 (`category-presets`), §3.6 (`apply-presets`). Keep `seedDefaults` live with the new behaviour: `apply-presets` for every preset of the club's sport.
3. **Frontend** — Add-category modal's Format dropdown becomes the extended endpoint, with the "+ Add a new format" affordance. Empty-state button opens the new multi-select modal.
4. **Admin preset editor (P1)** — `/admin/sports/:id/honour-board-presets` CRUD so platform owners can tune the seed list per sport without a deploy. Can wait.
5. **Delete legacy endpoint** — `POST /clubs/:id/honour-categories/seed-defaults` deprecated for one release, removed in a sweep.

---

## 7. Open questions

1. **Sport linkage on a club.** This brief assumes a stable `clubId → sportId` path, but the current `variant` only carries `vertical` (always `'club'`). Before §2.2 / §3.5 can ship, product needs to decide: new column on `clubs`, or a facet on variant, or a separate `club_sports` M:N? Recommend a single `primary_sport_id INT NULL REFERENCES sports(id)` on `clubs` as the simplest fit — honour-board filtering uses one id; multi-sport clubs are a later facet. Flag before building §2.2.
2. **Global-preset overrides from clubs.** §2.1 lets a club-owned format override a global preset's label by matching on `code`. Is that too permissive — should a club have to create a distinct code to override? Recommend allow the override (trust owners), flag in docs. Confirm.
3. **Preset editing scope for admins.** Should an admin be able to edit a sport's preset list AND have the change apply retroactively to clubs that already seeded, or only to new seeds? Recommend **new seeds only** — existing clubs keep what they picked. Confirm.
4. **Service Award / non-team formats.** Should "Life Member" / "Service Award" categories have `player_count: null` (unsized) or `1`? Recommend `null` — brief 127 already treats `null` as "any team size, warnings suppressed." Confirm.

---

## 8. Non-goals

- **No "sport switch" workflow.** A bowls club that re-registers as a tennis club does not get a magical format migration. Honour board is append-only; any migration is a support ticket.
- **No cross-club preset sharing.** Club A can't copy Club B's custom formats. Presets are sport-wide (admin-managed); customs are club-local.
- **No format reordering endpoint.** `sort_order` lives on each row; the admin preset editor uses PATCH. Reorder in the "Manage formats" subpage is drag-and-drop → PATCH-per-row. No bulk-reorder.
- **No per-category grade registry.** The screenshot shows a "Grade" dropdown (Open / A / B / …); that stays hardcoded for now — different brief if clubs want custom grades.
- **No automatic format inference from category name.** "Men's Pairs" doesn't auto-pick the Pairs format; the owner picks it in the modal. Any auto-guessing is a UI sugar later, not a backend concern.

---

## 9. Acceptance criteria

- [ ] `GET /clubs/:id/honour-board-formats` returns the union (global filtered by sport + club-owned), each row carries `is_editable`.
- [ ] `POST / PATCH / DELETE` endpoints on formats work per §3.2–3.4. Delete refuses with `409 format_in_use` when a category points at the format.
- [ ] `GET /clubs/:id/honour-board/category-presets` returns the presets for the club's sport, or `{ sport_id: null, presets: [] }` when unresolved.
- [ ] `POST .../categories/apply-presets` creates the selected categories and returns `created` + `skipped` arrays.
- [ ] Legacy `seedDefaults` still responds (for bowls clubs mid-flight) and seeds the same set.
- [ ] A cricket club (or whatever the first non-bowls sport is) can seed its own standard set and add a custom format in the Add-category modal in one session, no backend deploy required.
