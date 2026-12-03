# Brief 139 — Tournament entry gating (frontend contract)

> **Status:** proposed. Small FE-only brief — no backend change. Fixes a stuck "TAKING ENTRIES" chip + broken `/enter` route across the public-sites tournaments pages.

**Prereq:** none. All tournament fields referenced below have been on the `tournaments` table since brief 47 (migration 113) + brief 138's VenueStack deploy on 2026-12-03.

**Related briefs:**
- Brief 47 — tournaments backend (list, detail, lifecycle endpoints). This brief gates the UI off the shape it ships.
- Brief 138 — club reviews. Same "FE must gate the UI off the backend's state" pattern.

---

## 1. The gap

Confirmed live on `localhost:3001/tournaments/naenae-club-champ-singles-2026/enter` (2026-12-03). API is returning:

```jsonc
{
    "status":            "entries_closed",
    "entries_open_at":   null,
    "entries_close_at":  null,
    "sanctioned_by":     "Naenae Bowling Club",
    ...
}
```

The FE renders:
- **"TAKING ENTRIES"** chip on the tournament detail page.
- **"Enter a team"** link visible — navigable to `/enter`.
- The `/enter` page itself shows `"ENTRIES CLOSE IN TBC · TBC - TBC"` and a "Members only" placeholder.

The FE is **not reading `status` or the entry-window timestamps at all** — it's hardcoding the chip + CTA for every visible tournament. The backend has nothing left to toggle; only the FE can fix this.

---

## 2. The fix in one expression

```ts
export function entriesOpen(t: Tournament, now = Date.now()): boolean {
    if (t.status !== 'published') return false;
    if (t.entries_open_at == null)  return false;
    if (t.entries_close_at == null) return false;
    const open  = new Date(t.entries_open_at).getTime();
    const close = new Date(t.entries_close_at).getTime();
    return now >= open && now <= close;
}
```

**This is the one source of truth.** Every "can the user enter?" decision across the FE — chip label, CTA visibility, `/enter` route gate, card badge — must call this (or derive from `entryStatus()` below). No shortcuts, no component-local bool.

---

## 3. The chip label map

Chip copy flows from `status` + entry-window combos. Compute once per tournament, reuse everywhere:

```ts
export type EntryStatus =
    | 'draft'              // admin-only, should never reach public UI
    | 'coming_soon'        // status=published, entries not yet set or still in the future
    | 'taking_entries'     // the only state where Enter CTA is live
    | 'entries_closed'     // explicit backend status OR window has elapsed
    | 'in_progress'
    | 'complete'
    | 'cancelled';

export function entryStatus(t: Tournament, now = Date.now()): EntryStatus {
    switch (t.status) {
        case 'draft':           return 'draft';
        case 'in_progress':     return 'in_progress';
        case 'complete':        return 'complete';
        case 'cancelled':       return 'cancelled';
        case 'entries_closed':  return 'entries_closed';
        case 'published':
            if (t.entries_open_at == null || t.entries_close_at == null) {
                return 'coming_soon';
            }
            const open  = new Date(t.entries_open_at).getTime();
            const close = new Date(t.entries_close_at).getTime();
            if (now < open)  return 'coming_soon';
            if (now > close) return 'entries_closed';
            return 'taking_entries';
    }
}

export const ENTRY_STATUS_COPY: Record<EntryStatus, { label: string; tone: 'info'|'success'|'warning'|'muted'|'danger' }> = {
    draft:          { label: 'Draft',             tone: 'muted'   },    // guard rail only
    coming_soon:    { label: 'Coming soon',       tone: 'info'    },
    taking_entries: { label: 'Taking entries',    tone: 'success' },
    entries_closed: { label: 'Entries closed',    tone: 'muted'   },
    in_progress:    { label: 'In progress',       tone: 'info'    },
    complete:       { label: 'Complete',          tone: 'muted'   },
    cancelled:      { label: 'Cancelled',         tone: 'danger'  },
};
```

**On the detail / list chip:** render `ENTRY_STATUS_COPY[entryStatus(t)].label` + the tone class. The current hardcoded `TAKING ENTRIES` string needs to come out — grep the content-blocks package for the literal and replace every call site.

---

## 4. The three surfaces that need this gate

### 4.1 Tournament list card (`TournamentsBlock.vue` / public tournaments listing)

- **Chip:** `ENTRY_STATUS_COPY[entryStatus(t)].label`
- **"Enter" CTA on the card:** render **only** when `entryStatus(t) === 'taking_entries'`.
- **`draft` tournaments:** if the backend ever returns one on a public endpoint (shouldn't happen — `/public/tournaments` filters `is_public = 1`), still hide it at the FE as defence-in-depth.

### 4.2 Tournament detail page (`/tournaments/{slug}`)

- **Chip under the title:** same `entryStatus(t)` lookup.
- **"Enter a team" CTA button:** render only when `entriesOpen(t)` is true. Otherwise render:
  - `coming_soon` → a disabled button labelled *"Entries open soon"* (or omit the button entirely).
  - `entries_closed` → omit the button. Replace with the "Entries closed — follow this tournament for the draw" message.
  - `in_progress` → omit.
  - `complete` / `cancelled` → omit.
- **"Entries close in" countdown tile:** today it shows `TBC · TBC - TBC` when the dates are null. Replace with:
  - `coming_soon` + both dates null → *"Date TBC"* single line (not three).
  - `coming_soon` + `entries_open_at` set but future → *"Entries open in X days"* + the formatted open date.
  - `taking_entries` → the current countdown to `entries_close_at`.
  - `entries_closed` → *"Entries closed"*.
- **Date tile on the left** (currently `SUN 6 DEC`) — keep rendering regardless; that's tournament start, not entry window.

### 4.3 `/tournaments/{slug}/enter` route

**This route should not be reachable unless `entriesOpen(t) === true`.** Add a route-level guard in the Nuxt page:

```ts
// pages/tournaments/[slug]/enter.vue
<script setup lang="ts">
const { t } = await useTournament(route.params.slug);
if (!entriesOpen(t.value)) {
    // Redirect back to the detail page — the UI there handles the
    // not-yet-open / closed / in-progress / complete messaging.
    return navigateTo(`/tournaments/${t.value.slug}`, { replace: true });
}
// …existing /enter page markup only renders when entries are open.
</script>
```

Fine to also show a toast on redirect: *"Entries aren't open for this tournament."*

### 4.4 Members-only copy (currently on the `/enter` page)

Decouple this from the entry-open check. The "Members only" variant should fire only when `t.open_to_visitors === false` AND the user is unauthenticated / not a member — never as a fallback for null entry windows. In practice:

- Entries are open + visitor restrictions → show the real entry form with a members-only notice.
- Entries are not open → `/enter` isn't reachable (per §4.3) and the detail page's chip + CTA tell the user why.

---

## 5. Admin path — when to set the entry window

Out of scope for this brief, but context so the FE team can answer admin questions:

- The backend seeds all Naenae 2026-2027 tournaments at `status='entries_closed'` with both entry timestamps NULL (brief 138's reset run, 2026-12-03). That's deliberate: admin can see them on the CRM tournaments list, members can see them on the public site, nobody can enter them yet.
- To open entries on a hosted tournament, admin does **two** things in the CRM tournament editor:
    1. Change `status` from `'entries_closed'` → `'published'`.
    2. Set `entries_open_at` + `entries_close_at`.
- With the gate from §2 in place, both must be set for `taking_entries` to be true. Omitting either falls back to `coming_soon`.

---

## 6. Verification

```bash
# 1. API is returning the expected shape for the live example.
CRM="https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod"
curl -s "$CRM/public/tournaments/naenae-bowling-club/naenae-club-champ-singles-2026" \
  | jq '{status: .data.status, open: .data.entries_open_at, close: .data.entries_close_at}'
# → { "status": "entries_closed", "open": null, "close": null }
```

**FE-side manual test matrix** (fake the `tournament` prop or hit the same route with 7 different shapes):

| Backend shape                                                                           | Expected chip        | Enter CTA? | `/enter` route? |
|-----------------------------------------------------------------------------------------|----------------------|------------|-----------------|
| `status='draft'`                                                                        | Draft (admin only)   | no         | redirect        |
| `status='published'`, `entries_open_at=null`, `entries_close_at=null`                   | Coming soon          | no         | redirect        |
| `status='published'`, `entries_open_at` in the future                                   | Coming soon          | no         | redirect        |
| `status='published'`, `entries_open_at` past, `entries_close_at` future                 | Taking entries       | **YES**    | **render form** |
| `status='published'`, `entries_close_at` in the past                                    | Entries closed       | no         | redirect        |
| `status='entries_closed'`                                                               | Entries closed       | no         | redirect        |
| `status='in_progress'`                                                                  | In progress          | no         | redirect        |
| `status='complete'`                                                                     | Complete             | no         | redirect        |
| `status='cancelled'`                                                                    | Cancelled            | no         | redirect        |

Run the matrix against the Naenae Club Championship Singles page (currently `coming_soon` under this logic — chip should read *"Coming soon"*, CTA absent, `/enter` redirects).

---

## 7. Pass criteria

- ✓ The literal string `"TAKING ENTRIES"` is gone from the content-blocks package except inside the chip label map in §3.
- ✓ The tournament detail page chip reads one of the §3 labels depending on backend state, computed via `entryStatus()`.
- ✓ The "Enter a team" button renders **only** when `entriesOpen(t)` is true.
- ✓ Navigating to `/tournaments/{slug}/enter` on a tournament where `entriesOpen(t)` is false redirects back to the detail page.
- ✓ The "Entries close in TBC · TBC - TBC" placeholder is replaced per §4.2.
- ✓ The "Members only" copy no longer appears as a fallback for null entry windows.
- ✓ All 9 states from the §6 matrix render the right label + CTA + route behaviour.

---

## 8. Non-goals

- Admin-side editor for setting entry windows — that's existing CRM territory (brief 47); this brief only consumes what admin set.
- Notifications ("Entries open next week") — separate email/push brief if we want them.
- "Follow this tournament" button for updates — separate brief.
- Visitor-vs-member gating copy — unchanged in this brief; just decoupled from the entry-window check.
- Cover image / gallery handling on the detail page — untouched.
- Payment flow on `/enter` — unchanged, only reachable when `entriesOpen(t)` is true.

---

## 9. Where the code probably lives

Educated guesses — grep to confirm:

- `packages/content-blocks/src/blocks/TournamentsBlock.vue` — the list card + chip
- `apps/club-sites/pages/tournaments/[slug].vue` — the detail page
- `apps/club-sites/pages/tournaments/[slug]/enter.vue` — the `/enter` route (needs the redirect guard)
- `packages/api-client/src/resources/tournaments.ts` — the `Tournament` type (ensure `status`, `entries_open_at`, `entries_close_at` are on it)
- Somewhere shared (probably `packages/content-blocks/src/utils/` or a new `tournament-status.ts`) — the `entryStatus()` + `entriesOpen()` helpers from §2 and §3

One new file + 3-4 editsites. Small change, high leverage.

---

## 10. Contact

Nev on Slack (`#torny-eng`). Backend is already right — this is a pure UI gate. Should be under an hour of FE work if the `Tournament` type already has `status` + the two entry timestamps.
