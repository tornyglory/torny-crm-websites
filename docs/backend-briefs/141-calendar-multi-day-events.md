# Brief 141 — Calendar rendering for multi-day + ongoing events (frontend contract)

> **Status:** proposed. FE-only brief — no backend change needed. Fixes a visual gap on the `/events` monthly calendar where multi-month tournaments (seasons, championship stages that span Q→PS across months) get dropped from the grid even though the API returns them.

**Prereq:** none. Backend overlap filter landed in commit `78aab02` on `main` (2026-12-04). Verified live in prod against `GET /public/clubs/naenae-bowling-club/events?since=2026-12-01&until=2027-01-01`.

**Related briefs:**
- Brief 139 — tournament entry gating. Sibling "FE should consume the shape the backend ships" cleanup.
- Brief 140 — split external tournaments to calendar-only. Same calendar surface.

---

## 1. The gap

On `localhost:3001/events` (Naenae, December 2026), the calendar grid shows only **3 tournament cards** on the month view and the filter chip reads "Tournament 3":

- Men's Singles Championship (Dec 6 — Dec 13)
- Women's Singles Championship (Dec 6 — Dec 13)
- Gee Shield (Women) — Petone Central (Dec 7)

The backend response for the same month includes **5 tournaments plus 1 external tournament-type event**:

| Item                                       | `starts_at`     | `ends_at`       | Currently placed? |
|--------------------------------------------|-----------------|-----------------|-------------------|
| Competitors Cup 2026-2027                  | **2026-09-05**  | 2027-04-11      | ❌ dropped        |
| Men's Fours Championship                   | **2026-10-02**  | 2026-12-20      | ❌ dropped        |
| Women's Fours Championship                 | **2026-10-02**  | 2026-12-20      | ❌ dropped        |
| Men's Singles Championship                 | 2026-12-05      | 2026-12-13      | ✅                |
| Women's Singles Championship               | 2026-12-05      | 2026-12-13      | ✅                |
| Gee Shield (Women) — Petone Central        | 2026-12-06      | 2026-12-07      | ✅                |

The three dropped rows are **still in the payload** (full `events[]` has `total: 13`), but the renderer skips them because their `starts_at.getMonth()` isn't December.

**Root cause:** the day-cell placement logic is `day === starts_at.date()`. Single-day events were in scope when this was written; multi-day / multi-month wasn't. Now that the backend ships overlap data (brief, link `78aab02`), the FE just needs to use it.

---

## 2. The one-sentence fix

For each day cell in the visible month, include every event where `day` is within `[starts_at, ends_at]` (inclusive) — not only events whose start is on that specific day.

```ts
function eventsOnDay(events: CalendarItem[], day: Date): CalendarItem[] {
    const dayStart = startOfDay(day).getTime();
    const dayEnd   = endOfDay(day).getTime();
    return events.filter(e => {
        const start = new Date(e.starts_at).getTime();
        const end   = e.ends_at ? new Date(e.ends_at).getTime() : start;
        // Overlap: event touches the day if its range intersects the cell.
        return start <= dayEnd && end >= dayStart;
    });
}
```

That's the primitive. How to *render* multi-day events is the design call — three variants below. Pick the one that fits the current calendar UI.

---

## 3. Three display variants — pick one

### 3.1 Variant A: span bars across every touched day (classic)

Render each multi-day event as a continuous bar across every cell it touches. Google Calendar / FullCalendar style. Visually richest; usually the cleanest UX.

- First day in the span → full card with title + chip
- Middle days → thin bar continuation (no title) OR hide the title on middle days and show it only at week starts
- Last day in the span → bar with a trailing edge cap

Implementation: group events by stacking row within each day cell; collide-detect so bars stack rather than overlap. More work but canonical.

### 3.2 Variant B: pin ongoing events to day 1 as "In progress" chips (fastest)

For each event where `starts_at < monthStart`, drop it onto day 1 of the visible month with an **In progress** badge. Pretend it starts there for grid purposes. Users immediately see the ongoing tournaments at the top of the month and can click through for full dates.

```ts
const monthStart = startOfMonth(visibleDate);
for (const e of events) {
    const start = new Date(e.starts_at);
    if (start < monthStart) {
        e.renderStart = monthStart;   // local override — don't mutate the API payload
        e.ongoing     = true;
    } else {
        e.renderStart = start;
        e.ongoing     = false;
    }
}
```

Then existing day-cell placement works as-is. One `.ongoing` modifier on the chip tells the user it's a continuation.

**This is the cheapest fix.** Three lines. Zero design change. Recommended if the design doesn't have budget for span bars.

### 3.3 Variant C: separate "Ongoing" strip above the grid

Render a horizontal strip above the month grid labelled *"Ongoing this month"* with the multi-month tournaments as chips. Grid cells render only events that start **within** the visible month.

- Clean separation between "happening on a specific day" vs "running through the month".
- Works well on the mobile stack where span bars get crammed.
- Uses the overlap primitive from §2 to populate the strip:

    ```ts
    const monthStart = startOfMonth(visibleDate);
    const monthEnd   = endOfMonth(visibleDate);
    const ongoing = events.filter(e => {
        const start = new Date(e.starts_at);
        const end   = e.ends_at ? new Date(e.ends_at) : start;
        // "Ongoing" = started before the month AND runs through it.
        return start < monthStart && end >= monthStart;
    });
    ```

---

## 4. Filter-chip counts

The chip bar currently reads `All 18 · Tournament 3 · Pennant 5 · Social 2`. After the fix the tournament filter should count **every tournament touching the month**, not just those placed on day cells.

```ts
const tournamentCount = events.filter(e => e.source === 'tournament').length;
// → 5 for Dec 2026 against the current backend
```

Same adjustment for every category chip + the "All" count. `All` should equal the API's `total` field — currently 13 for Dec 2026.

---

## 5. Highlights sidebar

The right-side "HIGHLIGHTS" column currently shows just the events whose start day is in-month. Decision:

- **Keep as-is** → Highlights shows "starting this month" by design. Cleanest.
- **Also show ongoing** → use the overlap filter and add an "In progress" row-style for multi-month ones.

Either is defensible. Flag to design.

---

## 6. "This month at a glance" counter

The bottom-left tile currently reads *"10 Events, 0 Members going"*. After the fix:

- `Events` → count everything touching the month = **13** (using the API's `total`).
- `Members going` → unchanged.

---

## 7. Where the code probably lives

Educated guesses — grep to confirm:

- `apps/club-sites/pages/events/index.vue` (or `[month].vue`) — the calendar grid page
- `packages/content-blocks/src/blocks/EventsCalendarBlock.vue` — if the calendar is a content block
- `packages/content-blocks/src/utils/calendar.ts` — a likely home for `eventsOnDay()` + the span primitives
- `apps/club-sites/composables/useEventsFeed.ts` — likely where the API call lives and where chip counts should update

---

## 8. Verification

```bash
CRM="https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod"
curl -s "$CRM/public/clubs/naenae-bowling-club/events?since=2026-12-01&until=2027-01-01" \
  | jq '{total: .data.total, by_source: [.data.events[] | .source] | group_by(.) | map({(.[0]): length}) | add}'
```

**Expected output:**

```jsonc
{
  "total": 13,
  "by_source": { "event": 8, "tournament": 5 }
}
```

**After the FE fix, the calendar for December 2026 should display:**

- 5 tournament cards (3 ongoing from Sep/Oct + 2 starting in December)
- 8 event cards (pennants, interclub, galas, external centre event)
- Tournament filter chip = 5
- "This month at a glance" = 13 events

---

## 9. Pass criteria

- ✓ The tournament filter chip reads **5** for Dec 2026 (not 3).
- ✓ The "All" filter chip reads 13 (matches `data.total`).
- ✓ "This month at a glance" counter matches `data.total`.
- ✓ Multi-month tournaments (Competitors Cup, both Fours Championships) are visible on the December month view via Variant A/B/C.
- ✓ Clicking an ongoing tournament navigates to its detail page (uses `slug` same as before — no change).
- ✓ Switching to November shows the same ongoing items with the November perspective.
- ✓ Switching to March still shows Competitors Cup (ongoing through April).

---

## 10. Non-goals

- Backend changes — the overlap filter is already live.
- Rebuilding the month navigation / mini-calendar — only the day-cell placement + chip counts need work.
- Introducing a week view — month view is the scope.
- RSVP rendering changes — the existing badge logic stays the same.

---

## 11. Contact

Nev on Slack (`#torny-eng`). Backend shipped `78aab02` on `main`, 2026-12-04 — overlap filter in `public-events-calendar/index.js`. The data is correct and live; this brief is the FE half of the fix.
