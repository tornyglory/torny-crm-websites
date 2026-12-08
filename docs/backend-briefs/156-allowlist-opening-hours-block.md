# Add `openingHours` to the pages PATCH block-type allowlist

**Feature:** add `'openingHours'` to the known-block-types tuple used
by `PATCH /clubs/{club_id}/pages/{page_slug}`. One-line follow-up to
the Opening hours + contact block built in brief 155 — the component
ships today on the FE, but admins who drop it on a page see every
autosave 400 with `unknown_block_type`.

**Status:** backend not started. Blocks admins from publishing any
page that includes the new Opening hours + contact block — they can
author it in the editor and see it render in the preview iframe
(verified live against Naenae BC data — phone + hours + "Open now"
chip all wired), but the draft won't persist.

**Related briefs:**
- brief 155 — the block itself (trading hours table, live status
  chip, phone CTA, address / email rail). Reads existing
  `/site.contact` + `/site.hours` + the `/site.timezone` field that
  landed alongside the companion FE brief.
- brief 151 — most recent allowlist admit (`clubPillars`). Same
  mechanic; mirror the PR.
- brief 116 — allowlist admit for `bistroMenu`.
- brief 113 — allowlist admit for `customAi`.
- brief 17 §137 — the owning block-type allowlist +
  `unknown_block_type` error shape.

---

## 1. What's happening

Reproduced today against the live API (Dec 8 2026). Minimal POC
payload:

```
PATCH /clubs/5/pages/home
{
    "layout_draft": {
        "blocks": [{
            "id":   "test-oh-1",
            "type": "openingHours",
            "props": { "eyebrow": "TEST", "heading": "Test", "hourFormat": "12h" }
        }]
    }
}
← 400 {
    "status":  "error",
    "code":    "unknown_block_type",
    "message": "blocks[0].type \"openingHours\" is not a known block type",
    "type":    "openingHours"
}
```

The CRM autosave fires on every edit; the toast surfaces the "refresh
to reset" message and the draft rolls back. Admin can't ship the block.

---

## 2. The fix

Add this one string to the allowlist:

```
'openingHours'
```

No DB migration, no shape validation beyond the generic block
validator already in place. The props object is flat — no server-owned
ids, no nested resources, no image uploads. (Phone / email / address
are rendered from `/site.contact`, not stored on the block; the only
block-level content is author-supplied strings + a hours-override
array that mirrors the `/site.hours` shape 1:1.)

### 2.1 Full props shape

Capturing the full shape so you can eyeball-check nothing surprising
shows up. FE source of truth lives in
`packages/content-blocks/src/types.ts` (`OpeningHoursProps` +
`OpeningHoursOverrideRow`).

```jsonc
{
    "id":   "blk_xyz789",
    "type": "openingHours",
    "props": {
        // Standard theme contract (brief 154).
        "tone":        "light",                      // optional 'light' | 'dark'
        "background":  "ground",                     // optional 'ground' | 'surface'
        "headingSize": "md",                         // optional 'sm' | 'md' | 'lg' | 'xl'

        // Editorial copy — all optional, each has a sensible FE default.
        "eyebrow":     "VISIT THE CLUB",
        "heading":     "We're open — come on down.",
        "description": "Trading hours below, address next door, and a phone that a human actually answers.",

        // Display toggles.
        "hourFormat":  "12h",                        // '12h' | '24h'
        "hideStatus":  false,                        // hide the "Open now" chip
        "hideEmail":   false,                        // hide the email contact card
        "hideAddress": false,                        // hide the find-us card

        // Phone CTA overrides (fall back to /site.contact).
        "phoneLabel":  "Call the pro shop",          // optional string
        "phoneHref":   "tel:+6445551234",            // optional string

        // Email card overrides (fall back to /site.contact).
        "emailLabel":   "hello@club.nz",             // optional string
        "emailHref":    "mailto:hello@club.nz",      // optional string
        "emailFootnote": "Replies within one business day.",

        // Find-us override — plain-string array. Omit to fall back to
        // /site.contact.address (split on \n).
        "addressLines": [
            "14 Ballarat Street",
            "Queenstown 9300",
            "Aotearoa New Zealand"
        ],

        // Per-block hours override — shape mirrors /site.hours row-for-row.
        // Non-null rows win over /site.hours day-by-day. Omit the array
        // or leave it empty = always fall back to /site.hours. FE-only
        // feature — NOT written back to clubs_data (brief 155 §5
        // non-goal).
        "hoursOverride": [
            { "day": "mon", "is_open": false, "open": null,    "close": null    },
            { "day": "fri", "is_open": true,  "open": "11:00", "close": "late"  }
        ]
    }
}
```

### 2.2 Validation notes

The existing generic block validator (the one that catches unknown
block types) is sufficient. No per-block schema validation is
requested — the FE already types every prop and the backend's
pass-through-blob approach for other blocks has held up fine. If your
generic validator does a shallow enum check for enum-typed fields
(e.g. the `tone` / `background` allowlists), these are the valid
values:

| Field | Valid values |
|---|---|
| `tone` | `"light"`, `"dark"`, null |
| `background` | `"ground"`, `"surface"`, null |
| `headingSize` | `"sm"`, `"md"`, `"lg"`, `"xl"`, null |
| `hourFormat` | `"12h"`, `"24h"`, null |
| `hoursOverride[].day` | `"mon"`, `"tue"`, `"wed"`, `"thu"`, `"fri"`, `"sat"`, `"sun"` |

Unknown values should pass through silently rather than reject —
forward compat for future `hourFormat` / `tone` additions.

---

## 3. Verification

- `PATCH /clubs/{id}/pages/{slug}` with a layout_draft containing a
  block of `type: "openingHours"` returns 200 and the block round-
  trips on the next GET.
- `POST /clubs/{id}/pages/{slug}/publish` succeeds (no secondary
  validator rejects it).
- Existing blocks (hero, mediaSplit, bistroMenu, clubPillars, …) still
  pass — this is additive.

---

## 4. Non-goals

- **No shape validation beyond the existing generic validator.** The
  FE owns the prop shape; the server treats `props` as a pass-through
  JSON blob.
- **No images on this block.** No block-images allowlist touch needed
  (unlike brief 151's clubPillars which uses per-slot hero images).
- **No `/site` response changes.** All the data the block reads
  already ships on `/site.contact` + `/site.hours` + `/site.timezone`.
