# Brief 149 — Saved member segments · **LIVE**

> Backend for brief 149 shipped. This file is the **FE delta** —
> contract shift (base URL), confirmed shapes, and the localStorage →
> API migration plan the composable swap follows.

Original spec: `149-saved-member-segments.md`.

---

## 1. Base URL — **Venue API, not CRM API**

The brief specified `CRM_BASE` (`byi59x19m4…`). These five routes
actually ship on the **Venue API** (`tbqlfxlc0e…`).

| Brief said | Actually ships at |
|---|---|
| `https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod` | `https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod` |

Reason: the CRM API's CloudFormation stack hit its 500-resource cap on
2026-12-03. Every new endpoint since has landed on venue-stack. Nothing
about the request / response shape changes — same JWT, same path under
`/clubs/{club_id}/segments`, same error codes.

**Action for FE:** add a `VENUE_API_BASE` config entry (reused by
analytics / profile / reviews / coords as they migrate) and target it
from `useSegments`. The existing `CRM_BASE` stays for already-shipped
routes.

---

## 2. Endpoints

Base: `${VENUE_API_BASE}/clubs/{club_id}/segments`

Auth: `admin+` on the club. `player` / `member` → `403 forbidden`.

| Method | Path | Returns | Notes |
|---|---|---|---|
| `GET` | `/clubs/{cid}/segments` | `{ segments: [...] }` | Active only, `updated_at DESC` |
| `POST` | `/clubs/{cid}/segments` | `201` + created row | `409 name_in_use` on collision |
| `GET` | `/clubs/{cid}/segments/{sid}` | single row | `404` if deleted or not on this club |
| `PATCH` | `/clubs/{cid}/segments/{sid}` | updated row | Partial — send `name`, `filters`, or both |
| `DELETE` | `/clubs/{cid}/segments/{sid}` | `204` | Soft delete; name becomes reusable |

Response envelope on everything but DELETE:
`{ status: 'success' | 'error', data | code | message, … }`.

---

## 3. Confirmed `Segment` shape

```ts
interface Segment {
    segment_id: number
    name:       string                         // ≤ 80, case-insensitive-unique per club
    filters:    ListRosterParams               // same shape as GET /clubs/:id/members
    created_by: { user_id: number; name: string | null }
    created_at: string                         // ISO 8601
    updated_at: string                         // ISO 8601
}
```

### `filters` — exactly `ListRosterParams`

```ts
interface ListRosterParams {
    status?:               'all' | 'active' | 'pending' | 'lapsed' | 'lead' | 'prospect' | 'visitor'
    role?:                 'owner' | 'admin' | 'member' | 'player' | null
    search?:               string | null
    membership_type_slug?: string[]            // e.g. ['social-member']; 'none' matches tier-less
    season_id?:            number | null
    exclude_revoked?:      boolean
    facets?:               Record<string, string[]>    // slug → values; OR within, AND across
    sort?:                 string                      // 'name' | 'joined_at' | '-joined_at' | 'member_number' | 'updated_at'
}
```

Server-side validation:
- `status` / `role` / `sort` → enum check.
- `facets` keys → must be slugs on the club's active facets (brief 105).
- `season_id` → must belong to the club.
- `membership_type_slug` → shape only; unknown slugs just return 0 rows.

Unknown root keys pass through untouched — so the next `ListRosterParams`
field (e.g. `tag`) can live in segments immediately without a backend
change.

---

## 4. Error codes

All 400 / 409 errors:
```json
{ "status": "error", "code": "<code>", "message": "<human>", "slug"?: "<offender>", "season_id"?: 12 }
```

| HTTP | code | When |
|---|---|---|
| 400 | `name_missing` | name empty / whitespace-only |
| 400 | `name_too_long` | name > 80 |
| 400 | `invalid_filter_shape` | filters bad shape / enum / size |
| 400 | `invalid_facet_slug` | slug not active on the club — `slug` field echoes offender |
| 400 | `invalid_season_id` | season_id not on the club — `season_id` field echoes offender |
| 400 | `invalid_sort` | sort key unrecognised |
| 400 | `empty_patch` | PATCH with no `name` or `filters` |
| 400 | `bad_json` | body not valid JSON |
| 400 | `bad_params` | missing path params |
| 401 | `unauthorized` | — |
| 403 | `forbidden` | caller isn't admin+ |
| 404 | `not_found` | segment id unknown on this club (incl. soft-deleted) |
| 409 | `name_in_use` | create / rename collides with an active name (case-insensitive) |

---

## 5. Applying a segment → members list

Pass `filters` straight to `GET /clubs/{cid}/members`:

```ts
function toQuery(f: ListRosterParams): URLSearchParams {
    const q = new URLSearchParams()
    if (f.status)          q.set('status', f.status)
    if (f.role)            q.set('role', f.role)
    if (f.search)          q.set('search', f.search)
    if (f.exclude_revoked) q.set('exclude_revoked', '1')
    if (f.sort)            q.set('sort', f.sort)
    if (f.season_id != null) q.set('season_id', String(f.season_id))
    if (f.membership_type_slug?.length) q.set('membership_type_slug', f.membership_type_slug.join(','))
    for (const [slug, values] of Object.entries(f.facets ?? {})) {
        if (values.length) q.set(`facet_${slug}`, values.join(','))
    }
    return q
}
```

For Compose recipients: post `filters` directly as the `recipients.filter`
payload on the bulk-email endpoint. Same JSON, same resolver — the FE's
`BulkEmailRecipientsFilter.filter` type already mirrors this shape.

---

## 6. Migration — localStorage → API

Today: `useSegments(clubId)` reads / writes
`localStorage['torny.segments.club.<cid>']`. The Members page's "Load
segment" + Compose's audience picker consume that composable.

Swap steps:

1. **Boot-time hydration** on first `useSegments` call after the swap
   ships:
   - If admin+ on the club:
     - `GET /clubs/{cid}/segments` → server list.
     - Read `localStorage['torny.segments.club.<cid>']` → local list.
     - For each local segment whose name isn't on the server list:
       - `POST /clubs/{cid}/segments` to push it up.
       - On 409, rename to `"<name> (local)"` and retry.
     - After hydration, blank the localStorage key.
   - Non-admin: leave localStorage as a read-only source (they can't
     write to the API anyway).
2. **Composable surface stays the same** — `list()`, `create(name, filters)`,
   `rename(id, name)`, `updateFilters(id, filters)`, `remove(id)`. Only
   internals change from localStorage → authedFetch.
3. **Drop the localStorage branch** in a follow-up release once every
   active admin has signed in post-swap.

A once-off hydration script in the app layer is cleaner than a
server-side import endpoint — the API accepts segments one at a time
anyway and the app already knows which club's localStorage to drain.

---

## 7. QA checklist

- [ ] `VENUE_API_BASE` env wired; `useSegments` targets it.
- [ ] Create a segment → appears in list ordered by `updated_at DESC`.
- [ ] Case-insensitive duplicate name → `409 name_in_use` surfaced
      inline as "already in use".
- [ ] Rename → segment jumps to top of list.
- [ ] Soft-delete → disappears; same name reusable immediately.
- [ ] Bad facet slug → `400 invalid_facet_slug` with offending `slug`
      echoed.
- [ ] Apply a segment → members list applies the filter; count matches
      the rail's manual-filter result.
- [ ] Compose recipient picker populates from the same segments list.
- [ ] Hydration: localStorage-only segments push to the API on first
      admin open post-swap, then localStorage stops being read.
- [ ] Non-admin → create / patch / delete returns `403 forbidden`
      (dropdown stays read-only).

---

## 8. Open questions (deferred)

- **`season_id` in segments.** Validated but unused by the members list
  unless the admin picks a season in the picker. Keep persisting it —
  the "paid for 2026/27" segment is a real use case.
- **Count preview on the segment card.** FE can just hit
  `GET /clubs/{cid}/members?limit=0` with the stored `filters` for a
  cheap `total_items`. If that gets hot we'll add a dedicated
  `/segments/{sid}/count` later.
- **`members:segments` permission grant.** Deferred to brief 94 phase
  3. Segments inherit the member-write gate until then.

---

## 9. Contact

Nev on Slack (`#torny-eng`).
