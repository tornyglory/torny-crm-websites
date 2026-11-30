# Brief 127 — Bulk honour-board entry import

**Status:** proposed. Not yet scoped on the backend roadmap.

**Feature:** a CSV bulk uploader for honour-board entries. A club arrives with decades of history in a spreadsheet; the owner drops it in and every past champion lands as an honour-board entry, linked to current members where names match and stored as guest `display_name` otherwise. Mirrors the members importer (briefs 07 + 09) in flow and UX; the data shape is different.

**Why this, not one-at-a-time:** the per-entry editor in `HonourBoardView.vue` is fine for a club adding this year's trophy. It is not fine for backfilling 80 years of men's singles — every row is a modal open, four typeaheads, a save. A 500-entry backlog is six hours of clicking. We already proved the preview/commit pattern works for members at the same scale; this is the same mechanism pointed at a different table.

**Sport-agnostic from day one.** The honour-board data model is already sport-neutral — `honour_board_categories.format_id → honour_board_formats.sport_id` + `player_count` (nullable). Bowls has formats of size 1–4; cricket "Premiership XI" has 11; netball 7; football/rugby teams-of-the-year 11–15. Nothing in this importer may hardcode "bowls" or cap team size at 4. All team-size behaviour reads from the resolved category's format metadata. Positions are free text by sport — never normalised to a controlled vocabulary.

**Prereq:** brief 28 live — categories + multi-player entries exist and are editable from the CRM. This brief does not create the category model; it populates it.

**Related briefs:**
- Brief 28 — honour-board CRUD. This importer writes through the same `honour_board_entries` + `honour_board_entry_players` tables; categories must already exist (§6).
- Brief 07 / 09 — bulk member import. Same two-endpoint preview/commit shape, same 1h TTL, same `importId` is a number. Read these before building — the ergonomics are already pinned.
- Brief 39 — scoped CRM roles. Same auth gate as the editor: `owner` or `admin` on the club. `committee` and below get 403.

---

## 1. Base URL + auth

Same stack as brief 28's honour-board CRUD — `MEDIA_BASE`:

```
https://… (MEDIA_BASE — the primary CDK stack)
```

Bearer JWT. `owner` or `admin` role on the target club. `committee` and `player` → `403`.

Rate limits: preview unmetered (dry-run); commit 5/hr/club (same as members).

---

## 2. Data model — one new table

```sql
CREATE TABLE honour_board_imports (
  id                     BIGSERIAL PRIMARY KEY,
  club_id                INT NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
  uploaded_by_user_id    INT NOT NULL REFERENCES users(id),
  original_filename      TEXT,
  row_count              INT  NOT NULL,
  will_create_count      INT  NOT NULL,     -- preview summary snapshot
  error_count            INT  NOT NULL,
  warning_count          INT  NOT NULL,
  status                 TEXT NOT NULL CHECK (status IN ('preview','committed','cancelled')),
  plan                   JSONB NOT NULL,    -- full row-by-row resolution plan from preview
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  committed_at           TIMESTAMPTZ,
  expires_at             TIMESTAMPTZ NOT NULL  -- created_at + 1h
);
CREATE INDEX ON honour_board_imports (club_id, created_at DESC);
```

Add `source` + `import_batch_id` to `honour_board_entries` so we can tell a bulk-imported row from a hand-entered one (support, undo, audit):

```sql
ALTER TABLE honour_board_entries
  ADD COLUMN source TEXT NOT NULL DEFAULT 'manual'
    CHECK (source IN ('manual','bulk_import')),
  ADD COLUMN import_batch_id BIGINT REFERENCES honour_board_imports(id);
```

No change to `honour_board_entry_players` — the player rows inherit source via their entry.

---

## 3. CSV shape — two input modes, one backend contract

**Backend sees JSON, not CSV.** The ingestion contract (§4.1) is a JSON `rows[]` where every row carries a `players: [{displayName, position}]` array of any length. The frontend normalises whatever shape the owner pastes into that uniform JSON. So "wide vs long CSV" is purely a frontend-wizard concern; the backend stays sport-agnostic because it only ever deals with the players array.

### 3.1 Wide mode — one row per entry

For sports / categories with small teams (bowls singles–fours, tennis singles/doubles, golf pairs). Columns:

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

The wizard auto-detects `Player 1 … Player N` columns up to whatever N is in the spreadsheet — no hardcoded ceiling. A cricket XI gets 11 Player columns; a bowls fours gets 4.

### 3.2 Long mode — one row per player

For sports with large squads (cricket XI, netball 7, rugby/football 11+, hockey 11) where 22-column wide-mode spreadsheets get fragile. Columns:

| CSV column | Required | Purpose |
|---|---|---|
| Category | yes | resolves to `category_id` |
| Year | yes | `year` |
| Entry key | yes | user-supplied disambiguator that groups player rows into one entry. Examples: `"2024-Premiership-XI"`, `"2019-Mens-A-Grade"`. Multiple players sharing a key = one honour entry. |
| Awarded date / Note / Runner-up / Score | no | repeated on every player row for the entry; wizard takes the first non-empty value and warns on disagreement |
| Player | yes | `display_name` for this player |
| Position | no | position for this player |

The wizard groups rows by `(Category, Year, Entry Key)`, builds one JSON entry per group, and surfaces an `inconsistent_entry_metadata` warning if (say) row 3 says `Runner-up: Team X` and row 4 says `Team Y` for the same entry key.

### 3.3 Picking a mode

The wizard offers both as a radio on the "upload" step. Default is **wide** (simpler for the bowls-dominant launch cohort). Owners of team-sport clubs flip to long on step 1. The sample-data button changes to demo each mode. Backend never sees the difference — same `/preview` payload.

### 3.4 Format inference

The number of players the frontend assembles per row determines team size. If the resolved category's `format_id → player_count` disagrees, it's a **warning, not an error** (`team_size_mismatch`) — the owner may be importing a pairs win into a category they tagged as singles-only, or a reserve-grade entry into a first-grade category. Warning so the import still commits (they can fix the category later or ignore if it's historical quirk).

Team size is not capped. A category with `format.player_count = 15` (rugby XV) accepts 15-player entries without complaint. A category with `format.player_count = null` (e.g. "Service Award") accepts any size, including entries with zero players — though the wizard still requires at least one player per entry to be useful.

---

## 4. `POST /clubs/:club_id/honour-board/import/preview`

Dry-run. Server resolves categories, matches players, writes a plan to `honour_board_imports` with 1h TTL. No writes to the entries tables.

### 4.1 Request

```jsonc
{
  "rows": [
    // Bowls singles — one player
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
    // Bowls fours — four players, bowls-flavoured positions (free text)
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
    // Cricket XI — 11 players, cricket-flavoured positions (free text, same field)
    {
      "rowNumber": 4,
      "category": "Premiership XI",
      "year": 2024,
      "players": [
        { "sortOrder": 1,  "displayName": "A. Kumar",  "positionName": "Captain" },
        { "sortOrder": 2,  "displayName": "B. Smith",  "positionName": "Vice-Captain" },
        { "sortOrder": 3,  "displayName": "C. Lee",    "positionName": "Wicket-keeper" },
        { "sortOrder": 4,  "displayName": "D. Nguyen", "positionName": "Opener" }
        // …7 more
      ]
    }
    // …up to 1000 entries per call; frontend chunks at 500 for review UX
  ],
  "originalFilename": "honour-board-import.csv"
}
```

`positionName` is **free text** — the backend never validates its contents against any controlled list. Bowls clubs write "Skip"; cricket clubs write "Captain"; netball clubs write "GS"; football clubs write shirt numbers. Same field, zero sport coupling.

Normalization done server-side before matching:
- `category` — trimmed. Case-insensitive match (§6).
- `displayName` — trimmed, collapsed whitespace. Preserved as-is in the stored entry (do not lowercase).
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
          "matchedVia": "exact"            // "exact" | "slug" | "case_insensitive"
        },
        "year": 1998,
        "players": [
          {
            "displayName": "Arthur Keene",
            "matchedUserId": 812,          // resolved from the club roster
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

**Resolution values:** `new_entry` | `error`. There is **no** `skipped` / `relinked` — duplicate detection is not automatic (see §11 open question).

**`matchedVia` for players:** `exact_name` (one roster hit, name match) | `ambiguous` (2+ hits — stored as guest) | `none` (no roster hit — stored as guest).

**Card rendering rule, mirroring the member importer:**
- `new_entry` with 0 warnings → green row, "Will create" chip.
- `new_entry` with warnings → amber row, warning count badge, expandable detail.
- `error` → red row, error message, row excluded from commit.

### 4.3 Errors

- `400 bad_request` — `rows[]` empty or >1000, malformed JSON.
- `401 unauthorized` — no JWT.
- `403 forbidden` — caller isn't owner/admin.

---

## 5. `POST /clubs/:club_id/honour-board/import/commit`

Applies the plan. Idempotent on `importId` — replay returns the same result.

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
      "errorsSkipped": 11            // rows that were already `error` on preview
    },
    "rows": [
      { "rowNumber": 2, "resolution": "new_entry", "entryId": 9871 },
      { "rowNumber": 5, "resolution": "new_entry", "entryId": 9872 },
      { "rowNumber": 9, "resolution": "error" }
      // …one entry per row from the preview
    ]
  }
}
```

Partial success is normal. `actualCounts.failed > 0` doesn't fail the request — successful rows still land. Error-on-preview rows are reported in the response, not retried.

### 5.3 Errors

- `400 bad_request` — missing `importId`.
- `401 unauthorized` — no JWT.
- `403 forbidden` — not owner/admin on this club.
- `404 import_not_found` — `importId` doesn't exist or belongs to another club.
- `410 import_expired` — past the 1h TTL or already cancelled. Caller must re-preview.

---

## 6. Category resolution algorithm

Per row, given the CSV's `category` string and the club's existing categories:

1. **Exact match** on `name` (case-sensitive, trimmed) → use it.
2. **Case-insensitive match** on `name` → use it, return `matchedVia: "case_insensitive"` so the UI shows a soft hint (not an error).
3. **Slug match** — if the CSV value matches an existing category's `slug` (kebab-case lowercase) → use it.
4. **No match** → `error` with `code: unknown_category`. Owner's fix is to create the category manually first.

**Why no auto-create:** categories are long-lived structural data; letting the importer invent "Mn's Sinlges" because of a typo would poison every future block that pins to a category slug. Force a curation step. Same reasoning as event-type creation in brief 28.

**Globals vs custom are equal citizens.** The club's existing categories list — fetched via `GET /clubs/{club_id}/honour-categories` — already contains the union of (standard preset-seeded categories like "Men's Singles") and (any custom categories the club added, including those backed by club-owned formats from brief 128 like "Service Award" or "Premiership XI"). The resolver treats them identically; there is no "standard-only" fast-path. If a club has added a custom "Senior Seven" category, a CSV row with `category: "Senior Seven"` auto-resolves without any extra configuration.

**FE pre-flight.** The wizard calls `listCategories` on mount and runs steps 1 + 2 of this algorithm client-side before it ever POSTs to `/preview`. Rows that resolve show a "matched" / "close match" chip in the review table; rows that don't surface in an "Unknown categories" callout with the exact spellings that would be rejected. This turns the preview step into a confirmation rather than a discovery; the backend's §4.2 `resolvedCategory.matchedVia` is treated as authoritative on commit, but the FE has already caught the typos. Step 3 (slug match) stays server-side — the authed `HonourCategory` shape doesn't currently expose `slug`.

---

## 7. Player match algorithm

Per `players[].displayName`, against the club roster (same endpoint the entry-editor's typeahead uses — `GET /clubs/:id/members?search=…`):

1. Query the roster with `search = displayName` (server uses the same name-match the roster endpoint already does — brief 13).
2. Count hits:
   - **1 hit, name equals displayName (case-insensitive)** → `matchedVia: "exact_name"`, `matchedUserId = that user`.
   - **2+ hits, any equal displayName** → `matchedVia: "ambiguous"`, `matchedUserId: null`, include up to 5 `candidates`. Row gets a `ambiguous_player` **warning** (not error). Entry commits as a guest row; owner can edit it after to pick the right user.
   - **0 hits** → `matchedVia: "none"`, `matchedUserId: null`. Row commits as a guest — this is the dominant case for historic imports (the winner from 1962 isn't on Torny).

**Why fuzzy-match isn't needed MVP:** historic honour-board names are canonical in a way members are not — the spreadsheet is the record of truth. If the owner wrote "T. Vercoe", that's what should display; they didn't write "Toby Vercoe" and we shouldn't impute. Same name shape on display and on the CSV = exact match works.

---

## 8. Per-row error codes

Preview + commit use the same vocabulary. Frontend switches on `error.code`.

| Code | Meaning | UX |
|---|---|---|
| `unknown_category` | CSV `category` didn't match any existing category | Red row, link to category manager |
| `missing_category` | `category` cell empty | Red row, "Category is required" |
| `missing_player` | No players in the row (or no `Player 1` cell in wide mode) | Red row — can't have an honour entry with no winner |
| `invalid_year` | `year` not an int in range [1800, current+1] | Red row |
| `bad_note_length` | `note` > 240 chars | Red row |
| `bad_runner_up_length` | `runner_up` > 255 chars | Red row |
| `bad_score_length` | `score` > 80 chars | Red row |

Warnings (non-blocking, row still commits):

| Code | Meaning |
|---|---|
| `ambiguous_player` | Player name hit 2+ roster members; stored as guest |
| `invalid_awarded_at` | `awardedAt` didn't parse as ISO; dropped from entry |
| `team_size_mismatch` | Player count disagrees with the category's `format.player_count` (fine for null — "unsized" formats like Service Award) |
| `category_matched_loose` | Category matched case-insensitive or via slug, not exact |
| `inconsistent_entry_metadata` | Long-mode only — two rows sharing an Entry Key disagreed on Runner-up / Score / Note / Awarded date; the wizard kept the first non-empty value |

Commit skips `error` rows and reports them in the response; warnings are purely informational — the owner reviewed them on the preview screen.

---

## 9. Security + rate limits

- **Auth:** `owner` or `admin` on the target club. `committee`/`player` → `403` on both preview and commit.
- **Rate limits:** preview unmetered (server-side state is cheap). Commit **5/hr/club** to protect against a stuck client retrying.
- **Payload limits:** 1000 rows/preview hard cap; 500 rows soft cap client-side for review UX.
- **Audit:** every commit writes an entry to the existing honour-board audit stream (if one exists; otherwise the generic admin audit log) with `who committed, when, club, importId, actualCounts`. Owners can prove to a disgruntled ex-committee member who added the 1973 entry.
- **PII:** honour-board entries are public-by-design — no PII handling concerns beyond what the existing CRUD already handles.

---

## 10. Frontend plan

Mirrors `MembersImportView.vue` structurally — 5-step wizard, same shell components. New route:

```
/crm/honour-board/import     (permission: honour_board:edit, same as the editor)
```

Entry point: an "Import from CSV" button on `HonourBoardView.vue`'s header, next to the existing "+ Add entry". Hidden unless the user can edit honour board.

Wizard steps:
1. **Upload** — drag-drop/paste, same CSV parser as members importer. Sample-data button that drops a 10-row worked example (singles + pairs mix).
2. **Map columns** — map CSV columns → Torny fields (§3). Defaults persisted to `localStorage` per club so a re-import skips step 2.
3. **Review** — no strategy step (unlike members, there's no invite/stub choice). Instead a quick "Target: {club name} · {N} categories exist · {M} entries currently" summary, with a reminder: "Create any missing categories before continuing."
4. **Preview** — POST to `/preview`. Render the summary + row table. Owner can exclude rows (filter out client-side, same hack as members — commit takes `importId` only, so excluded rows mean a fresh preview).
5. **Commit** — POST to `/commit`. Success toast + link back to the first imported category.

Reused components from the members importer: `CrmModal`, `Skeleton`, step bar, row card, warning/error pills. Build this as a near-copy of `MembersImportView.vue` initially; refactor the shared shell into `BulkImportWizard` only if a third importer lands.

---

## 11. Open questions

1. **Duplicate detection.** Should the server refuse (or warn) when a `{category_id, year, same player names}` combo already exists? Risk: a well-meaning owner re-imports the same spreadsheet and doubles every entry. Recommend **warn, don't block** — `duplicate_entry` warning code, row still commits. Owners can hand-delete; the alternative (blocking) means a single typo in one row ruins the whole re-import. Confirm before building.
2. ~~**Per-player position vocabulary.**~~ **Resolved — no normalisation.** Positions are free text per sport (bowls writes "Skip", cricket writes "Captain", netball writes "GS", football writes shirt numbers). The backend never touches them. Any normalisation lives in per-sport frontend affordances later (e.g. a typeahead over the current club's existing positions), not in the importer.
3. **Category auto-create behind an opt-in flag?** Some clubs may want "import creates missing categories at sort-order end". Not worth it MVP — the brief's 4-step rule (§6) is the safer default. Flag for v2 if a club asks.
4. **Should commit accept `excludeRowNumbers: number[]`** so the frontend doesn't have to re-preview to drop rows? Members importer tagged this as roadmap; honour-board can inherit the same debt. Recommend ship without it; roadmap both importers' excludeRowNumbers in a joint follow-up brief.
5. **Historic DOB / year ambiguity.** If a club has "Men's Singles 24" (meaning 2024 or 1924?), the CSV can resolve by writing full 4-digit years. Do we need any 2-digit → 4-digit coercion? Recommend **no** — reject 2-digit years as `invalid_year`, force owners to disambiguate in the spreadsheet. Confirm.

---

## 12. Non-goals

- **No photo upload per row.** Photos stay a per-entry edit in the modal — 500 rows of inline image URLs in a CSV is a different feature.
- **No `member_imports`-style notification firing.** Historic winners are not notified. No push, no email, no in-app feed.
- **No undo endpoint.** If an owner botches an import, deleting the batch is `DELETE FROM honour_board_entries WHERE import_batch_id = ?` — expose this later only if a club asks. Workaround for MVP: one-by-one delete in the editor.
- **No cross-club copy.** You can't import one club's spreadsheet into another; `category_id` resolution is per-club by name only.
- **No PDF / image OCR.** CSV only. If a club has a photo of a plaque, that's a scanning project, not this brief.
- **No sport-specific validation or vocabulary.** The importer never has an opinion about what a position should be called, what team sizes are "legal" for a sport, or how year numbering works for sports with split-calendar seasons (football 2024/25 etc.). The category's `format_id` + `player_count` is the only source of truth for team-size warnings; positions are free text; year is a plain int. Any per-sport polish is a later feature layered on top, not baked in here.

---

## 13. Acceptance criteria

Frontend can un-mock the flow when:

- [ ] `POST /clubs/:id/honour-board/import/preview` accepts up to 1000 rows, returns the §4.2 shape, resolves categories per §6 and players per §7.
- [ ] `POST /clubs/:id/honour-board/import/commit` idempotently applies the preview and returns the §5.2 shape. Replay returns `replayed: true` with the same `actualCounts`.
- [ ] Error codes in §8 return on the right rows; warnings don't block commit.
- [ ] Committed entries show up in `GET /clubs/:id/honour-entries?category_id=…` with `source: "bulk_import"` and `import_batch_id` set.
- [ ] Owner/admin can call; committee/player get 403.
- [ ] 1h TTL honored — preview from 61min ago returns `410 import_expired` on commit.
- [ ] Rate-limit returns `429` with a `Retry-After` header after the 6th commit in an hour.

---

## 14. Priority

- **P0** — §4 (preview) + §5 (commit). Everything else is sugar; without these the frontend can't ship the wizard.
- **P1** — audit log row on commit (§9). Nice-to-have for support within a few weeks of launch; not launch-blocking.
- **P2** — `excludeRowNumbers` on commit (§11.4), duplicate warning (§11.1). Backlog for a joint "bulk importers v2" brief once both this and the members importer have run in production for a quarter.
