# Brief 127 — Bulk honour-board entry import

> **STATUS — PROPOSED, CORRECTED FOR PROD SCHEMA 2026-12-01.**
>
> Reviewed against the actual repo. Corrections applied in-place; the
> original brief text is unchanged where I had no notes. Sections flagged
> ⚠️ were materially rewritten; sections flagged ✅ had all open questions
> closed in favour of ship-now defaults. Scope split pulled forward to
> §14 so the MVP boundary is unambiguous.
>
> **Key corrections rolled in:**
> - Entry tables are `club_honour_entries` / `club_honour_entry_players`,
>   not `honour_board_entries` / `honour_board_entry_players`.
> - FK target for `clubs` is `clubs_data(club_id)`, not `clubs(id)`.
> - DDL rewritten from Postgres to MySQL (ENUM, JSON, TIMESTAMP, INT
>   AUTO_INCREMENT) to match the established `member_imports` shape.
> - Audit log row on commit (§9 P1) deferred to a future brief — no
>   per-club admin audit stream exists today, and `platform_admin_audit`
>   is wrong shape for this.
> - Rate limit (§9) deferred — no rate-limit infrastructure in the repo;
>   admin-gated + 1000-row cap bounds blast radius enough for MVP.
> - §11 open questions closed with the ship-now answers from review.
> - New ⚠️ §15 — `plan` JSON blob can get large (~250 MB worst-case for
>   cricket XI imports); commit path reads row-by-row rather than
>   loading the whole blob into Lambda memory.
>
> **Prereq:** brief 28 live (categories + multi-player entries CRUD),
> briefs 07 / 09 live (member importer sets the preview/commit shape),
> brief 128 Phase 1 live (club-owned formats — the importer resolves
> against the union).
>
> **Target stack:** TornyVenueStack. TornyCrmStack and TornyCdkStack are
> both tight on the CFN 500-resource cap; VenueStack has room. Matches
> brief 128 Phase 1 + 2's landing pattern.

---

## 1. Base URL + auth

Same stack as brief 128's honour-board writes — **`VENUE_BASE`** =
`https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod`.

Bearer JWT. `owner` or `admin` role on the target club. `committee` and
`player` → `403`.

Rate limits: deferred for MVP (see §9 + §14). Payload cap of 1000 rows
per preview is enforced server-side as the blast-radius guard.

---

## 2. Data model — one new table + ALTERs on `club_honour_entries` ⚠️

Rewritten from Postgres to MySQL and renamed to match prod schema. Shape
mirrors `member_imports` (migration 076) so operational tooling that
already knows the member importer works unchanged here.

```sql
-- NEW: honour_board_imports — per-import state, 1h TTL, stores the
-- authoritative preview plan so commit is a pure materialisation.
CREATE TABLE honour_board_imports (
    id                   INT AUTO_INCREMENT PRIMARY KEY,
    club_id              INT NOT NULL,
    uploaded_by_user_id  INT NOT NULL,
    original_filename    VARCHAR(255) NULL,
    row_count            INT NOT NULL DEFAULT 0,
    will_create_count    INT NOT NULL DEFAULT 0,
    warning_count        INT NOT NULL DEFAULT 0,
    error_count          INT NOT NULL DEFAULT 0,
    status               ENUM('preview','committed','cancelled','expired')
                            NOT NULL DEFAULT 'preview',
    plan                 JSON NOT NULL,  -- authoritative resolutions from /preview
    created_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at           TIMESTAMP NOT NULL,   -- created_at + 1h
    committed_at         TIMESTAMP NULL,
    KEY idx_hbi_club (club_id, created_at),
    KEY idx_hbi_status_expiry (status, expires_at),
    CONSTRAINT fk_hbi_club     FOREIGN KEY (club_id)             REFERENCES clubs_data(club_id) ON DELETE CASCADE,
    CONSTRAINT fk_hbi_uploader FOREIGN KEY (uploaded_by_user_id) REFERENCES users(id)           ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- Tag imported entries so bulk-added rows are distinguishable from
-- hand-entered ones for support / undo / audit.
ALTER TABLE club_honour_entries
    ADD COLUMN source ENUM('manual','bulk_import') NOT NULL DEFAULT 'manual' AFTER sort_order,
    ADD COLUMN import_batch_id INT NULL AFTER source,
    ADD CONSTRAINT fk_che_import_batch FOREIGN KEY (import_batch_id)
        REFERENCES honour_board_imports(id) ON DELETE SET NULL,
    ADD KEY idx_che_import_batch (import_batch_id);
```

No change to `club_honour_entry_players` — the player rows inherit
source via their entry.

**Blast-radius note:** a drop + recreate of `honour_board_imports` loses
in-flight previews only. The ALTER on `club_honour_entries` is additive;
existing rows get `source = 'manual'`, `import_batch_id = NULL`, which
is the correct default.

---

## 3. CSV shape — two input modes, one backend contract

**Backend sees JSON, not CSV.** The ingestion contract (§4.1) is a JSON
`rows[]` where every row carries a `players: [{displayName, position}]`
array of any length. The frontend normalises whatever shape the owner
pastes into that uniform JSON. So "wide vs long CSV" is purely a
frontend-wizard concern; the backend stays sport-agnostic because it
only ever deals with the players array.

### 3.1 Wide mode — one row per entry

For sports / categories with small teams (bowls singles–fours, tennis
singles/doubles, golf pairs). Columns:

| CSV column (suggested header) | Required | Torny field |
|---|---|---|
| Category | yes | resolves to `category_id` (§6) |
| Year | yes | `year` (int) — or blank for undated (Life Members etc.) |
| Awarded date | no | `awarded_at` (ISO date) |
| Note | no | `note` (≤240 chars) |
| Runner-up | no | `runner_up` (≤255 chars) |
| Score | no | `score` (≤80 chars) |
| Player 1 | yes | first player's `display_name` |
| Position 1 | no | first player's position — free text per sport |
| Player 2 … Player N | no | add as many as the sport needs |
| Position 2 … Position N | no | position for each additional player |

The wizard auto-detects `Player 1 … Player N` columns up to whatever N
is in the spreadsheet — no hardcoded ceiling. A cricket XI gets 11
Player columns; a bowls fours gets 4.

### 3.2 Long mode — one row per player

For sports with large squads (cricket XI, netball 7, rugby/football
11+, hockey 11) where 22-column wide-mode spreadsheets get fragile.
Columns:

| CSV column | Required | Purpose |
|---|---|---|
| Category | yes | resolves to `category_id` |
| Year | yes | `year` |
| Entry key | yes | user-supplied disambiguator that groups player rows into one entry. Examples: `"2024-Premiership-XI"`, `"2019-Mens-A-Grade"`. Multiple players sharing a key = one honour entry. |
| Awarded date / Note / Runner-up / Score | no | repeated on every player row for the entry; wizard takes the first non-empty value and warns on disagreement |
| Player | yes | `display_name` for this player |
| Position | no | position for this player |

The wizard groups rows by `(Category, Year, Entry Key)`, builds one
JSON entry per group, and surfaces an `inconsistent_entry_metadata`
warning if (say) row 3 says `Runner-up: Team X` and row 4 says `Team Y`
for the same entry key.

### 3.3 Picking a mode

The wizard offers both as a radio on the "upload" step. Default is
**wide** (simpler for the bowls-dominant launch cohort). Owners of
team-sport clubs flip to long on step 1. Backend never sees the
difference — same `/preview` payload.

### 3.4 Format inference

The number of players the frontend assembles per row determines team
size. If the resolved category's `format_id → player_count` disagrees,
it's a **warning, not an error** (`team_size_mismatch`). Team size is
not capped. `format.player_count = null` (unsized formats like Service
Award) accepts any size.

---

## 4. `POST /clubs/:club_id/honour-board/import/preview`

Dry-run. Server resolves categories, matches players, writes a plan to
`honour_board_imports` with 1h TTL. No writes to the entries tables.

### 4.1 Request

```jsonc
{
  "rows": [
    {
      "rowNumber": 2,
      "category": "Men's Singles",
      "year": 1998,
      "awardedAt": "1998-11-14",
      "note": "First win since '87",
      "runnerUp": "B. Patel",
      "score": "21–18",
      "players": [
        { "sortOrder": 1, "displayName": "Arthur Keene", "positionName": null }
      ]
    },
    {
      "rowNumber": 3,
      "category": "Men's Fours",
      "year": 2001,
      "players": [
        { "sortOrder": 1, "displayName": "Arthur Keene", "positionName": "Skip" },
        { "sortOrder": 2, "displayName": "Peter Lau",    "positionName": "Third" },
        { "sortOrder": 3, "displayName": "Mani Patel",   "positionName": "Second" },
        { "sortOrder": 4, "displayName": "Toby Vercoe",  "positionName": "Lead" }
      ]
    },
    {
      "rowNumber": 4,
      "category": "Premiership XI",
      "year": 2024,
      "players": [
        { "sortOrder": 1,  "displayName": "A. Kumar",  "positionName": "Captain" },
        { "sortOrder": 2,  "displayName": "B. Smith",  "positionName": "Vice-Captain" }
        // …up to any N
      ]
    }
    // up to 1000 entries per call; frontend chunks at 500 for review UX
  ],
  "originalFilename": "honour-board-import.csv"
}
```

`positionName` is **free text** — the backend never validates its
contents against any controlled list.

Normalization done server-side before matching:
- `category` — trimmed. Case-insensitive match (§6).
- `displayName` — trimmed, collapsed whitespace. Preserved as-is in the stored entry.
- `year` — accepts `int` or numeric string; `null`/missing allowed.
- `awardedAt` — accepts `YYYY-MM-DD`; any other parse → row warning `invalid_awarded_at`, field dropped.

### 4.2 Response — 200

```jsonc
{
  "status": "success",
  "data": {
    "importId": 73,
    "expiresInMinutes": 60,
    "summary": {
      "totalRows": 412,
      "willCreate": 401,
      "warnings": 38,
      "errors": 11
    },
    "rows": [
      {
        "rowNumber": 2,
        "resolution": "new_entry",
        "resolvedCategory": {
          "categoryId": 14,
          "name": "Men's Singles",
          "matchedVia": "exact"
        },
        "year": 1998,
        "players": [
          {
            "displayName": "Arthur Keene",
            "matchedUserId": 812,
            "matchedVia": "exact_name",
            "position": "Skip"
          }
        ],
        "warnings": [],
        "error": null
      },
      {
        "rowNumber": 5,
        "resolution": "new_entry",
        "resolvedCategory": { "categoryId": 15, "name": "Men's Pairs", "matchedVia": "case_insensitive" },
        "players": [
          { "displayName": "John Smith", "matchedUserId": null, "matchedVia": "ambiguous",
            "candidates": [
              { "userId": 311, "name": "John Smith" },
              { "userId": 408, "name": "John Smith" }
            ],
            "position": "Skip" },
          { "displayName": "Toby Vercoe", "matchedUserId": 420, "matchedVia": "exact_name", "position": "Lead" }
        ],
        "warnings": [
          { "code": "ambiguous_player", "message": "Row 5 — two members named \"John Smith\"; will store as guest. Edit the entry after import to link." }
        ],
        "error": null
      },
      {
        "rowNumber": 9,
        "resolution": "error",
        "error": { "code": "unknown_category", "message": "No category named \"Mns Singes\" exists. Create it first or fix the spelling." }
      }
    ]
  }
}
```

**Resolution values:** `new_entry` | `error`. No `skipped` / `relinked`
(duplicate detection is a §11.1 non-blocking warning, not a resolution).

**Card rendering rule** (mirrors member importer):
- `new_entry` with 0 warnings → green row, "Will create" chip.
- `new_entry` with warnings → amber row, warning count badge, expandable detail.
- `error` → red row, error message, row excluded from commit.

### 4.3 Errors

- `400 bad_request` — `rows[]` empty or >1000, malformed JSON.
- `401 unauthorized` — no JWT.
- `403 forbidden` — caller isn't owner/admin.

---

## 5. `POST /clubs/:club_id/honour-board/import/commit`

Applies the plan. Idempotent on `importId` — replay returns the same
result.

### 5.1 Request

```json
{ "importId": 73 }
```

### 5.2 Response — 200

```jsonc
{
  "status": "success",
  "data": {
    "importId": 73,
    "committed": true,
    "replayed": false,
    "actualCounts": {
      "created": 401,
      "failed": 0,
      "errorsSkipped": 11
    },
    "rows": [
      { "rowNumber": 2, "resolution": "new_entry", "entryId": 9871 },
      { "rowNumber": 5, "resolution": "new_entry", "entryId": 9872 },
      { "rowNumber": 9, "resolution": "error" }
    ]
  }
}
```

Partial success is normal. `actualCounts.failed > 0` doesn't fail the
request — successful rows still land. Error-on-preview rows are
reported in the response, not retried.

### 5.3 Errors

- `400 bad_request` — missing `importId`.
- `401 unauthorized` — no JWT.
- `403 forbidden` — not owner/admin on this club.
- `404 import_not_found` — `importId` doesn't exist or belongs to another club.
- `410 import_expired` — past the 1h TTL or already cancelled. Caller must re-preview.

---

## 6. Category resolution algorithm

Per row, given the CSV's `category` string and the club's existing
categories:

1. **Exact match** on `name` (case-sensitive, trimmed) → use it.
2. **Case-insensitive match** on `name` → use it, return `matchedVia: "case_insensitive"` so the UI shows a soft hint (not an error).
3. **Slug match** — if the CSV value matches an existing category's slug (kebab-case lowercase) → use it.
4. **No match** → `error` with `code: unknown_category`.

**Why no auto-create:** letting the importer invent "Mn's Sinlges"
because of a typo would poison every future block that pins to a
category slug. Force a curation step — same reasoning as event-type
creation in brief 28.

**Globals vs custom are equal citizens.** The club's category list
(`GET /clubs/{club_id}/honour-categories`) is the union of
preset-seeded rows (brief 128 Phase 2) and club-added custom rows. The
resolver treats them identically.

**FE pre-flight.** The wizard calls `listCategories` on mount and runs
steps 1 + 2 client-side before POSTing to `/preview`. Step 3 (slug
match) stays server-side because the authed `HonourCategory` shape
doesn't currently expose `slug`.

---

## 7. Player match algorithm

Per `players[].displayName`, against the club roster using the existing
`GET /clubs/:id/members?search=…` endpoint (confirmed in
`src/handlers/list-club-members/index.js:55,203-205`):

1. Query the roster with `search = displayName`.
2. Count hits:
   - **1 hit, name equals displayName (case-insensitive)** → `matchedVia: "exact_name"`.
   - **2+ hits, any equal displayName** → `matchedVia: "ambiguous"`, up to 5 `candidates`. Row gets `ambiguous_player` **warning** (not error). Entry commits as a guest row.
   - **0 hits** → `matchedVia: "none"`. Row commits as a guest — dominant case for historic imports.

**Why fuzzy-match isn't needed MVP:** historic honour-board names are
canonical in a way members are not — the spreadsheet is the record of
truth.

---

## 8. Per-row error codes

Preview + commit use the same vocabulary. Frontend switches on `error.code`.

| Code | Meaning |
|---|---|
| `unknown_category` | CSV `category` didn't match any existing category |
| `missing_category` | `category` cell empty |
| `missing_player` | No players in the row |
| `invalid_year` | `year` not an int in range [1800, current+1], OR a 2-digit year |
| `bad_note_length` | `note` > 240 chars |
| `bad_runner_up_length` | `runner_up` > 255 chars |
| `bad_score_length` | `score` > 80 chars |

Warnings (non-blocking, row still commits):

| Code | Meaning |
|---|---|
| `ambiguous_player` | Player name hit 2+ roster members; stored as guest |
| `invalid_awarded_at` | `awardedAt` didn't parse as ISO; dropped from entry |
| `team_size_mismatch` | Player count disagrees with category's `format.player_count` |
| `category_matched_loose` | Category matched case-insensitive or via slug, not exact |
| `inconsistent_entry_metadata` | Long-mode only — two rows sharing an Entry Key disagreed on Runner-up / Score / Note / Awarded date |
| `duplicate_entry` | A `{category_id, year, same player names}` combo already exists (see §11.1) |

Commit skips `error` rows and reports them in the response; warnings
are purely informational.

---

## 9. Security + MVP boundary ⚠️

- **Auth:** `owner` or `admin` on the target club. `committee`/`player` → `403` on both preview and commit.
- **Payload limits:** 1000 rows/preview hard cap; 500 rows soft cap client-side for review UX.
- **Rate limits — deferred.** No rate-limit infrastructure exists in the repo. Admin-gated + 1000-row cap bounds the blast radius enough for MVP. Reconsider as part of a "bulk importers v2" brief that back-fills rate-limiting onto the members importer at the same time.
- **Audit log — deferred.** No per-club admin audit stream exists today, and `platform_admin_audit` is wrong shape (that's for platform-owner impersonation / comp-plan). Punt until an admin-audit brief lands; cheap to back-fill `honour_board_imports` with a committer timestamp if we need it sooner.
- **PII:** honour-board entries are public-by-design — no PII handling concerns beyond what brief 28 already handles.

---

## 10. Frontend plan

Mirrors `MembersImportView.vue` structurally — 5-step wizard, same shell
components. New route:

```
/crm/honour-board/import     (permission: honour_board:edit)
```

Entry point: an "Import from CSV" button on `HonourBoardView.vue`'s
header, next to the existing "+ Add entry". Hidden unless the user can
edit honour board.

Wizard steps:
1. **Upload** — drag-drop/paste, same CSV parser as members importer. Sample-data button that drops a 10-row worked example.
2. **Map columns** — map CSV columns → Torny fields (§3). Defaults persisted to `localStorage` per club.
3. **Review** — summary: "Target: {club name} · {N} categories exist · {M} entries currently". Reminder to create missing categories first.
4. **Preview** — POST to `/preview`. Render the summary + row table. Owner can exclude rows (filter out client-side).
5. **Commit** — POST to `/commit`. Success toast + link back to the first imported category.

Reused components from the members importer: `CrmModal`, `Skeleton`,
step bar, row card, warning/error pills. Build this as a near-copy of
`MembersImportView.vue` initially; refactor the shared shell only if a
third importer lands.

---

## 11. Open questions — CLOSED ✅

1. **Duplicate detection.** **Warn, don't block.** `duplicate_entry` warning code added to §8. One typo in an 800-row sheet shouldn't poison the re-import.
2. ~~**Per-player position vocabulary.**~~ **Resolved — no normalisation.** Free text per sport.
3. **Category auto-create behind an opt-in flag.** **No.** Same reasoning as brief 28's event-type logic. Revisit if a real club asks.
4. **Commit accepts `excludeRowNumbers: number[]`.** **Not MVP.** Deferred to a joint "bulk importers v2" brief shared with the members importer.
5. **Two-digit year coercion.** **Reject as `invalid_year`.** Force owners to disambiguate in the spreadsheet.

---

## 12. Non-goals

- No photo upload per row.
- No `member_imports`-style notification firing.
- No undo endpoint. Workaround: `DELETE FROM club_honour_entries WHERE import_batch_id = ?` by hand if ever needed.
- No cross-club copy.
- No PDF / image OCR.
- No sport-specific validation or vocabulary.

---

## 13. Acceptance criteria

- [ ] `POST /clubs/:id/honour-board/import/preview` accepts up to 1000 rows, returns the §4.2 shape, resolves categories per §6 and players per §7.
- [ ] `POST /clubs/:id/honour-board/import/commit` idempotently applies the preview and returns the §5.2 shape. Replay returns `replayed: true` with the same `actualCounts`.
- [ ] Error codes in §8 return on the right rows; warnings don't block commit.
- [ ] Committed entries show up in `GET /clubs/:id/honour-entries?category_id=…` with `source: "bulk_import"` and `import_batch_id` set on `club_honour_entries` rows.
- [ ] Owner/admin can call; committee/player get 403.
- [ ] 1h TTL honored — preview from 61min ago returns `410 import_expired` on commit.

Not in acceptance criteria (deferred per §9):
- ~~Rate-limit `429` after the 6th commit in an hour.~~
- ~~Audit log row written on commit.~~

---

## 14. Priority — MVP boundary pulled forward

- **P0 ship-together — §4 preview + §5 commit.** One migration, two handlers, routes on TornyVenueStack mirroring the member importer. Everything else below is deferrable.
- **P1 — deferred to a joint "bulk importers v2" brief.** This should bundle: rate-limiting infra (§9), `excludeRowNumbers` on commit (§11.4), a per-club admin audit stream (§9), and back-fill all three onto the members importer at the same time so both importers stay symmetrical.
- **P2 — `duplicate_entry` warning (§11.1).** Easy to add within P0 if time allows; dropping is cheap.

---

## 15. New risk — `plan` JSON blob size ⚠️

A cricket XI import can push 1000 rows × ~11 players × ~250 B per player
= **~275 MB of JSON per preview**. MySQL `JSON` column supports up to
~4 GB so capacity isn't the issue, but loading the whole blob into
Lambda memory on commit is.

**Mitigation for the commit handler:**
- Fetch `plan` via `JSON_EXTRACT(plan, '$.rows[0]')`, `$.rows[1]`, … in a server-side loop, OR store `plan` as an array in the DB and use `JSON_LENGTH(plan, '$.rows')` + indexed access.
- Alternative: materialise the plan into a lightweight staging table during preview and iterate relationally at commit. Cleaner but adds a second migration. Punt unless the JSON approach proves slow in practice.

**Members importer isn't affected** — its `preview_payload` is one user
per row, maxing at ~1 MB. This risk is net-new to the honour-board
importer because of multi-player entries.
