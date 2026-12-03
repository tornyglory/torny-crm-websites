# Brief 140 — Public member search returns ALL active members, not just Torny-linked

> **Status:** proposed. Small shape adjustment on `GET /public/clubs/{slug}/members` + the tournament `/enter` payload so the private-tournament roster picker surfaces every active club member — including CSV-imports and members who haven't claimed a Torny account.

**Prereq:** brief 78 §5 (public member search) — live. This brief widens its response shape and lifts the `user_id IS NOT NULL` filter.

**Related briefs:**
- Brief 78 — tournament entry checkout + member picker. Defines the current endpoint. This brief extends it.
- Brief 47 — tournaments backend. `/enter` payload shape. This brief adjusts how roster members are identified.
- Brief 139 — tournament entry gating (frontend). Unblocks "members can view the form" — but the picker still won't show non-Torny members until this brief ships.

---

## 1. The gap

Confirmed on `localhost:3001/tournaments/naenae-club-champ-singles-2026/enter` for a private tournament (2026-12-03). The captain types a known active club member's name into the MemberPicker and gets zero results — because that member was imported via CSV and hasn't claimed a Torny account.

Current backend filter (brief 78 §5):
> Only `club_members` rows where `status='active'` and `revoked_at IS NULL` are returned.

That filter is correct in intent, but the response shape:
```typescript
export interface PublicMemberMatch {
  user_id: number  // ← required
  first_name: string
  last_name: string
  handle: string | null
  initials: string
}
```
...forces the backend to also filter `user_id IS NOT NULL`. CSV imports (no login yet) are dropped.

Admins have told us the CSV-import path is the norm for established clubs — they bring in 50–200 members at a time via the member importer (brief 127-pattern), and most of those members never claim a Torny account. The picker needs to see them.

---

## 2. Scope

**In scope**

- Widen `GET /public/clubs/{slug}/members?search=...` response: `user_id` becomes `user_id: number | null`. New required field `club_member_id: number`.
- Drop the implicit `user_id IS NOT NULL` filter. Return every `club_members` row where `status='active' AND revoked_at IS NULL`.
- Mirror the widening on the existing `GET /public/clubs/{slug}/members` (no `search`, used by the public "Members" directory block) — same payload shape so FE consumers don't need two type variants.
- Extend tournament `/enter` roster payload to accept `club_member_id` as the primary identifier. `user_id` stays optional for backwards compatibility with existing clients.
- `/enter` validates that each `club_member_id` belongs to the host club + has `status='active'` — same intent as the current `user_id` check.

**Out of scope**

- Any admin UI changes. The CRM admin member list already shows every member regardless of claim state.
- Inviting unclaimed members during entry. If a captain picks a member without a Torny account, they're entered by `club_member_id`; no email prompt, no invite flow.
- Email / phone surfaces on the public endpoint. Still name-only per brief 78.
- Separate "claim account" prompt on the entry flow. If we want that, it's a later brief.

---

## 3. Response shape

### 3.1 `GET /public/clubs/{slug}/members?search=mei&limit=10`

```jsonc
{
    "status": "success",
    "data": {
        "members": [
            {
                "club_member_id": 8421,      // ← NEW, required
                "user_id":        3421,       // ← NOW NULLABLE
                "first_name":     "Mei",
                "last_name":      "Kawhai",
                "handle":         "meik",     // null when no Torny account
                "initials":       "MK"
            },
            {
                "club_member_id": 8432,
                "user_id":        null,        // CSV import, no Torny account yet
                "first_name":     "Terry",
                "last_name":      "Rhodes",
                "handle":         null,
                "initials":       "TR"
            }
        ]
    }
}
```

### 3.2 Same shape on the unfiltered endpoint (public members directory)

`GET /public/clubs/{slug}/members` (no `search`): same expanded shape. `handle: null` + `user_id: null` are both valid.

---

## 4. `/enter` roster payload

The current `/enter` roster shape (brief 78 §3):

```jsonc
{
    "roster": [
        { "position": "Skip", "user_id": 3421, "name": null }
    ]
}
```

Extended to accept `club_member_id` as the primary identifier:

```jsonc
{
    "roster": [
        { "position": "Skip", "club_member_id": 8421, "user_id": 3421, "name": null },
        { "position": "Lead", "club_member_id": 8432, "name": null }
    ]
}
```

**Resolution rules (server-side):**

- If `club_member_id` is set → use that as the source of truth. `user_id` is advisory; if the two disagree, prefer `club_member_id` and log the mismatch (shouldn't happen for picker-driven submissions).
- If only `user_id` is set → look up the matching `club_members` row by (club_id, user_id). Reject with `422 member_not_in_club` if missing. Backwards-compatible with clients that haven't been updated yet.
- If both NULL → `422 member_required`.
- `name` stays for the open (free-text) tournament path only; ignored when `club_member_id` or `user_id` is set.

### 4.1 Validation

| Field | Rule | 422 `code` |
|---|---|---|
| `club_member_id` | FK to `club_members.id` on the host club, `status='active'`, `revoked_at IS NULL` | `member_not_active` |
| `club_member_id` + `user_id` | consistent (same row) | silent — `club_member_id` wins |
| Both NULL + no `name` | member identifier missing | `member_required` |

### 4.2 No other `/enter` changes

Response envelope, Stripe handoff, captain contact — all unchanged.

---

## 5. FE wiring (after backend ships)

1. **api-client (`members.ts`)** — update `PublicMemberMatch` + `PublicMember` to add `club_member_id: number` (required) and widen `user_id: number | null`. No new resource.
2. **api-client (`tournaments.ts`)** — update `EnterTournamentInput.roster` item shape: add `club_member_id?: number | null`. Keep `user_id` optional.
3. **`apps/club-sites/components/MemberPicker.vue`** — surface all matches regardless of `user_id`. Add a small "No Torny account yet" meta chip for members with `user_id === null` (matches the explainer the CRM admin members list already uses).
4. **`apps/club-sites/pages/tournaments/[slug]/enter.vue`** — roster slot stores `pickedMember.club_member_id`. `buildRosterPayload()` sends `club_member_id` as the primary identifier; `user_id` only if known. No UX change beyond the picker breadth.

---

## 6. Verification

```bash
VENUE="https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod"
CRM="https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod"
SLUG="naenae-bowling-club"

# 1. Search returns both Torny-linked AND CSV-only members
curl -s "$CRM/public/clubs/$SLUG/members?search=te&limit=10" \
    | jq '.data.members[] | {id: .club_member_id, uid: .user_id, name: "\(.first_name) \(.last_name)"}'
# → expect mixed list; some entries with "uid": null

# 2. Unfiltered directory also returns non-Torny members
curl -s "$CRM/public/clubs/$SLUG/members?limit=50" \
    | jq '[.data.members[] | select(.user_id == null)] | length'
# → > 0 for a club with CSV imports

# 3. Enter a private tournament by club_member_id only (no user_id)
TID=42
curl -s -X POST "$CRM/tournaments/$TID/enter" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"team_name":"The Pickers","roster":[{"position":"Singles","club_member_id":8432}]}' \
    | jq '.data.status'
# → "pending" (or "confirmed" if admin-submitted)

# 4. Enter by legacy user_id — backwards compat still works
curl -s -X POST "$CRM/tournaments/$TID/enter" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"team_name":"The Pickers","roster":[{"position":"Singles","user_id":3421}]}' \
    | jq '.data.status'
# → "pending"

# 5. Revoked member → 422 even though user_id resolves
curl -s -X POST "$CRM/tournaments/$TID/enter" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"team_name":"X","roster":[{"position":"Singles","club_member_id":8900}]}' \
    | jq '.code'
# → "member_not_active"

# 6. Missing identifier → 422 member_required
curl -s -X POST "$CRM/tournaments/$TID/enter" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"team_name":"X","roster":[{"position":"Singles","name":"anonymous"}]}' \
    | jq '.code'
# → "member_required"
```

---

## 7. Pass criteria

- ✓ `GET /public/clubs/{slug}/members?search=…` returns all active members, including rows with `user_id IS NULL`.
- ✓ Response includes `club_member_id` (required) and `user_id` (nullable).
- ✓ Same shape on the unfiltered variant (no `search` param).
- ✓ `POST /tournaments/{id}/enter` accepts `club_member_id` in each roster item; falls back to `user_id` when `club_member_id` is absent.
- ✓ Revoked / non-member ids produce `422 member_not_active`.
- ✓ Missing both id + name produces `422 member_required`.
- ✓ Existing clients (brief 78 FE wiring) that send only `user_id` still succeed — backwards compatible.

---

## 8. Non-goals

- Account-claim prompt on the entry flow. If we want "Terry, claim your account to see your entries", that's a notification + landing page brief.
- Showing email or phone on the public endpoint. Still name-only.
- Sorting / filtering members by "has account vs not" on the public directory. Add if a club asks.
- Permissions changes. Any authed member of the club can still enter; public endpoint stays public.

---

## 9. Contact

Nev on Slack (`#torny-eng`). Small response-shape adjustment + a single-field acceptance tweak on `/enter`. Backwards-compatible; no FE change required to ship the backend side. Should fit in a half day given the existing endpoints.
