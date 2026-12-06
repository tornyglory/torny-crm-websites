# Brief 151 — Allowlist the `clubPillars` block type

**One-line ask.** Add `clubPillars` to the website-editor save
endpoint's block-type whitelist.

---

## 1. Why

The Club Pillars block (brief 150) is live in `@torny/content-blocks`,
registered in the CRM editor's palette + inspector, and renders fine
in preview. But every save to
`PATCH /clubs/:cid/pages/:slug` currently returns:

```json
{ "status": "error", "code": "unknown_block_type", "body": { "type": "clubPillars" } }
```

The FE surfaces this as the red banner "Unknown block type
'clubPillars' — refresh to reset." Authors can't publish any page that
includes the block until the server-side whitelist knows about it.

---

## 2. Ask

Add `clubPillars` to the accepted `block.type` list on:

- `PATCH /clubs/:cid/pages/:slug` (page body save)
- Any other endpoint that validates block types (publish, draft
  autosave, template import — we don't have a canonical list, so
  wherever the whitelist lives).

Shape passed by the FE (for reference — don't gate on individual
keys, same policy as the other blocks):

```jsonc
{
    "id": "blk_abc123",
    "type": "clubPillars",
    "props": {
        "eyebrow":     "WHAT'S HAPPENING",
        "heading":     "One thing from each corner of the club.",
        "description": "Next event, open tournament, newest name on the honour board…",
        "variant":     "default",      // 'default' | 'dark'
        "headingSize": "md",            // optional 'sm' | 'md' | 'lg' | 'xl'
        "slots": [                      // optional override; absent = auto-pick order
            { "category": "events",       "pinned": "winter-open-day" },
            { "category": "tournaments",  "pinned": "naenae-centre-pairs-2027" },
            { "category": "honourBoard",  "pinned": "champion-of-champions:2026" }
        ]
    }
}
```

`props` is free-form JSON — the FE Vue component is the schema. The
only server-side check needed is the type string.

---

## 3. Pass criteria

- [ ] `PATCH /clubs/:cid/pages/:slug` with a `clubPillars` block
      returns 200 and persists it.
- [ ] `GET /clubs/:cid/pages/:slug` round-trips the block unchanged.
- [ ] `GET /public/clubs/:subdomain/site` returns the block in the
      page's `blocks[]` array when the page is published.

---

## 4. Not changing

- `/public/tournaments`, `/site`, honour-board endpoints — no change.
- Block storage column size / shape — no change.
- Entitlement / tier gating — block is `core` in the FE catalog;
  server-side gating (if any exists per block type) should match.

---

## 5. Contact

Nev on Slack (`#torny-eng`). Tiny change — should be a one-line
whitelist edit.
