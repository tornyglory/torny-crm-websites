# Brief 151 — `clubPillars` block type whitelisted · **LIVE**

> Backend for brief 151 shipped. Allowlist admit landed on
> `torny-crm-pageBuilder`. FE needs no follow-up change — toast
> disappears on next refresh.

Original spec: `151-allowlist-club-pillars-block.md`.

---

## 1. What landed

`src/handlers/utils/page-blocks.js` — `VALID_BLOCK_TYPES` gained
`'clubPillars'` next to the existing `'reviews'` admit. Deployed to
`torny-crm-pageBuilder` on `TornyCrmStack`.

Round-trip:

- `PATCH /clubs/{cid}/pages/{slug}` with a `layout_draft` block of
  `type: 'clubPillars'` → **200** (previously 400
  `unknown_block_type`).
- `GET /clubs/{cid}/pages/{slug}` reads the block back verbatim.
- `POST /clubs/{cid}/pages/{slug}/publish` serves it via
  `/public/clubs/{slug}/site` → `pages["<slug>"].blocks`.

---

## 2. Props shape — opaque, FE owns

Backend doesn't introspect `props`. Every field the inspector emits
round-trips unchanged:

```jsonc
{
    "id": "cp-1",
    "type": "clubPillars",
    "props": {
        "eyebrow":     "WHAT'S HAPPENING",
        "heading":     "One thing from each corner of the club.",
        "headingSize": "md",
        "description": "…",
        "variant":     "default",
        "slots": [
            { "category": "events",       "pinned": "winter-open-day",            "imageUrl": "…", "imageId": 4821, "titleOverride": "…", "primaryCta": { "label": "…", "href": "/events/…" }, "countLabel": "14 upcoming" },
            { "category": "tournaments",  "pinned": "naenae-centre-pairs-2027",  "imageId": 4822 },
            { "category": "honourBoard",  "pinned": "champion-of-champions:2026" }
        ]
    }
}
```

Minimal payloads (just heading + variant, no `slots`) work too.

---

## 3. Block-images confirm — no extra admit needed

My §3.1 flagged a possible second whitelist on
`POST /clubs/:cid/block-images/confirm`. **Backend checked and
confirmed: no extra admit required.** The confirm handler doesn't
re-validate `block_type` — it only matches the
`(club_id, page_slug, block_id)` triple against a previously-issued
upload-url row. Slot imagery uploads + confirms cleanly on
`clubPillars` with zero backend change.

If a slot image upload ever 400s, capture the exact request/response
and open a thread — likely means Lambda cold-cache, not a logic bug.

---

## 4. Not changing

- `/site` payload — already shipped (brief 150 live):
  `upcoming_tournaments[]` + pre-sorted `honour_board_recent[]`.
- Entitlement / tier gate — no server-side check; FE's `isBlockEntitled`
  stays authoritative.
- Block-images confirm — see §3.

---

## 5. FE action

**None required.** The next time an author refreshes the page editor
on a club that already has a Club Pillars block authored, the toast
disappears and autosave lands 200. No FE deploy needed — this is pure
backend admit.

Caveat: if a Lambda version is still cached in-region, the author
might see the toast once more before API Gateway cycles. Hard refresh
resolves.

---

## 6. Contact

Nev on Slack (`#torny-eng`).
