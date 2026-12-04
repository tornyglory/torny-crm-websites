# Brief 148 — Move club-specific member fields onto custom facets

> **STATUS — BACKEND NOT YET STARTED.** FE is ready to flip the moment this ships; no FE scaffolding merged yet. **Three asks**: (a) return a member's custom-facet values on the detail read, (b) accept custom-facet patches on `PATCH /clubs/:cid/members/:userId`, (c) migrate the bowls-specific columns (`title`, `playing_level`, `preferred_position`) into custom facets for clubs that use them. Position group (brief 147) and this brief use the same pattern so they're a natural pair to ship together.

**Prereq:** brief 105 (custom facets infrastructure) shipped. Brief 147 (position_group → custom facet) in flight / aligned.

**Related briefs:**
- Brief 83 — original members list + CRUD.
- Brief 105 — custom facets infrastructure (what we're reusing).
- Brief 146 — introduced the hardcoded `position_group` enum we're backing out of.
- Brief 147 — moves `position_group` specifically onto a custom "Seat" field.

---

## 1. Why

Look at the Member Detail sidebar for Nev Rodda:

```
PROFILE
IDENTITY
  EMAIL, PHONE, DATE OF BIRTH, ADDRESS      ← personal, stays
ROSTER
  SEAT: Board                               ← moves (brief 147)
  ROLE: Admin                               ← CRM permission, stays
  TITLE: Playing Board Member               ← moves
  POSITION GROUP: Board                     ← moves (brief 147)
  PLAYING LEVEL: Grade A                    ← moves (bowls-specific)
  PREFERRED POSITION: Skip                  ← moves (bowls-specific)
  PUBLIC DIRECTORY: Hidden                  ← universal privacy, stays
MEMBERSHIP
  TIER, STATUS, JOINED DATE, PAYMENT…       ← money, stays
```

Three fields on this sidebar — **TITLE**, **PLAYING LEVEL**, **PREFERRED POSITION** — are club-specific concepts that belong on a per-club taxonomy, not in the schema:

- A tennis club doesn't have "Skip" or "Grade A". It has NTRP ratings and doubles-vs-singles preference.
- A chess club has ELO ratings and board colour preference.
- A bowls club has exactly these values — but nothing stops a bowls club from wanting a *fourth* custom field we'd never anticipate.

The honest move: treat the member record as **personal identity + money + CRM permission**, and let every other dimension live on custom facets per club. Admins already have the UI (Settings → Custom fields) and the FE-side chip surfacing (brief 105 §3.4). All that's missing is the backend plumbing for reading + writing those values on individual members.

---

## 2. What moves, what stays

### 2.1 Stays on `club_members` / `users`

Fields that every club regardless of sport uses:

- `name`, `email`, `phone`, `dob`, `address`, `avatar_url` — personal identity
- `role` (brief 146 — CRM permission: `'player' | 'member'`)
- `member_status` (brief 145 — lifecycle: `'member' | 'lead' | 'pending' | 'lapsed'`)
- `membership_type_id` + `club_memberships.*` — the money relationship
- `joined_date`, `payment_due_date`, `revoked_at` — timeline markers
- `public_visible` — universal privacy toggle (every club needs this)
- `bio` — universal "tell us about yourself" text (every club needs this)
- `notes` — admin-only free text (universal)

### 2.2 Moves to custom facets

- `title` (e.g. "Playing Board Member", "Secretary", "Treasurer") — club-specific
- `playing_level` (e.g. "Grade A", "Grade B", "Grade C") — sport-specific
- `preferred_position` (e.g. "Skip", "Third", "Second", "Lead", "Singles") — sport-specific
- `position_group` (brief 147 — already in flight) — handled there, same migration pattern

---

## 3. Base URL cheat sheet

| Endpoint | Method | Base URL |
|---|---|---|
| `/clubs/{club_id}/members/{user_id}` | `GET`, `PATCH` | `CRM` (`https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod/`) |

---

## 4. Read shape — member detail response

Add a `custom_facets` object to the member payload, keyed by facet slug, with either a scalar value or an array (for `multi_select` / `checkboxes`):

```jsonc
{
    "status": "success",
    "data": {
        "user_id":        1234,
        "name":           "Nev Rodda",
        "email":          "nev@qubestudio.co.nz",
        "phone":          "021426168",
        "role":           "member",
        "member_status":  "member",
        "bio":            "…",
        "public_visible": false,

        "membership": {
            "type_id":      44,
            "type_name":    "Playing Board Member",
            "payment_status": "paid",
            …
        },

        "custom_facets": {
            "seat":              "board",                       // brief 147
            "title":             "Playing Board Member",
            "playing_level":     "grade-a",
            "preferred_position": "skip"
        }
    }
}
```

Omit facets with no value rather than returning `null`. Admins can tell "not set" from the absence of the key.

The `GET /clubs/:cid/members` list response can stay as-is for now (no custom_facets on list rows) — the detail view is where the Edit modal fetches from.

### 4.1 Backwards-compat columns

Keep returning the legacy columns (`title`, `playing_level`, `preferred_position`, `position_group`) on the response during the migration + a grace window. The FE's chip renderer + public MembersSearchBlock read them; a later brief migrates those surfaces to `custom_facets` and we can drop the columns then.

---

## 5. Write shape — PATCH /members/:user_id

Extend `UpdateMemberPatch` with a single `custom_facets` object. Keys are facet slugs; values follow the same typing as the public join form (`FacetValueInput`):

```jsonc
PATCH /clubs/5/members/1234
{
    "custom_facets": {
        "playing_level":     "grade-b",      // updated
        "preferred_position": null,           // cleared
        "title":             "Secretary"      // updated
        // Unspecified slugs are left alone — classic partial-update
    }
}
```

Validation:

- Unknown slugs → `422 { code: 'invalid_facet_slug', slug: '<slug>' }`.
- Value doesn't match `input_type` or isn't in the facet's option set → `422 { code: 'invalid_facet_value', slug: '<slug>' }`.
- `null` clears the stored value for that slug.

The legacy columns (`title`, `playing_level`, `preferred_position`, `position_group`) stay accepted as top-level fields on the PATCH during the grace window. On write:

- If the admin patches BOTH the legacy column AND the matching custom facet, the facet value wins (more canonical). Log a warning so we spot this in traffic before removing the columns.
- If only the legacy column is patched, mirror it into the matching custom facet too so the data stays coherent.

### 5.1 Permission

Same role gate as the rest of `PATCH /members/:userId` — admin+ with `members:write`. Nothing new.

---

## 6. Data migration

### 6.1 Seed default facets per club

For clubs that have any non-null values on the legacy columns, seed matching facets. SQL sketch (one club at a time; wrap each in a transaction):

```sql
-- Title (free text, not searchable — too high-cardinality for a chip row)
INSERT INTO custom_facets (club_id, slug, label, input_type, required, searchable, section_key, display_order, is_active)
VALUES (<club_id>, 'title', 'Title', 'text', 0, 0, 'about_you', 20, 1);

-- Playing level (dropdown, searchable)
INSERT INTO custom_facets (club_id, slug, label, input_type, required, searchable, section_key, display_order, is_active)
VALUES (<club_id>, 'playing_level', 'Playing level', 'select', 0, 1, 'about_you', 30, 1);
-- Options derived from existing values:
INSERT INTO custom_facet_options (facet_id, value, label, display_order)
SELECT @facet_id, playing_level, playing_level, ROW_NUMBER() OVER (ORDER BY playing_level)
FROM (SELECT DISTINCT playing_level FROM club_members WHERE club_id = <club_id> AND playing_level IS NOT NULL) d;

-- Preferred position (dropdown, searchable)
INSERT INTO custom_facets (club_id, slug, label, input_type, required, searchable, section_key, display_order, is_active)
VALUES (<club_id>, 'preferred_position', 'Preferred position', 'select', 0, 1, 'about_you', 40, 1);
-- … same option-derivation pattern
```

Clubs with zero non-null values on a column → skip the seed for that column.

### 6.2 Backfill existing values

```sql
INSERT INTO custom_facet_values (member_id, facet_id, value)
SELECT cm.user_id, @title_facet_id, cm.title
FROM club_members cm
WHERE cm.club_id = <club_id> AND cm.title IS NOT NULL;

-- … repeat for playing_level, preferred_position
```

After the migration runs, every member who had a legacy column value also has a matching `custom_facet_values` row. The Edit modal will pre-populate from the new source immediately.

### 6.3 Column deprecation (deferred)

Not in this brief. Columns stay on `club_members`; the chip renderer + public MembersSearchBlock keep reading them. A follow-up brief migrates those two surfaces and removes the columns.

---

## 7. Verification (Naenae)

```bash
CRM="https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod"
TOKEN="…admin+ JWT…"
CLUB=5
USER=8    # Nev Rodda

# 1. Facet definitions seeded
curl -s "https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod/clubs/$CLUB/custom-facets" \
  -H "Authorization: Bearer $TOKEN" \
  | jq '[.data.facets[] | select(.slug | IN("seat","title","playing_level","preferred_position")) | .slug]'
# → ["seat","title","playing_level","preferred_position"]  (order may vary)

# 2. Member detail now carries custom_facets
curl -s "$CRM/clubs/$CLUB/members/$USER" -H "Authorization: Bearer $TOKEN" \
  | jq '.data.custom_facets'
# → { "seat": "board", "title": "Playing Board Member", "playing_level": "grade-a", "preferred_position": "skip" }

# 3. PATCH a facet value
curl -s -X PATCH "$CRM/clubs/$CLUB/members/$USER" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"custom_facets":{"playing_level":"grade-b"}}' \
  | jq '.data.custom_facets.playing_level'
# → "grade-b"

# 4. Clear a facet value
curl -s -X PATCH "$CRM/clubs/$CLUB/members/$USER" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"custom_facets":{"preferred_position":null}}' \
  | jq '.data.custom_facets.preferred_position // "cleared"'
# → "cleared"

# 5. Invalid slug → 422
curl -s -X PATCH "$CRM/clubs/$CLUB/members/$USER" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"custom_facets":{"nonsense_slug":"foo"}}' \
  | jq '{code, slug}'
# → { "code": "invalid_facet_slug", "slug": "nonsense_slug" }

# 6. Legacy column + matching facet on same PATCH — facet wins, legacy mirrored
curl -s -X PATCH "$CRM/clubs/$CLUB/members/$USER" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"preferred_position":"lead","custom_facets":{"preferred_position":"skip"}}' \
  | jq '{facet: .data.custom_facets.preferred_position, column: .data.preferred_position}'
# → { "facet": "skip", "column": "skip" }
```

---

## 8. Pass criteria

- ✓ `GET /clubs/:cid/members/:userId` returns a `custom_facets` object with the member's current facet values.
- ✓ `PATCH /clubs/:cid/members/:userId` accepts `custom_facets: { [slug]: FacetValueInput }` and writes to `custom_facet_values`.
- ✓ Unknown slug → 422 `invalid_facet_slug` with the offending slug in the body.
- ✓ Value mismatched to `input_type` / option set → 422 `invalid_facet_value`.
- ✓ After migration, every Naenae member with a legacy `title` / `playing_level` / `preferred_position` value has a matching `custom_facet_values` row.
- ✓ Seeded facets appear on `/clubs/:cid/custom-facets` without the admin having to add them.
- ✓ Legacy columns continue to populate on both read and write during the grace window.
- ✓ The Members list's chip row (brief 105 §3.4) picks up the new searchable facets automatically — no FE change needed for that.

---

## 9. Non-goals

- Removing `title` / `playing_level` / `preferred_position` / `position_group` from `club_members`. Deferred until the two remaining consumers (detail-view chip, public MembersSearchBlock) migrate off them.
- Changing the public MembersSearchBlock. That block groups by `position_group` today; a later brief decides whether it reads from `custom_facets` or a sibling field.
- Automated facet creation for *every* club. Only clubs with at least one non-null legacy value get the seed — a brand-new club doesn't get three empty facets forced on them.
- Multi-select migration. Current legacy columns are scalar. If a club later wants multi-value fields (e.g. "Preferred positions: Lead + Second"), they add a `multi_select` facet themselves.
- A permissioned "who can edit which facet" model. Facet writes follow the member PATCH gate (admin+ with `members:write`). Owner-only facets are out of scope.

---

## 10. FE follow-up (reference, not in this brief)

Once the backend ships:

- `apps/crm/src/views/members/MemberDetailView.vue` — Edit modal: `v-for` over `customFacets.value` (from `listFacets(clubId)`), render a `TornySelect` / text / checkbox / date per facet based on `input_type`, seed from `member.value.custom_facets[slug]`, diff into the PATCH's `custom_facets` object on Save.
- No new api-client types needed — `CustomFacet`, `FacetValueInput` already live in `packages/api-client/src/resources/customFacets.ts`.

~2 hours of FE after the backend lands.

---

## 11. Contact

Nev on Slack (`#torny-eng`). Ship order recommendation: brief 147 → this brief. They share the migration pattern and the FE tie-in. Together they change the admin mental model from "hardcoded sport fields" to "every club defines its own taxonomy."
