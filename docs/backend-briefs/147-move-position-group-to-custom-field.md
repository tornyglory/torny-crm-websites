# Brief 147 — Move `position_group` onto a per-club custom "Seat" field

> **STATUS — FE SHIPPED** on main (commit TBD). The Add-member modal no longer collects `position_group` (removed in favour of custom fields). Existing `position_group` chip rendering + the public directory block still read the current column so the switchover is seamless. **Backend work in this brief**: (a) seed a per-club "Seat" custom field, (b) migrate existing `position_group` values into that custom field for Naenae (and any other club that opted in), (c) stop requiring `position_group` on `POST /clubs/:cid/members`.

**Prereq:** brief 105 (custom facets) shipped. Brief 146 (position_group on member record) shipped.

**Related briefs:**
- Brief 83 — original members list + CRUD.
- Brief 105 — custom facets infrastructure (what we're reusing).
- Brief 146 — introduced the hardcoded `position_group` set we're backing out of.

---

## 1. Why

Brief 146 added a hardcoded enum for `position_group` (`board | committee | coach | junior | volunteer | life | captain | player | member | staff`). That's correct for a public-site directory block that needs cross-club consistency, but wrong as the *admin workflow's filter axis*:

- Every new club-specific role (surf lifesaving club's "Patrol Captain", chess club's "Arbiter") would need a backend enum update.
- Clubs that want to filter by something we didn't pre-define have no way to.
- Admins already have a working flexible system (Settings → Custom fields) for exactly this kind of club-defined taxonomy. Reinventing it with a fixed enum was the wrong call.

The honest move: **use custom fields** for the admin filter axis. Each club creates a "Seat" dropdown field with their own options, marks it searchable, and it becomes a filter chip in the Members list automatically (brief 105 §3.4 already wired this).

`position_group` stays in the column as a backwards-compat read for the public directory block (brief 35's MembersSearchBlock — section grouping across clubs) for now. A later brief may remove that too if we decide the block should also read a custom field.

---

## 2. Base URL cheat sheet

| Endpoint | Method | Base URL |
|---|---|---|
| `/clubs/{club_id}/custom-facets` | `POST` | `Venue` (`https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod/`) |
| `/clubs/{club_id}/members` | `POST` | `CRM` |

---

## 3. The migration

### 3.1 Seed a per-club "Seat" custom field

For each club that has non-default `position_group` values on existing rows (i.e. `position_group NOT IN ('member', 'player')`):

```sql
INSERT INTO custom_facets (club_id, slug, label, helper_text, input_type, required, searchable, section_key, display_order, is_active)
VALUES (
  <club_id>,
  'seat',
  'Seat',
  'Organisational position — board, committee, coach, etc.',
  'select',
  0,  -- not required
  1,  -- searchable → surfaces as a filter chip in the Members list
  'about_you',
  10,  -- or wherever makes sense per club
  1
);
```

Then populate the options from whatever `position_group` values that club actually uses:

```sql
INSERT INTO custom_facet_options (facet_id, value, label, display_order)
SELECT
  @facet_id,
  position_group,
  INITCAP(REPLACE(position_group, '_', ' ')),
  ROW_NUMBER() OVER (ORDER BY position_group)
FROM (
  SELECT DISTINCT position_group
  FROM club_members
  WHERE club_id = <club_id>
    AND position_group NOT IN ('member', 'player')
) AS distinct_positions;
```

**Audit note:** write the seeded facet to an admin audit log so the club owner can see "Torny added a Seat custom field for you based on existing data."

### 3.2 Backfill the facet values onto existing members

For each existing member row with a non-default `position_group`, insert a `custom_facet_values` row pointing to the matching option:

```sql
INSERT INTO custom_facet_values (member_id, facet_id, value)
SELECT
  cm.user_id,  -- or whatever the member-identifier column is
  @facet_id,
  cm.position_group
FROM club_members cm
WHERE cm.club_id = <club_id>
  AND cm.position_group NOT IN ('member', 'player');
```

After this runs, every member who used to have `position_group = 'board'` (etc.) also has `custom_facet_values.value = 'board'` for the Seat facet. Filtering by that chip in the Members list works immediately — brief 105 §2.4 wired the chip row to read these values.

### 3.3 Stop requiring `position_group` on add

`POST /clubs/:cid/members` already accepts `position_group` as **optional** per brief 146 §3.1. This brief doesn't change that — we're just noting that the FE no longer sends it. Keep the column populated with `'member'` (the server-side default) for all new rows going forward. If a specific admin flow ever needs to write it directly (e.g. a legacy import), the field stays accepted.

### 3.4 Deprecation path for the column

Not in this brief. `position_group` stays on `club_members` and stays in `GET /clubs/:cid/members` responses so:

- The MemberDetailView chip (`BOARD` next to Nev Rodda's name) keeps rendering from existing data.
- The public MembersSearchBlock (brief 35) keeps grouping public-site members by position until it's rewired to custom fields.

A follow-up brief can remove the column once those two surfaces have migrated.

---

## 4. Verification (Naenae)

```bash
VENUE="https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod"
CRM="https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod"
TOKEN="…owner JWT…"
CLUB=5

# 1. The Seat facet exists on Naenae after the migration
curl -s "$VENUE/clubs/$CLUB/custom-facets" -H "Authorization: Bearer $TOKEN" \
  | jq '.data.facets[] | select(.slug == "seat") | {label, searchable, options: [.options[].value]}'
# → { "label": "Seat", "searchable": true, "options": ["board", "committee", …] }

# 2. Nev Rodda (BOARD) now has a custom-facet value matching
curl -s "$CRM/clubs/$CLUB/members?search=nev+rodda&limit=5" -H "Authorization: Bearer $TOKEN" \
  | jq '.data.members[] | {name, position_group, seat: (.custom_facets.seat // null)}'
# → name: "Nev Rodda", position_group: "board", seat: "board"

# 3. Filtering by the Seat chip returns the same set
curl -s "$CRM/clubs/$CLUB/members?facet_seat=board&limit=50" -H "Authorization: Bearer $TOKEN" \
  | jq '.data.pagination.total_items'
# → non-zero (equal to the count of members with position_group = 'board')

# 4. Adding a member without position_group still works
curl -s -X POST "$CRM/clubs/$CLUB/members" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"email":"new-member@example.com","role":"player","member_status":"member","membership_type":"social-member"}' \
  | jq '.data | {role, position_group, resolution}'
# → { "role": "player", "position_group": "member", "resolution": "added" }  (server default)
```

---

## 5. Pass criteria

- ✓ Naenae has a "Seat" custom field with options matching the position_group values it actually used.
- ✓ Every Naenae member who had a non-default position_group now also has a matching `custom_facet_values` row for the Seat facet.
- ✓ The Seat chip appears in the Members list's filter row (automatic via brief 105 §3.4 because `searchable: true`).
- ✓ Filtering by `facet_seat=board` returns the same set as the old `position_group = 'board'` would have.
- ✓ `POST /clubs/:cid/members` still accepts (but no longer requires) `position_group`.
- ✓ The BOARD chip next to Nev Rodda's name still renders (reads from `position_group`, no change).
- ✓ Public directory block (MembersSearchBlock) still groups by `position_group` (no change).

---

## 6. Non-goals

- Removing the `position_group` column. Keep it populated (server default or legacy values) so the chip renderer + public directory block work until they're migrated separately.
- Changing the MembersSearchBlock on the public site. A later brief decides whether it reads from `position_group` or a custom facet.
- Removing legacy `staff` / `prospect` / `visitor` values. Brief 145 already deprecated the status variants; `staff` as a position stays as a legacy alias.
- Automated detection of "this club needs the Seat field." Clubs that only use `'member'` / `'player'` defaults don't need a Seat facet — skip them in the migration.
- Admin UI for editing an individual member's Seat value. That lives on the existing custom-facet surface (brief 105). No new modal needed.

---

## 7. Contact

Nev on Slack (`#torny-eng`). FE has already dropped the Position dropdown from the Add-member modal. Expected order of ops: run §3.1 + §3.2 for Naenae first, verify the chip appears, then roll out to other clubs that have non-default `position_group` data. Low-risk — reversible by truncating `custom_facet_values` for the Seat facet.
