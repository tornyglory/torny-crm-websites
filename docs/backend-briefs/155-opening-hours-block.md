# Brief 155 — Opening Hours block data contract

**Feature:** new public-site `OpeningHoursBlock` (block type
`openingHours`) that surfaces the club's weekly trading hours, phone
number, email, and physical address in one editorial two-column
layout. Design: Paper → "Trading Hours + Contact · Desktop" artboard
in the Torny v2 Design file.

**Status:** FE block + CRM inspector shipping in this PR. **No new
endpoints, tables, or payload fields are required** for v1 — the
block reads `/site.contact` + `/site.hours` which have been in the
public-site payload since brief 14. This brief is a *coverage
confirmation* + one optional polish ask for a future round.

**Related briefs:**
- brief 14 / 15 — public `/site` endpoint. Already returns
  `contact { email, phone, address, google_maps_url, latitude,
  longitude }` and `hours [{ day, is_open, open, close }]`.
- brief 137 — map pin lat/lng added to `/site.contact`.

---

## 1. Why

Clubs today expose trading hours inside the `ContactFormBlock`'s
left-rail hours card (brief 41). That works when a club wants a
contact form, but a lot of clubs just want a dedicated "when are we
open and how do I phone?" block at the top of the Visit / Contact
page without the form. The OpeningHoursBlock is that block.

The admin wants to:
- Drop one block onto any page and have it render today's trading
  hours, a live "Open now · closes 10 PM" chip, address, email, and a
  tap-to-call phone pill — no form attached.
- Override copy per-block (eyebrow, heading, description, phone label
  / href) without touching settings.
- Keep the backend-sourced hours as the source of truth so there's
  only one place to edit them (Settings → Contact → Trading hours).

---

## 2. What the FE consumes today (no changes requested)

### 2.1 `/site.contact`

Already shipped. Shape (from `BlockContext.contact` in
`packages/content-blocks/src/types.ts`):

```jsonc
{
  "contact": {
    "email":            "hello@queenstownbowls.nz",
    "phone":            "(03) 442 7196",
    "address":          "14 Ballarat Street\nQueenstown 9300\nAotearoa New Zealand",
    "google_maps_url":  "https://maps.google.com/?q=…",
    "latitude":         -45.0312,
    "longitude":        168.6626
  }
}
```

FE behaviour:
- `phone` renders as a pill-shaped primary CTA. Default label = the
  phone number itself. Default `href` = `tel:${phone.replace(/\s+/g, '')}`.
- `address` is split on `\n` to make a stacked address card. If
  `google_maps_url` is set, the card becomes a "Get directions →"
  link.
- `email` renders as a mailto rail under the address.

### 2.2 `/site.hours`

Already shipped. Shape:

```jsonc
{
  "hours": [
    { "day": "mon", "is_open": true,  "open": "11:00", "close": "22:00" },
    { "day": "tue", "is_open": true,  "open": "11:00", "close": "22:00" },
    { "day": "wed", "is_open": false, "open": null,    "close": null    },
    { "day": "thu", "is_open": true,  "open": "11:00", "close": "23:00" },
    { "day": "fri", "is_open": true,  "open": "11:00", "close": "00:00" },
    { "day": "sat", "is_open": true,  "open": "09:00", "close": "00:00" },
    { "day": "sun", "is_open": true,  "open": "09:00", "close": "21:00" }
  ]
}
```

Accepted `open` / `close` formats:
- `"HH:MM"` (e.g. `"11:00"`)
- `"HH:MM:SS"` (e.g. `"11:00:00"`) — FE trims the seconds.

The 7-day table renders every day the backend emits, in the order
emitted. **Please keep emitting all 7 rows even for closed days**
(with `is_open: false`, `open: null`, `close: null`) — the block
expects a consistent lane structure and hides the hours time cell
when `is_open` is false, substituting the muted "Closed" label.

---

## 3. One optional ask — club timezone for the "Open now" chip

**This is the only new-data ask in this brief, and it's a nice-to-have
— not a blocker for shipping the block.**

### 3.1 Why

The block renders a live status chip: `"Open now · closes 10 PM"`
when inside today's open/close window, `"Closed · opens Thursday 11 AM"`
otherwise. Today the FE computes this in the **viewer's browser
timezone** (same code path as the existing `ContactFormBlock`
`openStatus` computed — see
`packages/content-blocks/src/blocks/ContactFormBlock.vue:82-95`).

That's correct ~95% of the time for NZ clubs viewed by NZ visitors.
It's wrong when:
- A Sydney visitor loads a Christchurch club's page at 9pm Sydney
  time — the chip says "Open now" based on 9pm *Sydney* even though
  the Christchurch clubhouse closed an hour ago.
- A traveller on a plane in UTC loads any NZ club page.

### 3.2 Proposed addition

Add an optional `timezone` field to `/site`:

```jsonc
{
  "timezone": "Pacific/Auckland"    // IANA tz name; null if unset
}
```

Source: `clubs_data.timezone` if the column exists, otherwise a
sensible default (`"Pacific/Auckland"` — the vast majority of our
clubs are NZ-based). When null the FE falls back to the viewer's
local tz exactly as today.

### 3.3 Behaviour

- When `timezone` is present, the FE computes the "open now" state
  using `Intl.DateTimeFormat(…, { timeZone }).format(new Date())`
  so the chip reflects clubhouse wall-clock time.
- When `timezone` is absent / null, behaviour is unchanged (local-tz
  fallback).
- No validation errors on the FE — any string lands fine; if the
  browser rejects the tz name it silently falls back to local tz.

### 3.4 CRM Settings surface (future brief, NOT this one)

A separate FE brief will add a timezone picker in
Settings → Contact. Out of scope here.

---

## 4. Verification checklist

Nothing to verify for v1 since no server changes are requested.
If the §3 timezone field is picked up:

- `GET /site?subdomain=queenstownbowls` returns `timezone` in the
  top-level response object (next to `contact` and `hours`).
- `null` is a valid value (clubs without a tz set yet).
- Accepted values validate against the IANA tz database — unknown
  values return `invalid_timezone` with a 400 (mirrors the pattern
  in brief 85's `invalid_enum_value`).

---

## 5. Non-goals

- **No new tables.** Hours live on `clubs_data` today (per brief 14);
  the block re-uses that column.
- **No per-block hours storage.** The admin's "override this day"
  control on the block writes to the block's `props.hoursOverride`
  JSON array (frontend-only) — not back to `clubs_data`. The block's
  defaults always come from the club's canonical hours.
- **No server-side "open now" computation.** The chip updates every
  minute in the browser; computing server-side would require cache
  busting we don't want to add.
- **No multi-timezone clubs.** One club, one tz. If a club runs two
  venues in different tz's they pick the primary one.
- **No holiday / public-holiday overrides.** Punt until a future
  brief — NZ bowls clubs commonly flip to "closed Mon 4 Nov" on
  public holidays. Can ship as a sibling JSON column later.
