# Brief 150 — Club Pillars block (one-per-category homepage wayfinder)

A new homepage block that previews **one** featured item from each of
Events, Tournaments, and Honour Board in a single 3-column strip. FE
component shipped (`packages/content-blocks/src/blocks/ClubPillarsBlock.vue`).
This brief is the delta for the data shape — everything the block
needs is already live **except** two small additions, both optional
quality-of-life improvements.

---

## 1. Why

The three per-category blocks (`EventListBlock`,
`UpcomingTournamentsListBlock`, `HonourBoardBlock`) each already have
a home-page use case. Club Pillars is the "pick a thread, we'll meet
you there" block — a visitor landing on the homepage sees what's
happening across every corner of the club at a glance without
scrolling through three sections.

---

## 2. Data sources (today — no backend changes required to ship)

The FE block reads from three existing sources:

| Slot | Source | Field | Notes |
|---|---|---|---|
| Events | `GET /public/clubs/:subdomain/site` | `events_upcoming[]` → `BlockContext.events` | Already populated. Block picks the earliest upcoming (or `pinned.id` if set). |
| Tournaments | `GET /public/tournaments?open_only=1&sort=entries_close_asc&limit=20` | `tournaments[]` filtered to `club.slug === BlockContext.clubSubdomain` | Block fetches on mount (matches `UpcomingTournamentsListBlock`). Picks the first row. |
| Honour board | `GET /public/clubs/:subdomain/site` | `honour_entries[]` → `BlockContext.honourEntries` | Already populated. Block picks the most recent year, ties broken by `awarded_at DESC`. |

**v1 ships with the above — no backend work needed.** Sections 3–5
are optional improvements worth considering for v1.1.

---

## 3. Optional · Add `upcoming_tournaments` to `/site`

### 3.1 Why

Today Club Pillars kicks off a second HTTP request on mount
(`GET /public/tournaments`) because `/site` doesn't carry tournament
data. The homepage already fetches `/site` for events + honour board.
Adding tournaments to the same payload would:

- Save one network round-trip on the primary landing page.
- Let the block render SSR-correct on first paint (no empty-state
  flash).
- Match the pattern already in place for `events_upcoming` +
  `honour_entries` — one page-load, one request, three sources.

### 3.2 Proposed shape

Add to the `/public/clubs/:subdomain/site` response:

```jsonc
{
    "club": { … },
    "events_upcoming": [ … ],      // already shipping
    "honour_entries": [ … ],        // already shipping
    "upcoming_tournaments": [       // ← new
        {
            "id": 42,
            "slug": "naenae-centre-pairs-2027",
            "title": "Naenae Centre Pairs 2027",
            "subtitle": "64-team draw · 3 games per day",
            "format": "pairs",
            "category": "championship",
            "status": "published",
            "entries_open_at":  "2026-11-01T00:00:00Z",
            "entries_close_at": "2027-01-10T23:59:59Z",
            "entry_cap":        64,
            "entry_fee_cents":  8000,
            "currency":         "NZD",
            "prize_pool_cents": 120000,
            "cover_image_url":  null,
            "sanctioned_by":    "Hutt Centre"
        },
        …
    ]
}
```

Shape mirrors `PublicTournamentCard` — same TS type in the api-client,
no FE-side translation layer required. Scope: entries-open tournaments
on this club, sorted by `entries_close_asc`, limit 5.

### 3.3 FE migration

```ts
// Before (current): block fetches
const res = await tournaments.publicList({ open_only: true, sort: 'entries_close_asc', limit: 20 })
rows.value = res.tournaments.filter((t) => t.club.slug === clubSlug.value)

// After: read from context, skip the fetch when present
const rows = computed(() => ctx.value?.upcomingTournaments ?? [])
if (rows.value.length === 0 && !ctx.value?.upcomingTournaments) {
  // Back-compat fallback — pre-migration hosts still fetch
  void loadTournaments()
}
```

Zero consumer changes. The block feature-detects the new context
field and falls back to the fetch when it's absent.

### 3.4 Non-goals

- `TournamentStats` block (confirmed_count / pending_count /
  waitlist_count / spots_remaining) — the block doesn't display these
  so leave them off the `/site` payload to keep it lean. If a future
  block needs them we can add them in a separate brief.
- Full tournament detail (description, prize_notes, waitlist_cap) —
  the Club Pillars card renders title/subtitle/prize/entry_fee only.

---

## 4. Optional · Honour entries sort hint

### 4.1 Why

The FE picks the most recent honour entry today by sorting
`honour_entries[]` by `year DESC`, then `awarded_at DESC`. That works,
but if `/site` sends the list pre-sorted the FE can trust `[0]`
without re-sorting a potentially-large array.

### 4.2 Ask

Sort `honour_entries[]` on the server by:

```
ORDER BY year DESC, awarded_at DESC NULLS LAST
```

No FE change required — we'll still sort defensively for a release so
pre-migration hosts stay correct. Just means the `[0]` row is the
most-recent entry without client-side work.

---

## 5. Not needed · Tournament `entry_cap` + `confirmed_count`

The Paper design hinted at a "7 spots left" overlay on the tournament
card. The FE build **dropped that feature** to keep the card density
even across all three categories (events + honour don't have an
equivalent). So:

- `TournamentStats.confirmed_count` **is not required** on the
  `/site` payload if §3 ships.
- The field stays on the `/public/tournaments` list response for
  consumers that do want it (e.g. the existing
  `UpcomingTournamentsListBlock` progress bar).

---

## 6. Pass criteria (for §3, if shipped)

- [ ] `/public/clubs/:subdomain/site` returns `upcoming_tournaments[]`
      with the shape in §3.2.
- [ ] Rows sorted by `entries_close_asc`.
- [ ] Only tournaments with `status IN ('published')` AND
      `entries_open_at <= NOW() <= entries_close_at`.
- [ ] Limit 5. Smaller clubs with fewer open tournaments return a
      shorter list — never pad with noise.
- [ ] Response size delta for a representative club (Naenae today
      has 3 open tournaments): +~2 KB JSON. Acceptable.
- [ ] `/public/tournaments` list endpoint unchanged — this is purely
      additive on `/site`.

---

## 7. QA checklist (for the FE, no backend needed)

- [ ] Block renders on a club with ≥1 upcoming event, ≥1 open
      tournament, and ≥1 honour entry. All three cards populate.
- [ ] Block renders on a club with zero open tournaments — the
      tournament slot shows the "Nothing on right now" placeholder
      with the "Tournament calendar" link intact.
- [ ] Block renders on a club with zero honour entries (new clubs) —
      honour slot shows the "Awaiting entries" placeholder.
- [ ] `variant: 'dark'` renders the ink panel with light-on-dark card
      chrome.
- [ ] CRM editor's block palette lists "Club pillars" under Layout.
- [ ] Pro gating works: Starter-plan preview shows the "Upgrade to
      Pro" overlay.

---

## 8. Open questions

- **Count label defaults.** FE derives "14 upcoming", "6 open now",
  "Since 1962" from the context data. The author can override via
  `countLabel` on each `PillarSlot`. If you'd prefer a server-sent
  default per category (e.g. precomputed "Since <min_year>" so the
  FE doesn't min() over the honour list), flag it and we'll switch.
- **Pinning by stable id.** Event pin uses the event id, tournament
  pin uses the slug, honour pin uses `"<category_slug>:<year>"`. If
  honour entries get a canonical row id in the future, swap the pin
  to that. Non-blocking.

---

## 9. Contact

Nev on Slack (`#torny-eng`). FE block is already live — this brief
is purely the optional §3 payload addition. Ship it if it fits the
roadmap; otherwise the block works as-is on the second fetch.
