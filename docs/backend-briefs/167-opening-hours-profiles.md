# Brief 167 — Named opening-hours profiles (Bistro, Pro shop, Winter …)

**Feature:** let clubs save one or more **named hours profiles** on the
club record and reference them from an `OpeningHoursBlock` instance.
Today a block either reads the club's canonical `/site.hours` or
per-block, per-day overrides stored on the block's own `props.hoursOverride`
JSON (brief 155 §5). Both have failure modes for clubs with sub-venues
(bistro, pro shop) whose hours differ from the main clubhouse and are
shared across multiple pages.

**Prereq:** none. Brief 155 ships the block + per-block override pattern;
this brief adds a shared, named alternative so admins don't have to
re-enter 7 override rows per block.

**Related briefs:**
- Brief 14 / 15 — public `/site` payload. Returns clubwide `hours [{ day,
  is_open, open, close }]`. This brief adds a sibling `hours_profiles`
  key alongside, same row shape.
- Brief 44 — clubwide trading hours on `clubs_data`. The column + shape
  profiles mimic.
- Brief 155 — `OpeningHoursBlock` data contract + per-block `hoursOverride`
  (frontend-only, no server state). This brief adds the server-backed
  alternative.
- Brief 125 — settings omnibus GET + partial-patch rhythm. The CRM will
  CRUD profiles under Settings → Opening hours using the same PATCH
  shape used elsewhere.

---

## 1. The gap

A bowls club commonly runs three different weekly rhythms under one
roof:

- **Clubhouse** — Mon–Sun, long hours, canonical `/site.hours`.
- **Bistro / restaurant** — Wed–Sun only, 12–2:30 lunch + 5:30–9
  dinner, shorter than the clubhouse by 4+ hours a day.
- **Pro shop** — Thu, Sat mornings only.

Today the admin has two options:

1. Drop an `OpeningHoursBlock` on the bistro page and use the per-block
   per-day override. **Problem:** 7 rows of data entry per block, and
   if bistro hours change next week they have to redo it on every page
   that mentions them (bistro page, home page, functions page).
2. Edit the clubwide `/site.hours` to match the bistro. **Wrong** —
   every page that doesn't override now says the whole clubhouse closes
   at 9pm.

Admins have told us this. One asked "why can't I just save a bistro
hours set and point things at it?" — today the honest answer is they
can't; brief 155 §5 was explicit that per-block hours are
frontend-only.

---

## 2. Scope

**In scope**

- New table `clubs_hours_profiles` with `(id, club_id, slug, name, hours JSON)`.
- CRUD endpoints under the existing settings surface:
  `GET /clubs/{club_id}/hours-profiles`,
  `POST /clubs/{club_id}/hours-profiles`,
  `PATCH /clubs/{club_id}/hours-profiles/{slug}`,
  `DELETE /clubs/{club_id}/hours-profiles/{slug}`.
- Public `/site` payload gains `hours_profiles` — a map from `slug` →
  the same 7-row shape as `/site.hours`, so the FE block resolves the
  profile at render time without an extra request.
- Row shape mirrors `/site.hours` 1:1 (`day`, `is_open`, `open`,
  `close`) so the FE's existing merge code in
  `OpeningHoursBlock.vue:92-101` keeps working unchanged.

**Out of scope**

- Per-day overrides on top of a profile. A block either reads the
  clubwide hours OR one named profile; it doesn't chain. Per-block
  per-day override (brief 155 §5 `hoursOverride`) still exists and
  still wins when both are set — it's a per-day tweak on top of the
  resolved base. Keeps the merge trivial.
- Holiday / public-holiday exception windows. Punt — same reasoning as
  brief 155 §5.
- Profile-level timezone override. The club's single timezone (brief
  155 §3) applies to every profile.
- A separate `ProfileBlock` type. Profiles are referenced from the
  existing `OpeningHoursBlock` via one new prop (§6).
- Sharing profiles across clubs. One profile belongs to one club.

---

## 3. Data model

New table. **One row per profile per club.** Migration next free number:

```sql
CREATE TABLE clubs_hours_profiles (
    id          INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    club_id     INT UNSIGNED NOT NULL,
    slug        VARCHAR(48)  NOT NULL,
    name        VARCHAR(80)  NOT NULL,
    hours       JSON         NOT NULL,
    created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY uniq_club_slug (club_id, slug),
    CONSTRAINT fk_hours_profiles_club FOREIGN KEY (club_id) REFERENCES clubs (id) ON DELETE CASCADE
) ENGINE=InnoDB;
```

**`slug`** — short kebab-case identifier the block's `hoursProfile`
prop references. Auto-derived from `name` on first write if omitted
(same `slugify` pass used elsewhere). Immutable after create — if an
admin renames "bistro" to "restaurant", the slug stays `bistro` so
existing block instances don't break. Add a `PATCH` endpoint for
`name` only.

**`hours`** — JSON array of exactly 7 rows, same shape as
`/site.hours`:

```jsonc
[
  { "day": "mon", "is_open": false, "open": null,    "close": null    },
  { "day": "tue", "is_open": false, "open": null,    "close": null    },
  { "day": "wed", "is_open": true,  "open": "12:00", "close": "21:00" },
  { "day": "thu", "is_open": true,  "open": "12:00", "close": "21:00" },
  { "day": "fri", "is_open": true,  "open": "12:00", "close": "22:00" },
  { "day": "sat", "is_open": true,  "open": "12:00", "close": "22:00" },
  { "day": "sun", "is_open": true,  "open": "12:00", "close": "21:00" }
]
```

Backend normalises to all 7 days on write (fills missing days with
`is_open: false, open: null, close: null`) — same contract brief 155
§2.2 asks for on `/site.hours`.

**Soft cap:** 10 profiles per club. Rejects the 11th POST with
`profiles_too_many` (400). Admin who hits this is doing something
unusual; a hard stop + "clean up unused profiles first" copy is
clearer than silently allowing an unbounded list.

---

## 4. `GET /site` — public payload

Adds one key alongside the existing `hours`:

```jsonc
{
  "contact":   { /* … unchanged … */ },
  "hours":     [ /* … clubwide, unchanged … */ ],
  "hours_profiles": {
    "bistro":  [ /* 7 rows */ ],
    "pro-shop":[ /* 7 rows */ ]
  }
}
```

- **Key always present.** Empty object `{}` when the club has no
  profiles. Keeps the FE type non-optional.
- Values are always 7-row arrays, same shape + normalisation as
  `/site.hours`.
- No separate `/site/hours-profiles` endpoint — the public site renders
  from one payload per page; inlining avoids a second round-trip.

---

## 5. CRM endpoints

All under the existing authenticated clubs surface, same auth + RBAC
as `PATCH /clubs/{club_id}/profile` (admin or hours-edit scope).

### 5.1 `GET /clubs/{club_id}/hours-profiles`

```jsonc
{
  "status": "success",
  "data": [
    {
      "slug": "bistro",
      "name": "Bistro",
      "hours": [ /* 7 rows */ ],
      "updated_at": "2026-12-14T09:21:00Z"
    },
    { /* … */ }
  ]
}
```

### 5.2 `POST /clubs/{club_id}/hours-profiles`

```jsonc
{
  "name":  "Bistro",
  "slug":  "bistro",         // optional; auto-derived from name if omitted
  "hours": [ /* 7 rows; backend fills gaps if < 7 */ ]
}
```

Returns the created profile on `201`. On slug collision, returns `409`
with `code: "slug_taken"`.

### 5.3 `PATCH /clubs/{club_id}/hours-profiles/{slug}`

Partial-patch on `name` and / or `hours`:

```jsonc
{
  "name":  "Bistro + cafe",            // optional
  "hours": [ /* 7 rows */ ]            // optional; full replacement, not per-day merge
}
```

- Slug is immutable (§3). Omitting it from the URL is not supported.
- `hours` is a full replacement — pass all 7 rows. Keeps the shape
  symmetrical with the omnibus `PATCH /settings` behaviour for
  clubwide hours.

### 5.4 `DELETE /clubs/{club_id}/hours-profiles/{slug}`

Returns `204` on success. **Does not cascade to blocks** — blocks
referencing a deleted profile fall back to `ctx.hours` at render time
(see §6). The admin saw the list in the CRM and chose to delete; FE
surfaces an "N blocks reference this profile" warning in the confirm
dialog so they don't do it by accident.

### 5.5 Validation

All endpoints return 400 (not 422) to match the brief-166 /
brief-125 pattern. Standard error shape
`{ status: "error", code, message, data? }`.

| Field | Rule | 400 `code` |
|---|---|---|
| `name` | 1–80 chars, trimmed | `name_invalid` |
| `slug` | 1–48 chars, matches `^[a-z0-9-]+$`, not reserved (`default`, `club`, `main`) | `slug_invalid` |
| `hours` | array; each row has `day` ∈ `{mon…sun}`, `is_open` bool, `open` / `close` HH:MM or null | `hours_invalid` (with `data: { day, field }`) |
| open ≥ close on same day | `open < close` unless `close` is `"00:00"` (midnight rollover — brief 155 §3.2) | `hours_invalid` |
| profile count after insert | ≤ 10 per club | `profiles_too_many` |

---

## 6. FE contract — `OpeningHoursBlock` prop

One new prop on `OpeningHoursProps` (packages/content-blocks/src/types.ts):

```ts
/** Slug of a saved hours profile (see brief 167). When set, the block
 *  resolves its base hours from `ctx.hoursProfiles[hoursProfile]`
 *  instead of `ctx.hours`. `hoursOverride` still wins per-day on top of
 *  whichever base is resolved. Omitted / empty = clubwide (default). */
hoursProfile?: string
```

Resolution order at render time (replaces the current logic in
`OpeningHoursBlock.vue:92-101`):

1. Base: if `hoursProfile` set and `ctx.hoursProfiles[hoursProfile]`
   exists → use that. Else → `ctx.hours`.
2. Overlay: apply `hoursOverride` rows day-by-day on top (existing
   behaviour, unchanged).
3. If `hoursProfile` is set but the referenced slug isn't in the
   payload (deleted profile) → silently fall back to `ctx.hours`. The
   CRM's delete-confirm warning (§5.4) is where the admin was told; no
   renderer-time error.

CRM editor adds a `<TornySelect>` dropdown in the block's inspector
panel:

```
Hours profile
┌──────────────────────────────────┐
│ Clubwide (default)             ▾ │
│ Bistro                           │
│ Pro shop                         │
└──────────────────────────────────┘
```

Options come from `ctx.hoursProfiles` keys. Empty string = clubwide
default (writes `hoursProfile: undefined`).

---

## 7. Settings surface (CRM FE, out of this brief)

Admins CRUD profiles under **Settings → Contact → Opening hours**,
in a collapsible section beneath the existing clubwide hours table.
A separate CRM-side task — the brief above is the server contract
only. One UX note worth the backend knowing: the FE will warn before
delete and show a count of blocks referencing the profile. That count
is computed FE-side by scanning the club's page JSON — no server
endpoint required.

---

## 8. Verification checklist

- `GET /site?subdomain=…` returns `hours_profiles` at the top level.
  Empty object when the club has no profiles; populated map
  otherwise. Each value is a 7-row array matching `/site.hours` shape.
- `POST /clubs/{id}/hours-profiles` with a valid body returns 201 and
  the created row. Re-POSTing the same slug returns 409
  `slug_taken`. 11th profile returns 400 `profiles_too_many`.
- `PATCH /clubs/{id}/hours-profiles/{slug}` with partial `{ name }` or
  partial `{ hours }` updates only that field. Full `{ hours }`
  replacement normalises to 7 rows.
- `DELETE …/{slug}` returns 204. Subsequent `GET /site` no longer
  lists the profile under `hours_profiles`.
- Slug validation: `BISTRO`, `pro shop`, `default` all return 400
  `slug_invalid`. `pro-shop` passes.
- Hour-row validation: `open: "25:00"`, `close: "99:99"`, or
  `open > close` all return 400 `hours_invalid` with the offending
  day in `data`.

---

## 9. Non-goals / punts

- **No chained profile inheritance.** Can't make a "Winter bistro"
  profile that extends "Bistro". If the admin needs seasonal hours
  they create a second profile.
- **No profile-level timezone or holiday overrides.** Single club
  timezone (brief 155 §3) applies to all profiles; holiday overrides
  stay a future brief.
- **No "active between dates" fields on a profile.** Seasonal profiles
  are managed by the admin swapping which profile a block references
  in the editor. Auto-switching would need a backend scheduler we're
  not building here.
- **No drag-drop reorder of profiles** in the CRM — the list stays
  alphabetised by name for the dropdown. Simpler and avoids an
  `order` column.
