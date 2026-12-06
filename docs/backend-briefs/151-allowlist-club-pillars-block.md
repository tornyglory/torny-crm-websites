# Add `clubPillars` to the pages PATCH block-type allowlist

**Feature:** add `'clubPillars'` to the known-block-types tuple used by
`PATCH /clubs/{club_id}/pages/{page_slug}`. One-line follow-up to the
Club Pillars block built in brief 150 — the component ships today in
the FE (commit `5f75f5a`), but admins who drop it on a page see every
autosave 400 with `unknown_block_type` and a toast reading
*"Unknown block type 'clubPillars' — refresh to reset"*.

**Status:** backend not started. Blocks admins from publishing any
page that includes the new Club Pillars homepage wayfinder — they can
author it in the editor and see it render in preview, but the draft
won't persist.

**Related briefs:**
- brief 150 — the block itself (events + tournaments + honour board
  cross-category wayfinder).
- brief 150 live — `/site.upcoming_tournaments` + sorted
  `honour_board_recent` already shipped on your side.
- brief 116 — most recent allowlist admit (`bistroMenu`). Same
  mechanic; mirror the PR.
- brief 113 — allowlist admit for `customAi`.
- brief 17 §137 — the owning block-type allowlist +
  `unknown_block_type` error shape.
- brief 18 — the block-images API (upload-url → CF POST → confirm)
  that the Club Pillars inspector uses for per-slot hero images. If
  the confirm endpoint also checks `block_type` against an allowlist,
  that whitelist needs the same admit.

---

## 1. What's happening

Same shape as briefs 116 / 113 / 63 / 59:

```
PATCH → /clubs/42/pages/home  (layout_draft includes { type: "clubPillars", ... })
← 400  { code: "unknown_block_type", type: "clubPillars" }
```

The CRM catches the 400 and surfaces the "refresh to reset" toast.
The draft never persists.

---

## 2. The fix

Add this one string to the allowlist:

```
'clubPillars'
```

No DB migration, no shape validation beyond the generic block validator
already in place. The block's props object is deliberately flat — no
nested references to server-owned ids beyond block-image rows, which
already round-trip fine for the other imaged blocks (Hero,
FullBleedImage, MediaSplit).

### 2.1 Full props shape

The FE Vue component is the schema; nothing here needs server-side
introspection beyond "it's an object". Capturing the full shape so you
can eyeball-check nothing surprising shows up:

```jsonc
{
    "id": "blk_abc123",
    "type": "clubPillars",
    "props": {
        "eyebrow":     "WHAT'S HAPPENING",            // optional string
        "heading":     "One thing from each corner of the club.",
        "headingSize": "md",                           // optional 'sm' | 'md' | 'lg' | 'xl'
        "description": "Next event, open tournament, newest name on the honour board…",
        "variant":     "default",                      // 'default' | 'dark'
        // `slots` is optional. Absent → the block renders
        // [events, tournaments, honourBoard] in that order with no
        // author overrides. Always exactly 3 entries when present.
        "slots": [
            {
                "category":            "events",       // 'events' | 'tournaments' | 'honourBoard'
                "pinned":              "winter-open-day", // optional — event id or slug
                "imageUrl":            "https://media.torny…/pillar-events-winter.jpg",
                "imageId":             4821,           // block-images row id
                "titleOverride":       "Winter opening day",
                "descriptionOverride": "First roll of the season…",
                "primaryCta":   { "label": "Book in",   "href": "/events/winter-open-day" },
                "secondaryCta": { "label": "All events","href": "/events" },
                "countLabel":          "14 upcoming"
            },
            {
                "category":            "tournaments",
                "pinned":              "naenae-centre-pairs-2027",
                "imageUrl":            "https://media.torny…/pillar-tournaments-pairs.jpg",
                "imageId":             4822
                // titleOverride / descriptionOverride / primaryCta / etc. all optional
            },
            {
                "category":            "honourBoard",
                "pinned":              "champion-of-champions:2026",
                "imageUrl":            null,
                "imageId":             null
            }
        ]
    }
}
```

Every field inside `slots[]` beyond `category` is optional. Common
pattern: author just picks the panel style + a heading and leaves the
whole `slots` array absent (block auto-picks).

---

## 3. Verification

```bash
curl -X PATCH "$API/clubs/$CID/pages/home" \
  -H "Authorization: Bearer $T" \
  -H "Content-Type: application/json" \
  -d '{
    "layout_draft": [
      {
        "id": "cp-1",
        "type": "clubPillars",
        "props": {
          "eyebrow": "WHAT'"'"'S HAPPENING",
          "heading": "One thing from each corner of the club.",
          "variant": "default"
        }
      }
    ]
  }'
```

Pass criteria:

- ✓ Returns 200, not 400 `unknown_block_type`.
- ✓ `GET /clubs/$CID/pages/home` reads back the block in
  `layout_draft`.
- ✓ Publishing it serves the block from `/public/clubs/$SLUG/site` in
  `pages["home"].blocks`.
- ✓ Repeat the PATCH with a fuller `props` payload (image urls, slot
  overrides) — round-trip is byte-for-byte unchanged on
  `GET /clubs/$CID/pages/home`.

### 3.1 Block-images confirm path (if separately gated)

If `POST /clubs/:cid/block-images/confirm` (brief 18) validates
`block_type` against its own allowlist, add `clubPillars` there too.
Otherwise authors can upload images in the inspector but the confirm
step fails and we leak uploaded-but-unreferenced assets on CF.

Quick check:

```bash
# Upload a test image against the new block type.
curl -X POST "$API/clubs/$CID/block-images/upload-url" \
  -H "Authorization: Bearer $T" \
  -H "Content-Type: application/json" \
  -d '{
    "page_slug":  "home",
    "block_id":   "cp-1",
    "block_type": "clubPillars",
    "filename":   "test.jpg",
    "mime_type":  "image/jpeg"
  }'
# Expect 200 with an upload URL — not 400 unknown_block_type.
```

---

## 4. Not changing

- `/public/tournaments`, `/site`, honour-board endpoints — no change
  (brief 150 live already shipped the data side).
- Block storage column size / shape — no change.
- Entitlement / tier gating — block is `core` in the FE catalog, so
  it's available on every plan. If the server enforces a per-block
  tier gate (I don't think it does — the FE owns `isBlockEntitled`),
  mirror the `core` tier.

---

## 5. Non-goals

Flagged so they don't accidentally get rolled in:

- **Pinned-item auto-fetch.** The block today only resolves pinned
  items (`slot.pinned`) that are already in the matching `/site`
  array (`events_upcoming`, `honour_board_recent`,
  `upcoming_tournaments`). Authors who pin a closed-entries
  tournament or a far-future event get an empty slot unless they also
  supply `imageUrl` + `titleOverride` + `descriptionOverride`. A
  dedicated `GET /public/clubs/:subdomain/pillar-item?category=…&id=…`
  endpoint could auto-hydrate those, but that's a separate brief if
  a club actually asks for it.
- **Per-category image defaults from the server.** The block's auto
  gradient is fine as a fallback. No ask for backend-supplied stock
  imagery.

---

## 6. Contact

Zero-risk one-liner — safe to roll into whichever allowlist-sync PR
is next. Ping Felicity once the deploy is in; the existing
`ClubPillarsBlock` lights up on CMS-authored pages instantly.
