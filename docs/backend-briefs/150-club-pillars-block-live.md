# Brief 150 — Club Pillars block · **LIVE**

> Backend for brief 150 §3 + §4 shipped. This file is the FE delta —
> context-field add + consumer swap.

Original spec: `150-club-pillars-block.md`.

---

## 1. What landed

### `GET /public/clubs/:subdomain/site`

Two additive changes, no breaking renames, no auth change.

#### a) New: `upcoming_tournaments: PublicTournamentCard[]`

Mirrors the `PublicTournamentCard` TS type already in the api-client.
Rows are tournaments currently taking entries on this club, sorted by
`entries_close_at ASC`, limit 5.

```jsonc
{
    "status": "success",
    "data": {
        "club": { … },
        "events_upcoming":      [ … ],
        "honour_board_recent":  [ … ],
        "upcoming_tournaments": [
            {
                "id": 198,
                "slug": "naenae-womens-fours-champ-2026",
                "title": "Women's Fours Championship",
                "subtitle": null,
                "format": "fours",
                "category": "championship",
                "status": "published",
                "entries_open_at":  "2026-12-05T22:44:40.000Z",
                "entries_close_at": "2026-12-12T22:44:40.000Z",
                "entry_cap":        32,
                "entry_fee_cents":  0,
                "currency":         "NZD",
                "prize_pool_cents": null,
                "cover_image_url":  null,
                "sanctioned_by":    "Hutt Centre"
            }
        ]
    }
}
```

Field notes:
- `entry_cap`, `entry_fee_cents`, `prize_pool_cents` are coerced to
  `Number | null` — no MySQL DECIMAL strings leak.
- `subtitle`, `prize_pool_cents`, `cover_image_url`, `sanctioned_by`
  are nullable — the block already handles this.
- `confirmed_count` / spots-remaining are **not** on this payload
  (spec §5) — the block doesn't render the "X spots left" overlay.
- The key is always present; empty-array when there are no open
  tournaments. Never `undefined`.

#### b) `honour_board_recent[]` pre-sort

Server-side `ORDER BY`:
```
year DESC, (awarded_at IS NULL), awarded_at DESC,
category.sort_order, entry_id DESC
```

Nulls sort last within the same year. The block can trust `row[0]`
as the most-recent entry. Keep the defensive client-side sort for a
release as a safety net.

---

## 2. Known deviation · `entries_open_at IS NULL`

Spec §6 said "`entries_open_at <= NOW() <= entries_close_at`". The
shipped filter is:

```sql
status = 'published'
AND (entries_open_at IS NULL OR entries_open_at <= NOW())
AND entries_close_at > NOW()
```

Reason: plenty of prod rows have no `entries_open_at` (admin sets only
the close date). Strict semantics would've hidden them.

FE accepts this — the block doesn't distinguish "entries open" from
"entries soon-to-open" visually, and the `Entries open` badge is
always drawn when the server surfaces the row.

---

## 3. FE change

### 3.1 Add `upcomingTournaments` to `BlockContext`

```ts
export interface BlockContext {
  // …existing fields
  upcomingTournaments?: PublicTournamentCard[]
}
```

Camel-case matches every other BlockContext key — the club-sites host
is responsible for snake-case → camel-case mapping when it hydrates
`/site` into the context provided to blocks.

### 3.2 Swap the ClubPillarsBlock fetch to a feature-detect

```ts
const contextRows = computed<PublicTournamentCard[] | null>(() => {
  const rows = ctx.value?.upcomingTournaments
  return Array.isArray(rows) ? rows : null
})

const rows = computed<PublicTournamentCard[]>(
  () => contextRows.value ?? legacyFetchedRows.value,
)

onMounted(() => {
  // Only fetch when the host hasn't been migrated yet. On migrated
  // hosts the context key is always present (empty array when empty).
  if (contextRows.value === null) void loadTournaments()
})
```

Benefits:
- One less homepage HTTP request on migrated hosts.
- SSR-correct first paint (no tournament card flash-in).
- Behaves identically on pre-migration hosts.

### 3.3 Honour sort

Keep the client-side `year DESC → awarded_at DESC` sort for a release
as a safety net. The function is cheap and guards old hosts.

---

## 4. QA notes

- **Naenae** returns `upcoming_tournaments: []` today (every
  tournament is `entries_closed`). Block renders the "Nothing on
  right now" placeholder — expected.
- To smoke-test a populated case, flip a staging tournament to
  `status = 'published'` with `entries_close_at = NOW() + 7 days` and
  reload the home page.
- `honour_board_recent[0]` should be the most-recent entry even for
  clubs where some entries have `awarded_at = NULL`. Previously those
  could sort anywhere within the same year.

---

## 5. Not changed

- `/public/tournaments` list endpoint — untouched.
  `UpcomingTournamentsListBlock` keeps its fetch.
- Count labels (`"14 upcoming"`, `"6 open now"`, `"Since 1962"`)
  derive from the context FE-side. If a server-sent default
  (`honour_board_counts.earliest_year`) would be useful later, flag
  it then.

---

## 6. Open

Nothing blocking. If backend wants to tighten §2 to strict `<=` later,
FE needs no change.

---

## 7. Contact

Nev on Slack (`#torny-eng`).
