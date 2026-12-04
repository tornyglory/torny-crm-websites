# Brief 145 — Collapse `prospect` + `visitor` into `lead`

> **STATUS — FE SHIPPED ahead** on main (commit TBD). The CRM already renders `prospect` + `visitor` rows as `Lead` via a lookup map and the chip row now reads `All · Lead · Pending · Active · Lapsed`. Backend changes here are the follow-up to realign data + API values. **No FE changes needed after this ships** — the legacy aliases stay in the TS unions as a safety net.

**Prereq:** none. Brief 143 (members pagination) + brief 144 (season picker) shipped.

**Related briefs:**
- Brief 56 — original `member_status` column (where the prospect/visitor split was introduced).
- Brief 83 — original members list + CRUD.
- Brief 143 — members pagination.
- Brief 144 — season picker wiring.

---

## 1. Why

Five lifecycle statuses was one too many. `prospect` and `visitor` overlap heavily in how they're used:

- Both mean "not yet a paying member, informal relationship."
- Both are set by the same Enquiries → Convert flow.
- Both have identical billing semantics (no tier, no invoice, no subs).
- The admin-facing hint text for "Prospect" literally reads **"Lead — no tier, no invite, no subs"** — i.e. the only sub-type we offer is also a lead. The distinction was theoretical from day one.

Meanwhile the UI is paying a cost for it: two always-zero chip buttons on every club's Members view, two duplicate audience options in SendEmailModal, and two convert buttons in EnquiryDetailView that do the same thing.

Collapse them into a single `lead` bucket. Net result for admins:

- **Chip row** goes from `All · Active · Prospect · Visitor · Pending · Lapsed` → `All · Lead · Pending · Active · Lapsed`.
- **Enquiry convert** goes from `Prospect · Visitor · Member` → `Lead · Member`.
- **Email audience** goes from `Prospects · Visitors · …` → `Leads · …`.

Naenae's data has zero prospect or visitor rows today (brand-new import). Other clubs may have a handful of historical rows to migrate.

---

## 2. Scope of backend changes

Three API surfaces + one data migration.

### 2.1 `GET /clubs/:cid/members`

Accept **`status=lead`** as a filter value. During the migration window, treat it as `status IN ('lead', 'prospect', 'visitor')` so FE calls that send `lead` match the mixed data. After migration, it collapses to a single column check.

Reject `status=prospect` and `status=visitor` with `bad_filter` **after** the migration + a short grace window (~1 month). Before that: keep accepting them for any admins who deep-linked a filtered URL.

### 2.2 `GET /clubs/:cid/members` — response shape

- **`members[].computed_status`**: emit `lead` for any row where the stored `member_status IN ('lead', 'prospect', 'visitor')`. The FE already maps the legacy values to `Lead` so returning them still works, but returning `lead` uniformly is cleaner and shrinks the payload.
- **`counts`** envelope: add a `lead: number` field alongside the existing `active | pending | lapsed | total`. Before this lands, the FE derives `lead = total - active - pending - lapsed` which is correct arithmetic but fragile — a dedicated field makes it explicit.
- **`filters`** envelope: when `status=lead` was sent, echo `"status": "lead"` back (same convention as other filters).

### 2.3 `POST /clubs/:cid/members` (add) + the Enquiries → Convert path

- Accept `member_status: 'lead'` as the canonical input for the non-paying bucket.
- Accept `member_status: 'prospect'` and `member_status: 'visitor'` for backwards compat — write them as `lead` into the DB. (Prevents breakage if any admin's browser is holding a stale cached form.)
- After the grace window, reject the legacy values with `invalid_member_status`.

### 2.4 Data migration

```sql
UPDATE club_members
   SET member_status = 'lead'
 WHERE member_status IN ('prospect', 'visitor');
```

Check counts first — cross-club this may touch tens of rows at most. If any row has notes or audit history referencing the old category, leave that intact (the notes are free text, no need to rewrite).

Run after §2.1 + §2.3 are live so there's no window where the FE is sending a value the API doesn't accept or vice versa.

---

## 3. What FE already does (reference)

Just so the backend engineer can sanity-check the contract:

- `packages/api-client/src/resources/members.ts` — `MemberStatus` + `MemberType` unions now include `lead` alongside the legacy aliases (prospect/visitor). The legacy ones stay in the TS types permanently as a safety net for old rows that didn't migrate; the backend can stop *emitting* them any time.
- `apps/crm/src/views/members/MembersView.vue`:
  - Local `MemberStatus` type is `'Active' | 'Lead' | 'Pending' | 'Lapsed'`.
  - Chip row renders exactly those four (plus `All`).
  - `rosterToView.statusMap` maps `prospect | visitor | lead` → `'Lead'` so legacy rows render correctly until §2.4 runs.
  - `UI_TO_API_STATUS` sends `status=lead` when the Lead chip is clicked.
  - `counts.Lead` derives from `total - active - pending - lapsed` until §2.2 adds the dedicated field.
- `apps/crm/src/views/enquiries/EnquiryDetailView.vue` — Convert flow now offers `Lead | Member` and sends `member_status: 'lead'` on the new path.
- `apps/crm/src/components/modals/SendEmailModal.vue` — audience row offers `Leads` instead of `Prospects` + `Visitors`.

---

## 4. Verification

```bash
CRM="https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod"
TOKEN="…"
CLUB=5

# 1. Filter by the new value — should return any rows in lead/prospect/visitor
curl -s "$CRM/clubs/$CLUB/members?status=lead&limit=5" -H "Authorization: Bearer $TOKEN" \
  | jq '{picked: .data.filters.status, total: .data.pagination.total_items, sample: [.data.members[0] | {name, computed_status}]}'
# → picked: "lead", computed_status: "lead"

# 2. Legacy value during grace window — should still work
curl -s "$CRM/clubs/$CLUB/members?status=prospect&limit=5" -H "Authorization: Bearer $TOKEN" \
  | jq '.data.pagination.total_items'
# → non-zero for clubs with legacy data, 0 otherwise

# 3. New `lead` field on the counts envelope
curl -s "$CRM/clubs/$CLUB/members?limit=1" -H "Authorization: Bearer $TOKEN" \
  | jq '.data.counts | {total, active, pending, lapsed, lead}'
# → all five fields present

# 4. After migration — DB has no prospect/visitor rows left
#    (run against your preferred DB CLI, not the API)
SELECT member_status, COUNT(*) FROM club_members
 WHERE member_status IN ('prospect', 'visitor')
 GROUP BY member_status;
# → empty

# 5. Add flow accepts the new value
curl -s -X POST "$CRM/clubs/$CLUB/members" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"email":"lead-test@example.com","first_name":"Test","last_name":"Lead","member_status":"lead"}' \
  | jq '.data.member.computed_status'
# → "lead"
```

---

## 5. Pass criteria

- ✓ `status=lead` matches all rows that previously had `status=prospect` OR `status=visitor` OR were `lead` natively.
- ✓ `computed_status` emits `lead` for all three legacy categories (plus the new one).
- ✓ `counts.lead` is populated in every roster response.
- ✓ Adding a member with `member_status: 'lead'` writes a `lead` row.
- ✓ Adding a member with the legacy `prospect` or `visitor` values still works during the grace window (writes as `lead`).
- ✓ Post-migration SQL: zero rows with `member_status IN ('prospect', 'visitor')`.
- ✓ FE's Lead chip count equals `counts.lead` (not derived from subtraction) once §2.2 ships.

---

## 6. Non-goals

- Changing anything about `active`, `pending`, `lapsed`. Those stay as-is.
- Removing the legacy aliases from the TypeScript unions. They stay as a safety net for old frozen data (e.g. an audit-log export) that may still reference them.
- Splitting payment-state out of `pending`. Brief 144 already clarified that `pending` means "mid-signup", not "payment overdue." That's a separate FE concern (standing column) not a backend change.
- Backfilling new fields onto historical audit rows. Notes referencing "the prospect we signed up last month" stay as-is.

---

## 7. Contact

Nev on Slack (`#torny-eng`). FE is already live with the new shape. Timing-wise this is low-urgency — nothing is broken — but we'd like §2.1 + §2.2 done before the grace-window reject in §2.3 so there's no surprise 400 on an old browser tab.
