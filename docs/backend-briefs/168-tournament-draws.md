# Brief 168 — Tournament draws (create, publish, score, advance)

> **Status:** proposed. Backend + FE build. Turns a list of
> `tournament_entries` into a bracket, publishes it to participants
> via email, lets the organiser enter scores round-by-round, and
> surfaces a public read-only view for spectators.

**Prereq:** `tournaments` + `tournament_entries` already exist (brief
47 + tournament-entry-template work). Multi-sport readiness from brief
165 means a club's `sport_id` is authoritative and handlers can
shape sport-specific display.

**Related briefs:**
- Brief 47 — public tournament discovery + entry (`POST /public/tournaments/{club_slug}/{tournament_slug}/entries`).
- Brief 165 — multi-sport v1. Confirms `clubs_data.sport` is the sport source of truth.
- Brief 125 — PATCH / partial-merge rhythm reused by the match PATCH.
- Brief 166 — shared email pipeline (`sendClubEmail`, per-topic recipients).
  Draw emails reuse the same send helper + SES configuration.

**Phasing.** This is big enough to want phasing. Ship **Phase 1** first;
Phase 2/3 are scoped-in but can slip to a follow-up PR without
schema churn (every table in §4 ships in Phase 1).

| Phase | Scope |
|---|---|
| 1 (must ship) | `knockout` + `sectional_knockout` formats for match-play sports (bowls/tennis/cricket/pétanque/croquet/golf match-play). Captain-only email on publish. CRM organiser UI. Public read-only draw view. No edit-after-publish. |
| 2 | `regatta` format (dragon boating / rowing / stroke-play golf). Roster-member emails (pairs/triples/fours/crews). Edit-after-publish with re-email. |
| 3 | Manual seeding drag/drop. Handicap seeding. Advanced tiebreakers. |

---

## 1. The gap

Tournaments collect entries today but there's no way to turn 96 confirmed
entries into an actual competition. Organisers currently run the draw
on paper or in a spreadsheet, type it up, and email it round by round.
When a result comes in they manually update the bracket and send the
next round's emails. It doesn't scale and there's no audit trail.

We need:

- A draw structure that persists in the DB (so the CRM can display it
  live, scores can be entered, and emails can be sent programmatically).
- A single "publish" action that emails every entrant their draw info.
- Score entry per match that auto-advances winners into the next round.
- A public view so family/supporters can follow results without a login.
- Works for 1-v-1 match-play sports *and* N-boat racing (dragon boat,
  rowing, stroke-play golf).

---

## 2. Scope

**In scope**

- Four draw formats: `knockout`, `sectional_knockout`, `sectional`,
  `regatta`. (`round_robin` is just `sectional` with one section — same
  tables.)
- Draft → publish lifecycle with versioning (multiple drafts, one
  published at a time).
- Automatic bracket generation from `tournament_entries WHERE status = 'confirmed'`.
- Automatic bye handling for non-power-of-2 fields.
- Section standings computation + top-1/2/3 advancement into a knockout stage.
- Race heat → semis → finals progression for `regatta` format.
- Publish email to captain (Phase 1) + roster members (Phase 2).
- Public read-only draw view at `GET /public/tournaments/{slug}/draw`.
- CRM endpoints for the organiser: create, list, read, edit, publish,
  record match result, delete.

**Out of scope**

- Live scoring (push updates over WebSocket). Scores are entered via
  PATCH; the FE polls or refreshes.
- Automatic match scheduling against rink/court availability. Organiser
  sets `scheduled_at` + `location` per round or per match, no conflict
  resolution.
- Payment reconciliation (brief 47 handles entry payments; draws are
  blind to who paid).
- Printable bracket PDF. Nice-to-have, defer.
- Spectator notifications. Public view only, no push.
- Archived draws analytics. Historical draws persist via `deleted_at =
  NULL`-forever; no reporting layer.

---

## 3. Data model

One migration, **`201_tournament_draws.sql`**. Three new tables, two
column extensions on `tournament_entries`, one enum extension on
`tournaments`, two new rows in `sports`.

```sql
-- Brief 168 — tournament draw tables + sport additions.

-- ------- Sports ----------------------------------------------------
INSERT INTO sports (name, description) VALUES
    ('Dragon Boating', 'Team paddle sport raced in long boats (10 or 20 paddlers + drummer + sweep).'),
    ('Rowing',         'Oared watercraft racing — singles, doubles, fours, or eights.');

-- ------- tournaments — add team_size for large-crew sports ---------
-- `format` enum (singles/pairs/triples/fours) stays for bowls back-compat.
-- Dragon boat etc. set format='crew' + team_size=22. `team_size` can
-- also be set explicitly for bowls formats if the organiser wants to
-- override — otherwise the FE computes it from `format`.
ALTER TABLE tournaments
    MODIFY COLUMN format ENUM('singles','pairs','triples','fours','crew') NOT NULL,
    ADD COLUMN team_size TINYINT NULL AFTER format;

-- ------- tournament_entries — track draw notification --------------
ALTER TABLE tournament_entries
    ADD COLUMN draw_notified_at         TIMESTAMP NULL
        COMMENT 'Captain emailed their draw info',
    ADD COLUMN draw_members_notified_at TIMESTAMP NULL
        COMMENT 'Roster members emailed (Phase 2)',
    ADD COLUMN seed_number              INT NULL
        COMMENT 'For seeded brackets — null = unseeded';

-- ------- tournament_draws — one row per draw version ---------------
CREATE TABLE tournament_draws (
    id                    INT PRIMARY KEY AUTO_INCREMENT,
    tournament_id         INT NOT NULL,
    format                ENUM('knockout','sectional','sectional_knockout','round_robin','regatta') NOT NULL,
    seeding               ENUM('entry_order','random','handicap','manual') NOT NULL DEFAULT 'random',

    -- sectional / sectional_knockout config (NULL otherwise)
    section_size          TINYINT NULL,
    advance_per_section   TINYINT NULL,   -- 1, 2, or 3
    section_tiebreaker    ENUM('points_diff','points_for','head_to_head') NOT NULL DEFAULT 'points_diff',

    -- regatta config (NULL otherwise)
    lanes_count           TINYINT NULL,
    advance_per_race      TINYINT NULL,

    -- Lower is better — set for stroke-play golf. Section ranking sorts
    -- points_for ASC instead of wins DESC → points_diff DESC. Does not
    -- affect regatta (races always rank by finish_position ASC).
    lower_is_better       TINYINT(1) NOT NULL DEFAULT 0,

    status                ENUM('draft','published','in_progress','sections_complete','heats_complete','complete') NOT NULL DEFAULT 'draft',
    published_at          TIMESTAMP NULL,
    sections_complete_at  TIMESTAMP NULL,
    heats_complete_at     TIMESTAMP NULL,
    completed_at          TIMESTAMP NULL,

    notes                 TEXT NULL,
    created_by            INT NULL,
    created_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    deleted_at            TIMESTAMP NULL,

    INDEX (tournament_id, status, deleted_at),
    FOREIGN KEY (tournament_id) REFERENCES tournaments(id)
);

-- ------- tournament_draw_sections — one row per section ------------
-- Only populated for sectional / sectional_knockout formats.
CREATE TABLE tournament_draw_sections (
    id             INT PRIMARY KEY AUTO_INCREMENT,
    draw_id        INT NOT NULL,
    section_label  VARCHAR(10) NOT NULL,          -- 'A', 'B', … 'P'
    section_order  TINYINT NOT NULL,              -- 1..N for FE ordering
    scheduled_at   TIMESTAMP NULL,
    location       VARCHAR(60) NULL,
    complete_at    TIMESTAMP NULL,                -- set when every match in the section has a winner
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE (draw_id, section_label),
    INDEX (draw_id, section_order),
    FOREIGN KEY (draw_id) REFERENCES tournament_draws(id) ON DELETE CASCADE
);

-- ------- tournament_draw_section_entries — section standings -------
-- Running tally; updated after every result in the section. `advanced`
-- flipped by backend when section.complete_at is set.
CREATE TABLE tournament_draw_section_entries (
    id              INT PRIMARY KEY AUTO_INCREMENT,
    section_id      INT NOT NULL,
    entry_id        INT NOT NULL,                 -- → tournament_entries.id
    wins            TINYINT NOT NULL DEFAULT 0,
    draws           TINYINT NOT NULL DEFAULT 0,
    losses          TINYINT NOT NULL DEFAULT 0,
    points_for      SMALLINT NOT NULL DEFAULT 0,
    points_against  SMALLINT NOT NULL DEFAULT 0,
    final_position  TINYINT NULL,
    advanced        TINYINT(1) NOT NULL DEFAULT 0,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE (section_id, entry_id),
    INDEX (section_id, final_position),
    FOREIGN KEY (section_id) REFERENCES tournament_draw_sections(id) ON DELETE CASCADE,
    FOREIGN KEY (entry_id) REFERENCES tournament_entries(id)
);

-- ------- tournament_draw_matches — a match OR a race ---------------
-- stage = 'section' → round-robin match within a section
-- stage = 'knockout' → single-elim match
-- stage = 'heat'    → regatta race (N boats at once)
CREATE TABLE tournament_draw_matches (
    id             INT PRIMARY KEY AUTO_INCREMENT,
    draw_id        INT NOT NULL,
    stage          ENUM('section','knockout','heat') NOT NULL,
    section_id     INT NULL,                      -- only for stage='section'
    round_number   TINYINT NOT NULL,              -- 1..N within the stage
    round_label    VARCHAR(40) NULL,              -- 'Round of 128', 'Semi', 'Final', 'Heat 3'
    match_number   INT NOT NULL,                  -- 1..M within the round
    match_type     ENUM('match','race') NOT NULL, -- 2 entries vs N entries
    scheduled_at   TIMESTAMP NULL,
    location       VARCHAR(60) NULL,              -- 'Rink 2', 'Court 3', 'Lane assignments: 1-6'
    completed_at   TIMESTAMP NULL,
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    INDEX (draw_id, stage, round_number, match_number),
    INDEX (section_id, round_number),
    FOREIGN KEY (draw_id) REFERENCES tournament_draws(id) ON DELETE CASCADE,
    FOREIGN KEY (section_id) REFERENCES tournament_draw_sections(id) ON DELETE SET NULL
);

-- ------- tournament_draw_match_entries — slots per match -----------
-- 2 rows for match-play, N rows for a race. `advanced_to_match_id`
-- points at the next match/race this entry has flowed into.
CREATE TABLE tournament_draw_match_entries (
    id                    INT PRIMARY KEY AUTO_INCREMENT,
    match_id              INT NOT NULL,
    entry_id              INT NULL,               -- NULL = bye / TBD-from-upstream
    slot_label            VARCHAR(10) NULL,       -- 'A'/'B'/'Lane 1'..'Lane 8'
    lane_number           TINYINT NULL,           -- races only

    -- match-play scoring
    points_for            SMALLINT NULL,
    points_against        SMALLINT NULL,

    -- race scoring
    finish_position       TINYINT NULL,           -- 1 = winner
    finish_time           VARCHAR(20) NULL,       -- '1:23.45' — optional

    is_winner             TINYINT(1) NOT NULL DEFAULT 0,
    advanced_to_match_id  INT NULL,

    created_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at            TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

    UNIQUE (match_id, entry_id),
    INDEX (match_id, finish_position),
    INDEX (advanced_to_match_id),
    FOREIGN KEY (match_id) REFERENCES tournament_draw_matches(id) ON DELETE CASCADE,
    FOREIGN KEY (entry_id) REFERENCES tournament_entries(id)
);
```

### 3.1 Roster JSON shape

`tournament_entries.roster` is a JSON array; this brief formalises the
shape (no migration — the column already exists):

```jsonc
[
    { "user_id": 123, "name": "Alex Smith",  "email": "alex@…",  "position": "lead" },
    { "user_id": 456, "name": "Jamie Jones", "email": "jamie@…", "position": "skip" }
]
```

- `user_id` nullable (a roster member who isn't a Torny user yet)
- `email` nullable (if no email, they're not notified — not an error)
- `position` free text — "lead/second/third/skip" for bowls, "Seat 4" for rowing, "Drummer" for dragon boat, etc.

---

## 4. Draw generation — algorithms

Backend generates the draw structure on `POST /crm/tournaments/{id}/draws`.
Three algorithms; picked by `format`.

### 4.1 `knockout`

1. Count confirmed entries → N.
2. `bracket_size = next_power_of_2(N)`. `byes = bracket_size − N`.
3. Assign seed slots per `seeding`:
   - `random` → shuffle entries.
   - `entry_order` → by `tournament_entries.entry_number` ASC.
   - `handicap` → by `tournament_entries.handicap` ASC (requires handicap
     column — Phase 3).
   - `manual` → leave `entry_a_id`/`entry_b_id` NULL; organiser drags
     entries into slots in the FE (Phase 3).
4. Place byes against top seeds (standard bracket theory — avoid two
   byes meeting).
5. For each of `bracket_size / 2` first-round matches, insert a
   `tournament_draw_matches` row (`stage='knockout'`, `round_number=1`)
   + two `tournament_draw_match_entries` rows. Byes get
   `winner_entry_id`/`is_winner=1` immediately and
   `advanced_to_match_id` pre-wired.
6. Build empty skeleton for rounds 2..N (`entry_id=NULL` on the slots);
   wire `advanced_to_match_id` on round-1 winners → round-2 slot.

### 4.2 `sectional_knockout`

1. Validate: `entry_count % section_size == 0`, `advance_per_section in
   (1, 2, 3)`.
2. Partition entries into `entry_count / section_size` sections per
   `seeding` (random, entry_order, snake-draft for handicap, manual).
3. For each section:
   - Insert `tournament_draw_sections` row with label 'A'..'Z' (then 'AA' if >26).
   - Insert N `tournament_draw_section_entries` rows (one per entry in the section).
   - Generate round-robin schedule using the standard circle method.
     Section of 4 → 3 rounds, 6 matches. Section of 6 → 5 rounds, 15
     matches. Section of 8 → 7 rounds, 28 matches.
   - Insert the matches (`stage='section'`, `match_type='match'`) + 2
     match-entry rows each.
4. Knockout skeleton: `(section_count × advance_per_section)` entrants.
   Round up to next power of 2 for byes. Create empty matches + empty
   match-entries (both `entry_id=NULL`). Wire `advanced_to_match_id`.

### 4.3 `regatta`

1. Validate: `entry_count % lanes_count == 0` (first round only;
   subsequent rounds handle unevenness via byes).
2. Round 1 (heats):
   - `heats_round_1 = entry_count / lanes_count`.
   - Assign entries to lanes per `seeding`.
   - Insert `tournament_draw_matches` rows (`stage='heat'`,
     `match_type='race'`, `round_number=1`) + `lanes_count`
     match-entry rows each (with `lane_number` set).
3. Subsequent rounds:
   - `heats_round_K = ceil((heats_round_{K-1} × advance_per_race) / lanes_count)`.
   - Continue until a round has exactly one heat (the final).
   - All empty slots; backend fills them when upstream heats finish.

### 4.4 `sectional` and `round_robin`

`sectional` = `sectional_knockout` without the knockout step. Final
standings = each section's `final_position`. The tournament's winner
is section A's 1st-place (or the highest-ranked section by prior
seeding). `round_robin` = `sectional` with one giant section.

---

## 5. Standings + advancement

### 5.1 Updating section standings

When an organiser PATCHes a section match result (score entered,
winner set):

1. Update the match's two `tournament_draw_match_entries` rows:
   `points_for`, `points_against`, `is_winner`.
2. Update both entries' `tournament_draw_section_entries` rows:
   - wins / draws / losses +1 as appropriate
   - points_for += score
   - points_against += opponent's score
3. If every match in the section has `completed_at` set:
   - Compute `final_position` using `section_tiebreaker`:
     - Default (`points_diff`): ORDER BY wins DESC, (points_for −
       points_against) DESC, points_for DESC
     - `points_for`: wins DESC, points_for DESC, (points_for −
       points_against) DESC
     - `head_to_head`: wins DESC, head-to-head W/L DESC, (points_for −
       points_against) DESC, points_for DESC
   - Set `advanced=1` on the top `advance_per_section` rows.
   - Set `tournament_draw_sections.complete_at = NOW()`.
4. If every section in the draw has `complete_at` set:
   - Fill the knockout skeleton: iterate advanced entries in a fair
     distribution (section A 1st vs section H 2nd etc. — standard
     "snake" placement that keeps top seeds apart).
   - Set `tournament_draws.sections_complete_at = NOW()`.
   - **Fire advancement email** (§6.2).

### 5.2 Knockout progression

When a knockout match PATCHes to a winner:

1. Match-entries updated as above (match-play) or finish-positions set
   (race).
2. If `advanced_to_match_id` exists on the winner:
   - Update that downstream match-entry's `entry_id` to the winner.
3. If the match was the final:
   - Set `tournament_draws.completed_at = NOW()`, `status='complete'`.
   - (Optional Phase 3: fire a "tournament complete" email with final
     standings.)

### 5.3 Regatta progression

Same as knockout but applied to the top `advance_per_race` finishers
(not just 1st place). Each finisher with `is_winner=1` (set on all
top-N for regatta) flows into their pre-wired downstream race.

---

## 6. Emails

All sends route through the existing `sendClubEmail` pipeline (brief
166) — correct From address, Reply-To, SES config set, template
overrides, unsubscribe token.

### 6.1 On publish

Triggered by `POST /crm/tournaments/{id}/draws/{draw_id}/publish`.

**Recipients:**
- Phase 1: `tournament_entries.captain_email` for every confirmed
  entry (regardless of whether their roster also has emails).
- Phase 2: + every email in `tournament_entries.roster[].email` where
  non-null and not equal to the captain's email (dedupe).

**Body:** personalised per entry. For each entry, resolve:
- Their first match (section round 1 match OR knockout round 1 match
  OR regatta heat 1 race) — the only one guaranteed to have a known
  opponent at publish time.
- Opponent name(s). For a race, list every other lane.
- Scheduled time + location.
- Link to the public draw view (§7).

Stamp `draw_notified_at` (captain) / `draw_members_notified_at`
(roster) on success.

Rate: batched 10 concurrent sends against SES.

### 6.2 On sections_complete (sectional_knockout only)

Triggered automatically by §5.1 step 4 when every section finishes.

**Recipients:** every entry — advancers and non-advancers.

**Body:**
- Advancers: "You've advanced to the knockout round." Their R1
  knockout opponent + schedule.
- Non-advancers: "Thanks for playing." Final section standings.

### 6.3 On heats_complete (regatta only)

Same shape as §6.2 but for race heats → semis.

### 6.4 Re-email on edit (Phase 2)

When an organiser edits a published draw and swaps two entries, both
affected entries get an "Your draw has been updated" email with their
new first match.

---

## 7. Public draw view

New public endpoint — no auth, cached in the usual club-sites way.

```
GET /public/tournaments/{club_slug}/{tournament_slug}/draw
```

**Response shape:**
```jsonc
{
    "status": "success",
    "data": {
        "tournament": {
            "slug":   "naenae-mens-singles-champ-2026",
            "title":  "Men's Singles Championship",
            "sport":  "Lawn Bowls",
            "format": "singles",
            "starts_at": "2026-12-05T07:00:00Z"
        },
        "draw": {
            "id":        42,
            "format":    "sectional_knockout",
            "status":    "in_progress",
            "sections": [
                {
                    "label": "A", "scheduled_at": "…", "location": "Rinks 1-2",
                    "standings": [
                        { "position": 1, "entry": { "name": "Nev Rodda", "club": "Naenae BC" },
                          "wins": 4, "draws": 0, "losses": 1, "points_for": 83, "points_against": 61,
                          "advanced": true },
                        … 
                    ],
                    "matches": [
                        { "round": 1, "match": 1, "scheduled_at": "…", "location": "Rink 1",
                          "entries": [
                            { "name": "Nev Rodda",   "points": 21 },
                            { "name": "Alex Carter", "points": 14 }
                          ],
                          "winner_name": "Nev Rodda" },
                        …
                    ]
                },
                … 15 more sections
            ],
            "knockout": {
                "rounds": [
                    { "label": "Round of 32", "matches": [ … ] },
                    { "label": "QF",          "matches": [ … ] },
                    { "label": "SF",          "matches": [ … ] },
                    { "label": "Final",       "matches": [ … ] }
                ]
            }
        }
    }
}
```

For `regatta` format, swap `sections` for `heats` and add `finish_time`
alongside `points`:

```jsonc
"heats": [
    { "round": 1, "label": "Heat 1", "scheduled_at": "…", "location": "Lanes 1-6",
      "entries": [
        { "lane": 1, "name": "Wellington Fire Dragons", "finish_position": 1, "finish_time": "1:23.45", "advanced": true },
        { "lane": 2, "name": "Hutt River Rowers",       "finish_position": 2, "finish_time": "1:24.12", "advanced": true },
        …
      ]
    }
]
```

Cache: 30 seconds via the existing `clubSitesPublic` Lambda's response
headers. Fresh enough for spectators, cheap enough to serve.

---

## 8. CRM API — endpoints

All under the CRM API (`https://byi59x19m4…`), admin+ auth via the
existing authorizer.

### 8.1 Create

```
POST /crm/tournaments/{id}/draws
Body: {
    format:              'knockout' | 'sectional_knockout' | 'sectional' | 'regatta' | 'round_robin',
    seeding?:            'random' | 'entry_order' | 'handicap' | 'manual',   // default 'random'
    section_size?:       number,   // required for sectional_knockout/sectional
    advance_per_section?: 1 | 2 | 3,
    section_tiebreaker?: 'points_diff' | 'points_for' | 'head_to_head',
    lanes_count?:        number,   // required for regatta
    advance_per_race?:   number,
    lower_is_better?:    boolean,
    notes?:              string
}
```

**Responses:**
- 201 `{ status: 'success', data: <full draw structure> }` — same shape as §7
- 400 `{ code: 'invalid_format' | 'invalid_section_size' | 'invalid_advance' | 'not_enough_entries' | 'uneven_sections' }`
- 409 `{ code: 'active_draw_exists' }` — there's already a non-`complete` draw. Must delete it first or hit `/publish/force` (out of scope).

### 8.2 List

```
GET /crm/tournaments/{id}/draws
```

**Response:** `data: { drafts: [...], published: {...} | null, completed: [...] }`.

### 8.3 Read

```
GET /crm/tournaments/{id}/draws/{draw_id}
```

**Response:** full draw structure — same shape as §7 but with extra
fields (`is_published`, raw score strings, organiser notes).

### 8.4 Match PATCH

```
PATCH /crm/tournaments/{id}/draws/{draw_id}/matches/{match_id}
Body:
  // match-play
  {
    entries?: [
        { entry_id?: int|null, points_for?: int, points_against?: int, finish_position?: int }
    ],
    scheduled_at?: ISO8601,
    location?: string,
    winner_entry_id?: int   // backend recomputes is_winner from this
  }
  // race (regatta)
  {
    entries: [
        { entry_id?: int, lane_number?: int, finish_position?: int, finish_time?: string }
    ],
    scheduled_at?, location?
  }
```

**Behaviour:**
- Backend updates match-entries, writes `completed_at` if the match
  has a winner / all finish positions set.
- For section matches: rolls `tournament_draw_section_entries` tallies.
- For races / knockout matches: writes winners' `advanced_to_match_id`
  target slot.
- Auto-detects `sections_complete_at` / `heats_complete_at` /
  `completed_at` on the draw.
- If `sections_complete_at` fires: triggers advancement email (§6.2).

**Edit vs result** — the same endpoint handles both:
- In `draft`: edit entries to swap two teams.
- In `published`+ : edit scores to record results; swap entries only
  if Phase 2 (edit-after-publish) is shipping.

### 8.5 Publish

```
POST /crm/tournaments/{id}/draws/{draw_id}/publish
```

**Behaviour:**
- Transitions `draft` → `published`, stamps `published_at`.
- Fires publish email (§6.1).
- Idempotent — second call is a no-op if already published.
- 400 if draw's tournament has `status = 'draft'` (publish the
  tournament first) or `< 2` confirmed entries.

### 8.6 Delete

```
DELETE /crm/tournaments/{id}/draws/{draw_id}
```

Soft-delete (`deleted_at = NOW()`). Allowed on `draft` always;
`published`+ allowed with query `?force=true` + an admin role check.
Dependent `tournament_draw_sections`, `..._section_entries`,
`..._matches`, `..._match_entries` cascade via `ON DELETE CASCADE`.

---

## 9. FE wiring

### 9.1 New views

1. **`TournamentDrawView.vue`** (CRM, inside the existing
   TournamentDetailView). Replaces the current empty "Draw" tab.
   - If no draw: "Create draw" button → modal with format picker +
     config fields that appear/disappear based on format.
   - If draft: bracket preview + "Publish" button.
   - If published / in_progress: live bracket with score-entry inline
     per match.
2. **`PublicTournamentDrawView.vue`** (public site, read-only). Clean
   bracket display. For sectional, list sections at top then knockout
   below. For regatta, lanes with finish times.

### 9.2 Component reuse

- **`BracketTree.vue`** — recursive knockout display. Reused by CRM +
  public views.
- **`SectionStandings.vue`** — table per section. Reused.
- **`RegattaHeat.vue`** — race rows with lanes + finish positions.
- **`ScoreEntryForm.vue`** — modal, used only in CRM. Shape adapts to
  match_type (match vs race).

### 9.3 Sport terminology helper

New file `apps/crm/src/lib/sportTerminology.ts`:

```ts
export type SportTerms = {
    scorePlaceholder: string;   // '21-14'
    pointsLabel:      string;   // 'Shots'
    locationLabel:    string;   // 'Rink'
    matchVerb:        string;   // 'plays' | 'races'
};

export function termsForSport(sportId: number): SportTerms {
    switch (sportId) {
        case 1:  return { scorePlaceholder: '21-14',  pointsLabel: 'Shots',  locationLabel: 'Rink',  matchVerb: 'plays' };
        case 2:  return { scorePlaceholder: '6-4, 7-5', pointsLabel: 'Games', locationLabel: 'Court', matchVerb: 'plays' };
        // …
        case 7:  return { scorePlaceholder: '1:23.45', pointsLabel: 'Time',  locationLabel: 'Lane',  matchVerb: 'races' };
    }
}
```

### 9.4 api-client

Add `tournamentDraws.ts` module with: `create`, `list`, `read`,
`patchMatch`, `publish`, `remove`. Shapes match §8.

---

## 10. Verification

```bash
CRM="https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod"
TOKEN="…"   # owner JWT
T=191       # tournament

# 1. Create a sectional_knockout draw from seeded entries
curl -s -X POST "$CRM/crm/tournaments/$T/draws" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"format":"sectional_knockout","section_size":6,"advance_per_section":2,"seeding":"random"}' \
    | jq '{format,id:.data.id,sections:(.data.sections|length),knockout_rounds:(.data.knockout.rounds|length)}'
# → { format: 'sectional_knockout', id: 1, sections: 16, knockout_rounds: 5 }

# 2. Publish it
curl -s -X POST "$CRM/crm/tournaments/$T/draws/1/publish" \
    -H "Authorization: Bearer $TOKEN" | jq '.data.status'
# → 'published'  — and 96 emails fire to nev+torny-tNNN addresses

# 3. Record section A match 1 result (match-play)
MATCH_ID=…   # from step 1 response
curl -s -X PATCH "$CRM/crm/tournaments/$T/draws/1/matches/$MATCH_ID" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"entries":[{"entry_id":1,"points_for":21,"points_against":14},
                     {"entry_id":17,"points_for":14,"points_against":21}],
         "winner_entry_id":1}' \
    | jq '.data'

# 4. Public view
curl -s "$CRM/public/tournaments/naenae-mens-singles-champ-2026/draw" | jq '.data.draw.sections[0].standings[:3]'

# 5. Regatta smoke (requires a dragon-boat tournament)
curl -s -X POST "$CRM/crm/tournaments/$T2/draws" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"format":"regatta","lanes_count":6,"advance_per_race":2,"seeding":"random"}' \
    | jq '.data.heats | length'
```

---

## 11. Pass criteria

- ✓ `POST /crm/tournaments/{id}/draws` generates a valid draw for
  every (format, size) combination in §4. Bye logic correct.
- ✓ `PATCH .../matches/{match_id}` updates slot entries + rolls
  section standings + auto-advances winners into the next match.
- ✓ On `sections_complete_at`, backend auto-populates the knockout
  skeleton with advanced entries + fires advancement email.
- ✓ `POST .../publish` emails every confirmed entry's captain
  (Phase 1) with their first match. `draw_notified_at` stamped.
- ✓ `GET /public/tournaments/{slug}/draw` returns the shape in §7,
  cached 30s.
- ✓ Soft-delete on draft works. Soft-delete on published requires
  `?force=true` + admin role.
- ✓ Multi-sport terminology picked up from `clubs_data.sport_id` on
  the FE. Score inputs display correct placeholders.
- ✓ Phase 2: `regatta` format generates valid heat → semis → final
  structure. Race match-entries store `finish_position` + optional
  `finish_time`.
- ✓ Phase 2: roster-member emails sent in addition to captain.
- ✓ Phase 2: editing a published draw's entry swap re-emails the two
  affected entrants.

---

## 12. Non-goals

- WebSocket live updates. Clients refresh / poll.
- Automatic match scheduling against rink availability. Organiser
  sets location + time manually.
- Draw export to PDF. Nice-to-have, defer.
- Spectator notifications / follow-a-team. Defer.
- Draw templates ("use last year's bracket config"). Defer.
- Sport-aware score validation. Backend accepts any int for
  `points_for`; UI can validate client-side per sport.
- Automatic withdrawal handling mid-draw (someone pulls out — assume
  organiser edits manually via the edit-after-publish path in Phase 2).
- Tournament discovery / public listing. Brief 47 covers that; this
  brief only adds the `/draw` endpoint under an existing tournament
  URL.

---

## 13. Contact

Nev on Slack (`#torny-eng`). Phase 1 is ~3 days backend + ~4 days
FE. Phase 2 adds ~2 days backend (regatta algo + roster emails + edit
re-email) + ~2 days FE (regatta view + edit UI). Phase 3 whenever
someone needs it.

Draw data for 191 is already seeded (96 entries, see
`docs/5-testing/TEST_DATA_SEEDS.md`) — FE can start as soon as the
backend ships Phase 1.
