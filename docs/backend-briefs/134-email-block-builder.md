# Brief 134 — Block-based email composer

**Status:** proposed. Not yet scoped on the backend roadmap.

**Feature:** Mailchimp-style email composer for `/crm/communications/compose`. Owners build the body from a palette of discrete blocks (text, image, button, columns, hero, divider, spacer) instead of raw HTML / prose. A library of predefined email **templates** (newsletter, event announcement, welcome, simple update, blank) is the starting point — pick one, replace the placeholder content, send. Tokens (`{{recipient_first_name}}`, `{{club_name}}` etc.) still substitute per recipient at send time; the saved club header + footer still wrap every message.

**Why now:** the current composer is a plain `<textarea>` emitting raw HTML as `body_html`. That's fine for a quick "see you Saturday" but it's where every club asks the same two questions: _"how do I add an image?"_ and _"can I just pick a template?"_. Dropping a block palette + a predefined template catalogue closes both gaps without owners learning HTML.

**Prereq:**
- Brief 45 — email templates (the club's saved header/footer chrome). This brief does NOT replace it; block bodies still wrap in that chrome.
- Brief 131 — `template_mode: "branded" | "plain"`. Block builder is only a "branded" concept; plain-mode replies stay body_html-only.
- Brief 132 — club image library. Image blocks pick from the library endpoint (`GET /clubs/:id/library/images`) rather than uploading new assets every time.

**Related briefs:**
- Brief 16–19 — website page builder blocks (`page_blocks` table + block schemas). The email builder reuses the design-vocab (`type`, `props`, `id`) deliberately so FE components can share base editor chrome. Underlying tables are separate; email blocks aren't page blocks.
- Brief 133 — club video library. Email blocks **do not** embed video (email clients don't render it); a "video thumbnail" block links out instead (§4.7).

---

## 1. Scope boundary

**In scope.**
- A new JSON body shape (`body_blocks: Block[]`) accepted alongside the existing `body_html` on the bulk-email POST.
- Server-side renderer that walks `body_blocks` → inline-styled HTML → substitutes per-recipient tokens → sends.
- A read-only catalogue endpoint of predefined **block templates** (starter layouts) and the list of allowed block types with their prop schemas.
- Draft save on the in-flight compose (so a committee member can start a newsletter on Monday and finish Wednesday).

**Out of scope.**
- Owner-authored custom templates stored on the backend — §13 open question. For MVP, the catalogue is server-managed.
- Visual drag-and-drop on the backend: the FE arranges blocks; backend accepts the ordered array.
- A/B testing / split sends — different brief.
- Schedule-send — different brief.
- Rich WYSIWYG features beyond bold / italic / link / bullet / heading. No colour palettes, no font pickers inside blocks (the saved template's accent colour + font are the brand).
- Any renderer-level responsiveness beyond what inline-styled tables buy us (email's lowest common denominator stays the target).

---

## 2. Base URL + auth

Same stack as the existing bulk-email POST — `BULK_EMAIL_BASE`. Bearer JWT.

Existing auth gate holds: `owner` / `admin` on the target club. Role `member` can read the template catalogue for draft prep but can't POST sends (unchanged).

---

## 3. Data model

### 3.1 New table — `email_drafts`

```sql
CREATE TABLE email_drafts (
    id                  INT AUTO_INCREMENT PRIMARY KEY,
    club_id             INT NOT NULL,
    created_by_user_id  INT NOT NULL,
    subject             VARCHAR(255) NULL,
    body_blocks         JSON NOT NULL,           -- Block[] per §4
    recipients          JSON NULL,               -- optional saved audience
    template_key        VARCHAR(64) NULL,        -- which starter template seeded this (§5)
    status              ENUM('draft','sent','discarded') NOT NULL DEFAULT 'draft',
    created_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    sent_at             TIMESTAMP NULL,
    KEY idx_ed_club_status (club_id, status, updated_at),
    CONSTRAINT fk_ed_club FOREIGN KEY (club_id) REFERENCES clubs_data(club_id) ON DELETE CASCADE,
    CONSTRAINT fk_ed_user FOREIGN KEY (created_by_user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
```

Drafts are purposefully tied to a user — two committee members co-editing the same draft is a different feature (§13).

### 3.2 New table — `email_block_templates`

```sql
CREATE TABLE email_block_templates (
    id                 INT AUTO_INCREMENT PRIMARY KEY,
    template_key       VARCHAR(64) NOT NULL UNIQUE,  -- 'newsletter', 'event-announcement', ...
    label              VARCHAR(80) NOT NULL,
    description        VARCHAR(255) NULL,
    thumbnail_url      VARCHAR(255) NULL,
    sort_order         INT NOT NULL DEFAULT 0,
    is_active          BOOLEAN NOT NULL DEFAULT TRUE,
    blocks             JSON NOT NULL,                -- Block[] seed layout
    created_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at         TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
```

Seeded by migration with the §5 catalogue. Admin-editable in a future admin surface (§13); FE treats the list as read-only.

### 3.3 No schema change to the existing bulk-email path

The bulk-email POST stays backwards-compatible — `body_html` keeps working for legacy callers (member-detail quick reply, inbox replies, any integration we don't know about). `body_blocks` is a new optional field; when present, the server renders it and ignores `body_html`. Exactly one of the two is required per request.

---

## 4. Block schema

Every block is `{ id: string, type: string, props: object }`.

- `id` — client-generated UUID v4. Stable across edits (FE keys on it); backend round-trips it in validation errors but never joins / indexes on it.
- `type` — one of the nine strings enumerated in §4.10.
- `props` — object whose shape depends on `type`; validated per §4 (and re-sanitised per §8.2 for anything that carries HTML).

Unknown `type` → `400 unknown_block_type` with `{ id, type }`. Missing required prop or value out of range → `400 bad_block_props` with `{ id, field, reason }`.

### 4.0 Shared validation primitives

Called out once so each block below stays terse:

- **`url`** — string, 1..2048 chars, must match `^https?://` after trim. Scheme-less or `javascript:` / `data:` / `vbscript:` / `file:` → rejected. `mailto:` accepted if §12.5 lands as "allow"; rejected otherwise (MVP: reject).
- **`uuid`** — RFC 4122 v4 string.
- **`cloudflare_image_id`** — string, 1..64 chars, matches `^[a-f0-9-]+$`. Server additionally checks the id resolves to an `images` or `page_block_images` row under the caller's club (same gate as library delete).
- **`align`** — enum: `"left" | "center" | "right"` (default `"left"` per block unless noted).
- **`tone`** — enum: `"accent" | "ink"`. `accent` = saved template's `accent_colour` (brief 45); `ink` = `#111`. No per-block colour pickers.

### 4.1 `text`

Rich text — the workhorse. Writer's intent in; sanitised + inline-styled HTML out.

```jsonc
{
  "id": "blk-abc",
  "type": "text",
  "props": {
    "html": "<p>Hi {{recipient_first_name}}, …</p>",
    "align": "left"
  }
}
```

**Props.**

| field | type | required | default | notes |
|---|---|---|---|---|
| `html` | string | yes | — | ≤ 20,000 chars post-sanitise; `""` after sanitise → `400 bad_block_props` reason `empty_html` |
| `align` | `align` | no | `"left"` | `"right"` renders but is ugly in Outlook; allow anyway |

**Allowlist (identical in §8.2).** Tags: `p`, `br`, `strong`, `em`, `a`, `ul`, `ol`, `li`, `h2`, `h3`, `blockquote`. Attributes: `href` on `a` only. Anything else → stripped (contents preserved).

**Rendered HTML sketch.**

```html
<tr><td align="left" style="font:14px/1.6 {{brand.font}};color:#111;padding:8px 24px;">
  {{SANITISED_HTML}}
</td></tr>
```

### 4.2 `image`

**Library-only source.** Picks from brief 132's library via the shared `ImagePicker` modal. Fresh uploads land in the library (same `media.*` confirm flow used everywhere else in the CRM) so every image is a first-class library row before it gets referenced here. No external URLs — see §12.8.

Email clients don't honour `<picture>` or modern formats consistently; the renderer emits a plain `<img src>` pointed at the library row's `public_url`.

```jsonc
{
  "id": "blk-def",
  "type": "image",
  "props": {
    "cloudflare_image_id": "abc123…",
    "alt": "Clubhouse at dusk",
    "href": null,
    "align": "center",
    "width_pct": 100
  }
}
```

**Props.**

| field | type | required | default | notes |
|---|---|---|---|---|
| `cloudflare_image_id` | `cloudflare_image_id` | yes | — | server checks club ownership; missing at send → block skipped + warn (not fail) |
| `alt` | string | yes | — | ≤ 255 chars, `""` allowed (decorative images) but discouraged |
| `href` | `url` \| null | no | `null` | when set, wraps the img in `<a>` |
| `align` | `align` | no | `"center"` | |
| `width_pct` | enum `25 \| 50 \| 75 \| 100` | no | `100` | % of container width (600px); maps to pixel widths at render |

**Rendered HTML sketch.**

```html
<tr><td align="center" style="padding:8px 24px;">
  <a href="{{HREF}}">
    <img src="{{PUBLIC_URL}}" alt="{{ALT}}" width="552"
         style="display:block;max-width:100%;border:0;outline:none;height:auto;">
  </a>
</td></tr>
```

### 4.3 `button`

A table-cell button — the only way Outlook will paint a filled rectangle reliably. Colour comes from the saved template's accent; `tone: "ink"` overrides to near-black for a subtler CTA.

```jsonc
{
  "id": "blk-ghi",
  "type": "button",
  "props": {
    "label": "RSVP for Saturday",
    "href": "https://…",
    "align": "center",
    "tone": "accent"
  }
}
```

**Props.**

| field | type | required | default | notes |
|---|---|---|---|---|
| `label` | string | yes | — | 1..64 chars, tokens substituted |
| `href` | `url` | yes | — | tokens substituted before URL validation |
| `align` | `align` | no | `"center"` | |
| `tone` | `tone` | no | `"accent"` | |

**Rendered HTML sketch** (bulletproof pattern — plain pseudocode, real renderer expands VML too):

```html
<tr><td align="center" style="padding:16px 24px;">
  <table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr><td
    bgcolor="{{BG}}" style="border-radius:999px;">
    <a href="{{HREF}}" style="display:inline-block;padding:12px 24px;
       font:600 14px/1 {{brand.font}};color:#fff;text-decoration:none;">
      {{LABEL}}
    </a>
  </td></tr></table>
</td></tr>
```

### 4.4 `divider`

```jsonc
{ "id": "blk-jkl", "type": "divider", "props": { "thickness": 1 } }
```

**Props.**

| field | type | required | default | notes |
|---|---|---|---|---|
| `thickness` | int | no | `1` | 1..4 px; outside range → `400 bad_block_props` |

**Rendered HTML sketch.**

```html
<tr><td style="padding:16px 24px;">
  <hr style="border:0;border-top:{{PX}}px solid #e5e7eb;margin:0;">
</td></tr>
```

### 4.5 `spacer`

Vertical whitespace. Outlook's `margin-top` handling is unreliable; this is the honest workaround.

```jsonc
{ "id": "blk-mno", "type": "spacer", "props": { "height": 24 } }
```

**Props.**

| field | type | required | default | notes |
|---|---|---|---|---|
| `height` | int | yes | — | 8..96 px; snaps on the FE to 8-step increments; server accepts any int in range |

**Rendered HTML sketch.**

```html
<tr><td style="height:{{H}}px;line-height:{{H}}px;font-size:0;">&nbsp;</td></tr>
```

### 4.6 `heading`

Standalone `<h2>` / `<h3>`. Yes, `text` can hold a heading — but a dedicated block gives the FE a clean editing surface (single-line input, no inline toolbar) and the renderer a predictable rhythm (tight line-height, no margin-collapse surprises).

```jsonc
{
  "id": "blk-xxx",
  "type": "heading",
  "props": {
    "text": "What's on this month",
    "level": 2,
    "align": "left"
  }
}
```

**Props.**

| field | type | required | default | notes |
|---|---|---|---|---|
| `text` | string | yes | — | 1..180 chars, plain text (no HTML), tokens substituted |
| `level` | enum `2 \| 3` | no | `2` | `<h1>` reserved for the subject line's conceptual role |
| `align` | `align` | no | `"left"` | |

**Rendered HTML sketch.**

```html
<tr><td align="left" style="padding:16px 24px 4px;">
  <h2 style="font:700 20px/1.3 {{brand.font}};color:#111;margin:0;">{{TEXT}}</h2>
</td></tr>
```

### 4.7 `columns`

A two-column container. Each column holds an ordered array of blocks. Table-based so Outlook renders side-by-side; FE renderer adds a `max-width` media query so mobile clients stack.

```jsonc
{
  "id": "blk-pqr",
  "type": "columns",
  "props": {
    "ratio": "50-50",
    "gap": 16,
    "columns": [
      { "blocks": [ /* …nested blocks… */ ] },
      { "blocks": [ /* …nested blocks… */ ] }
    ]
  }
}
```

**Props.**

| field | type | required | default | notes |
|---|---|---|---|---|
| `ratio` | enum `"50-50" \| "66-33" \| "33-66"` | no | `"50-50"` | |
| `gap` | int | no | `16` | 0..32 px between columns |
| `columns` | array | yes | — | **length exactly 2**; each entry `{ blocks: Block[] }`, 0..20 nested blocks per column |

**Nesting rule.** A `columns` block's `columns[].blocks[]` MAY NOT contain another `columns`. Server rejects with `400 nested_columns_not_allowed` carrying `{ outer_id, inner_id }`. Any other block type is fine inside a column.

**Rendered HTML sketch.**

```html
<tr><td style="padding:16px 24px;">
  <table role="presentation" width="100%"><tr>
    <td valign="top" width="50%" style="padding-right:8px;">
      {{COL_1_BLOCKS}}
    </td>
    <td valign="top" width="50%" style="padding-left:8px;">
      {{COL_2_BLOCKS}}
    </td>
  </tr></table>
</td></tr>
```

### 4.8 `video_thumbnail`

Email can't embed video. Renders as a poster image with a centred play-button overlay, wrapped in `<a href>` pointing at an external URL (YouTube / Vimeo / a public site page).

```jsonc
{
  "id": "blk-stu",
  "type": "video_thumbnail",
  "props": {
    "thumbnail_cloudflare_image_id": "abc…",
    "href": "https://…",
    "caption": "Watch the finals highlights"
  }
}
```

**Props.**

| field | type | required | default | notes |
|---|---|---|---|---|
| `thumbnail_cloudflare_image_id` | `cloudflare_image_id` \| null | no | `null` | when null, renders a neutral grey rectangle with the play icon |
| `href` | `url` | yes | — | tokens substituted; `youtube.com`, `youtu.be`, `vimeo.com`, or the club's own `clubs_data.custom_domain` / `subdomain` host pre-approved — anything else allowed but flagged in a preview `warnings[]` entry |
| `caption` | string | no | `""` | ≤ 120 chars, plain text under the thumbnail |

**Rendered HTML sketch.**

```html
<tr><td align="center" style="padding:8px 24px;">
  <a href="{{HREF}}" style="display:block;position:relative;">
    <img src="{{PUBLIC_URL}}" alt="{{CAPTION}}" width="552" style="display:block;max-width:100%;">
    <!-- renderer overlays a play triangle via a positioned sub-cell -->
  </a>
  <div style="font:12px/1.4 {{brand.font}};color:#666;padding-top:6px;">{{CAPTION}}</div>
</td></tr>
```

### 4.9 `social_links`

A row of circular icons linking to the club's socials. Values filled from the saved club template's `social` object (brief 45 — see follow-up on FB / IG / X / YouTube / TikTok); omitting a platform = don't render that icon. Users don't edit the URLs here — the block is "which platforms, which order", the destinations live on the club record.

```jsonc
{
  "id": "blk-vwx",
  "type": "social_links",
  "props": {
    "platforms": ["facebook", "instagram", "youtube"],
    "align": "center",
    "tone": "ink"
  }
}
```

**Props.**

| field | type | required | default | notes |
|---|---|---|---|---|
| `platforms` | array of enum | yes | — | 1..6 entries; allowed: `"facebook" \| "instagram" \| "youtube" \| "tiktok" \| "x" \| "linkedin"`; order preserved; duplicates rejected |
| `align` | `align` | no | `"center"` | |
| `tone` | `tone` | no | `"ink"` | `"accent"` recolours the icons |

Icons are PNG assets served from a CDN path the renderer knows about (bake 24×24 variants of each platform's glyph into the renderer's static assets so emails are self-contained — no external icon CDNs).

Platforms whose URL is empty on the club record are **silently skipped** at render. Zero-after-skip rows → whole block skipped + preview warning `social_links_empty` with `{ id }`.

**Rendered HTML sketch.**

```html
<tr><td align="center" style="padding:16px 24px;">
  <a href="{{FB_URL}}"><img src="{{CDN}}/social/fb-24.png" width="24" height="24" alt="Facebook" style="margin:0 6px;border:0;"></a>
  <a href="{{IG_URL}}"><img src="{{CDN}}/social/ig-24.png" width="24" height="24" alt="Instagram" style="margin:0 6px;border:0;"></a>
  …
</td></tr>
```

### 4.10 `tournament`

Feature one of the club's tournaments. The author picks a tournament id; the renderer pulls the live row at send time so the cover image, format, date/time, entry fee, and entries-close deadline reflect reality on the day the email actually goes out — not whatever state they were in when the draft was saved.

```jsonc
{
  "id": "blk-yza",
  "type": "tournament",
  "props": {
    "tournament_id": 42,
    "show_cover": true,
    "cta_label": "Enter tournament"
  }
}
```

**Props.**

| field | type | required | default | notes |
|---|---|---|---|---|
| `tournament_id` | int | yes | — | FK into `tournaments.id`. Server rejects on POST/PATCH if the id doesn't belong to this club (`400 bad_block_props` reason `tournament_not_in_club`). |
| `show_cover` | bool | no | `true` | `false` renders a compact text-only variant (title + meta + CTA) |
| `cta_label` | string | no | `"Enter tournament"` | 1..32 chars, tokens substituted |

**Server-resolved fields (at render, not stored on the block).**

| field | source | notes |
|---|---|---|
| title | `tournaments.title` | |
| subtitle | `tournaments.subtitle` | rendered under title in smaller type when present |
| cover_image_url | `tournaments.cover_image_url` | skipped when `show_cover: false` or cover missing |
| format + category | `tournaments.format` / `category` | rendered as small chips: "Men's Pairs · Singles" style |
| starts_at | `tournaments.starts_at` | formatted to the club's timezone |
| entries_close_at | `tournaments.entries_close_at` | surfaces as "Entries close Fri 12 Dec" |
| entry_fee_cents + currency | `tournaments.entry_fee_cents` / `currency` | `$0` renders as "Free to enter" |
| href | computed | `https://{club.subdomain}.torny.pro/tournaments/{tournament.slug}` or the club's custom domain if set |

**Render-time safety checks.** These fire on `POST /email/preview` and on `POST /bulk-email` (per-recipient, before substitution):

| condition | behaviour |
|---|---|
| tournament row deleted / archived / `status: "cancelled"` | block skipped; preview warning `tournament_unavailable` with `{ id, tournament_id }`; send does NOT fail |
| `status: "draft"` or `is_public: false` | block skipped; preview warning `tournament_not_public` so the owner doesn't send an email about a tournament the members can't see on the public site |
| `entries_close_at < now` | block STILL renders but the renderer swaps the CTA to "View draw →" (if `draw_published_at` is set) or "Entries closed" (disabled-looking button); preview warning `tournament_entries_closed` so the owner can revisit the copy |
| cover image deleted from library | cover skipped; same warning path as §4.2 image deletion |

**Rendered HTML sketch** (`show_cover: true`, entries still open):

```html
<tr><td style="padding:16px 24px;">
  <table role="presentation" width="100%" style="border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;">
    <tr><td><img src="{{COVER_URL}}" alt="{{TITLE}}" width="552" style="display:block;max-width:100%;"></td></tr>
    <tr><td style="padding:16px 20px;">
      <div style="font:600 11px/1 {{brand.font}};color:#666;letter-spacing:0.08em;text-transform:uppercase;">
        {{FORMAT_LABEL}} · {{CATEGORY_LABEL}}
      </div>
      <h3 style="font:700 18px/1.3 {{brand.font}};color:#111;margin:6px 0 4px;">{{TITLE}}</h3>
      <div style="font:14px/1.5 {{brand.font}};color:#444;">
        {{STARTS_AT}} · Entry {{FEE_LABEL}} · Entries close {{CLOSES_AT}}
      </div>
    </td></tr>
    <tr><td style="padding:0 20px 20px;">
      <!-- same bulletproof button as §4.3 -->
      <a href="{{HREF}}" style="…accent…">{{CTA_LABEL}}</a>
    </td></tr>
  </table>
</td></tr>
```

Compact variant (`show_cover: false`) collapses to the middle row + CTA — same card chrome, no image.

**Why this is the right shape for MVP.**

- One `tournament_id` per block; no "list of 3 upcoming tournaments" variant. That's a dynamic-list block, which is §12.3's "dynamic content blocks" space and deliberately deferred.
- No stored copies of tournament fields on the block — a stale draft from two weeks ago sends with today's deadline. Right call for emails about live-state objects.
- CTA URL is computed, not stored. If the club changes its subdomain / custom domain, every past and future email just works.

### 4.11 `event`

Feature one of the club's events — social night, training session, prizegiving dinner, roll-up — from the `club_events` table. Same pattern as the `tournament` block: store the id, render live state so the room / cover / capacity / RSVP info is always current on send day.

Not interchangeable with `tournament` because:
- Different table and lifecycle. Events are "we're doing a thing, come along"; tournaments are a competition record with an entry flow, prize pool, draw, etc.
- RSVP (events) vs entries (tournaments) are different mechanics in different tables (`event_rsvps` vs `tournament_entries`).
- Keeping them split means a future dynamic-list block for "upcoming events" doesn't have to pretend tournaments are the same shape.

```jsonc
{
  "id": "blk-bcd",
  "type": "event",
  "props": {
    "event_id": 318,
    "show_cover": true,
    "cta_label": null
  }
}
```

**Props.**

| field | type | required | default | notes |
|---|---|---|---|---|
| `event_id` | int | yes | — | FK into `club_events.event_id`. Server rejects on POST/PATCH if the id doesn't belong to this club (`400 bad_block_props` reason `event_not_in_club`). |
| `show_cover` | bool | no | `true` | `false` renders a compact text-only variant |
| `cta_label` | string \| null | no | `null` | 1..32 chars, tokens substituted. `null` → renderer picks based on RSVP state: `"RSVP →"` when `rsvp_open=1`, `"See details →"` otherwise. |

**Server-resolved fields (at render, not stored on the block).**

| field | source | notes |
|---|---|---|
| title | `club_events.title` | |
| excerpt | `club_events.excerpt` | rendered under title in body copy |
| cover_image_url | `club_events.cover_image_url` | skipped when `show_cover: false` or null |
| event_type | `club_events.event_type` | rendered as a chip: `"Social"` / `"Training"` / `"Pennant"` / `"Other"`. `tournament` type is excluded — those authors should use the `tournament` block (§4.10) for its richer render. |
| start_datetime / end_datetime | `club_events.start_datetime` / `end_datetime` | formatted to club timezone; `all_day: 1` renders as date-only ("Sat 14 Dec") |
| location | `club_events.location` | one-line, inline with the datetime when present |
| host_name | `club_events.host_name` | rendered as "Hosted by {{host}}" under the meta line when present |
| capacity | `club_events.capacity` + RSVP count | if capacity is set, show "N / M going" badge; if full, badge flips to "Waitlist" |
| href | computed | `https://{club.subdomain}.torny.pro/events/{event.slug}` or the club's custom domain |

**Render-time safety checks.** Same pattern as the `tournament` block — fire on preview + per-recipient on send.

| condition | behaviour |
|---|---|
| event row deleted | block skipped; preview warning `event_unavailable` with `{ id, event_id }`; send does NOT fail |
| `is_published: 0` | block skipped; preview warning `event_not_published` so the owner catches the "promoting a hidden event" mistake |
| `event_type: 'tournament'` | render still works but preview warning `event_is_tournament` nudges the author to the `tournament` block for its richer layout; send does not fail |
| `start_datetime < now` AND `end_datetime < now` (fully past) | block skipped; preview warning `event_past` |
| `start_datetime < now` but still live (multi-day in progress) | renders normally — "Happening now" chip replaces the datetime line |
| `rsvp_open: 0` and `cta_label` was null | CTA label falls back to "See details →"; preview warning `event_rsvp_closed` so the author can reword |
| cover image URL points at a deleted library image | cover skipped; same warning path as §4.2 |

**Rendered HTML sketch** (`show_cover: true`, RSVP open, has capacity):

```html
<tr><td style="padding:16px 24px;">
  <table role="presentation" width="100%" style="border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;">
    <tr><td><img src="{{COVER_URL}}" alt="{{TITLE}}" width="552" style="display:block;max-width:100%;"></td></tr>
    <tr><td style="padding:16px 20px;">
      <div style="font:600 11px/1 {{brand.font}};color:#666;letter-spacing:0.08em;text-transform:uppercase;">
        {{TYPE_LABEL}}
      </div>
      <h3 style="font:700 18px/1.3 {{brand.font}};color:#111;margin:6px 0 4px;">{{TITLE}}</h3>
      <div style="font:14px/1.5 {{brand.font}};color:#444;">
        {{WHEN}}{{#LOCATION}} · {{LOCATION}}{{/LOCATION}}
      </div>
      <div style="font:13px/1.5 {{brand.font}};color:#666;padding-top:2px;">
        {{#HOST}}Hosted by {{HOST}}{{/HOST}}{{#CAPACITY}} · {{GOING}} / {{CAP}} going{{/CAPACITY}}
      </div>
      {{#EXCERPT}}
      <div style="font:14px/1.6 {{brand.font}};color:#333;padding-top:10px;">{{EXCERPT}}</div>
      {{/EXCERPT}}
    </td></tr>
    <tr><td style="padding:0 20px 20px;">
      <a href="{{HREF}}" style="…accent…">{{CTA_LABEL}}</a>
    </td></tr>
  </table>
</td></tr>
```

Compact variant (`show_cover: false`) drops the cover row; the rest stays identical.

**Why one event per block.** Same rationale as `tournament` — a "list of upcoming events" variant belongs in §12.3's dynamic-lists space. A manually-curated newsletter with 3 events wires three `event` blocks in a row (optionally wrapped in a `columns` for a 50-50 two-up).

### 4.12 Block catalogue summary

| `type` | Required props | Nestable in `columns`? | Dynamic (pulls from club state)? |
|---|---|---|---|
| `text` | `html` | yes | no (tokens substituted at send) |
| `image` | `cloudflare_image_id`, `alt` | yes | no (library-resolved at render) |
| `button` | `label`, `href` | yes | no |
| `divider` | — | yes | no |
| `spacer` | `height` | yes | no |
| `heading` | `text` | yes | no |
| `columns` | `ratio`, `columns[]` (len 2) | **NO** | no |
| `video_thumbnail` | `href` | yes | no (poster library-resolved) |
| `social_links` | `platforms[]` (1..6) | yes | yes — URLs from the club record |
| `tournament` | `tournament_id` | yes | yes — full row from `tournaments` at render |
| `event` | `event_id` | yes | yes — full row from `club_events` at render |

Three dynamic blocks in MVP (`social_links`, `tournament`, `event`); the rest are pure functions of their props. Adding a new dynamic block = one follow-up brief per source table (honour-board latest, member highlights, upcoming-events list, etc.) — flagged as §12.3.

---

## 5. Predefined template catalogue (seeded)

Each entry is one row in `email_block_templates`. Seeded via migration. FE renders them as cards on the compose entry screen; picking one copies the `blocks` into the live draft.

### 5.1 `blank`
One `text` block with an empty `html`. For the user who wants to write it themselves.

### 5.2 `simple-update`
One `text` block with starter copy. One-line update — equivalent to today's composer.

### 5.3 `newsletter`
- `image` (hero)
- `text` (intro paragraph with `{{recipient_first_name}}`)
- `divider`
- `text` (section heading `<h2>` + body)
- `text` (second section with same shape)
- `button` (CTA)
- `spacer` (24px)

### 5.4 `event-announcement`
- `image` (hero)
- `text` (`<h2>` event title + date/time/location on separate `<p>`s)
- `button` (RSVP CTA)
- `text` (details — what to bring, dress code)
- `divider`
- `text` (contact for questions)

### 5.5 `tournament-highlight`

- `heading` ("Entries open: {{tournament.title}}" — user replaces token)
- `tournament` (one block, `show_cover: true`)
- `text` (prize pool recap + sponsor shout-outs)
- `social_links` (tail — matches what's wired on the club record)

Seeded with `tournament_id: null` on the block template — the FE forces the picker open when this template is chosen so the block resolves before the first render.

### 5.6 `welcome`
- `text` (`<h2>` welcome heading)
- `image` (clubhouse / people photo)
- `text` (what to expect in the first month)
- `columns` (50-50):
  - col 1: `text` ("Get the app" with `{{sign_in_url}}` link)
  - col 2: `text` ("Visit the clubhouse" with opening hours)
- `button` (introduce-yourself CTA)

### 5.7 Sort

`sort_order ASC` on the endpoint. Seed with `blank=0, simple-update=1, newsletter=2, event-announcement=3, tournament-highlight=4, welcome=5`.

---

## 6. Endpoints

### 6.1 `GET /clubs/:club_id/email/block-templates`

Returns the catalogue — read-only to any `member+`.

```jsonc
{
  "status": "success",
  "data": {
    "templates": [
      {
        "template_key": "newsletter",
        "label": "Monthly newsletter",
        "description": "Hero image, two update sections, a CTA.",
        "thumbnail_url": "https://…/newsletter-thumb.png",
        "blocks": [ /* …Block[] exactly as §4… */ ]
      }
    ]
  }
}
```

Cacheable — no per-club variation. If we ever surface `club_id` in the URL just for symmetry with other endpoints (which is why it's here), the backend can ignore it and return the global list. FE uses it to key the request against the current club's JWT.

### 6.2 `GET /clubs/:club_id/email/drafts`

List user's in-flight drafts for this club. Returns `id, subject, template_key, updated_at` (not the full block body — list view only).

```jsonc
{
  "status": "success",
  "data": {
    "drafts": [
      { "id": 42, "subject": "Season kick-off", "template_key": "event-announcement",
        "updated_at": "2026-12-02T03:11:00Z" }
    ]
  }
}
```

Scoped to the caller: a draft is owner-visible only to the user who created it. No shared drafts (§13.2 open).

### 6.3 `GET /clubs/:club_id/email/drafts/:draft_id`

Full draft — `subject`, `body_blocks`, `recipients`, `template_key`. 403 if the caller isn't the owner.

### 6.4 `POST /clubs/:club_id/email/drafts`

Create a new draft. Server generates the id; returns the row.

```jsonc
{
  "subject": "Season kick-off",
  "body_blocks": [ /* Block[] */ ],
  "recipients": { "mode": "filter", "filter": { "status": "active" } },
  "template_key": "event-announcement"
}
```

### 6.5 `PATCH /clubs/:club_id/email/drafts/:draft_id`

Partial update. Any subset of `subject`, `body_blocks`, `recipients`. 403 if not owner.

### 6.6 `DELETE /clubs/:club_id/email/drafts/:draft_id`

Hard-delete. 403 if not owner. 204 on success.

### 6.7 `POST /clubs/:club_id/members/bulk-email` — extended

Existing endpoint. Add `body_blocks` as an optional field.

```jsonc
{
  "subject": "…",
  "body_blocks": [ /* Block[] */ ],     // NEW
  "body_html": null,                     // omit when sending blocks
  "recipients": { … },
  "template_mode": "branded",            // brief 131 — "plain" is incompatible with body_blocks (§8.3)
  "draft_id": 42                         // optional — hints the server to mark this draft as sent
}
```

Exactly one of `body_blocks` / `body_html` must be non-empty. Both non-empty → `400 ambiguous_body`.

On success, if `draft_id` was supplied, the draft row's `status` flips to `'sent'` and `sent_at` populates. The draft isn't deleted (support value — "what did I send last Tuesday?").

### 6.8 `POST /clubs/:club_id/email/preview`

Server-side render of blocks → the exact HTML the recipient will see, with tokens substituted using one specific recipient. Used by the FE preview pane so what-you-see-is-what-they-get.

```jsonc
// Request
{
  "subject": "…",
  "body_blocks": [ /* Block[] */ ],
  "preview_user_id": 812,            // optional — defaults to the caller
  "template_mode": "branded"
}

// 200
{
  "status": "success",
  "data": {
    "subject_rendered": "…",
    "html": "<!doctype html>…",      // full wrapped HTML
    "warnings": [                     // non-fatal substitution misses
      { "code": "unknown_token", "token": "{{made_up}}" }
    ]
  }
}
```

Separate endpoint rather than returning from the send endpoint because preview fires on every edit and sending has side effects.

---

## 7. Server-side rendering

Each block type → one deterministic HTML generator. Entire body wraps in the saved template's `header_html` and `footer_html` (brief 45), with CSS reset and container table at the top. Inline styles only — no `<style>` tags, no `<link>`.

### 7.1 Base shell

```html
<!doctype html>
<html>
<head><meta charset="utf-8"><title>{{subject}}</title></head>
<body style="margin:0;padding:0;background:#f4f4f4;">
  {{HEADER_HTML}}
  <table role="presentation" align="center" width="600" style="…">
    {{BLOCK_1}}
    {{BLOCK_2}}
    …
  </table>
  {{FOOTER_HTML}}
</body>
</html>
```

Container is 600px fixed — the email lowest common denominator. Taller Outlook / Gmail will render around it. Mobile renders can downscale.

### 7.2 Per-block rendering rules

- `text` — strip disallowed tags (§4.1), wrap in a `<tr><td align="…" style="font:14px/1.5 {{brand.font}}; color:#111;">`. Token substitution runs here.
- `image` — resolve `cloudflare_image_id` → `public_url`. Emit `<tr><td align="…"><img src="…" alt="…" width="…" style="display:block;max-width:100%;">`. Missing library row → skip block + warn (see §4.2).
- `button` — bulletproof VML + table hybrid. Colour = club accent. Href is URL-sanitised (same rules as `<a>` in text). Token substitution runs on `label` + `href`.
- `divider` — `<tr><td style="padding:16px 0;"><hr style="…"></td></tr>`.
- `spacer` — `<tr><td style="height:{{h}}px;line-height:{{h}}px;font-size:0;">&nbsp;</td></tr>`.
- `columns` — table-with-tbody-with-two-tds layout; mobile stacks via `<div class="stack">` Outlook ignores. Nested blocks render recursively.
- `video_thumbnail` — image block + CSS play-button triangle overlay + `<a href>`.

Renderer is deterministic — same input → byte-identical output. Makes diffing templates in CI tractable.

### 7.3 Token substitution

Runs AFTER block → HTML rendering, on the whole document. Uses the existing `{{token}}` engine from brief 45. Unknown tokens leave the raw `{{foo}}` in place and emit a preview warning (§6.8). This is a change from today's "silently drop" behaviour — we want the editor to catch typos.

### 7.4 Draft vs send mode

- **Preview (§6.8)** — substitutes with ONE recipient's values; no sends; no DB writes except an in-memory rate-limit counter.
- **Send (§6.7)** — renders the HTML template ONCE (per-recipient tokens happen during substitution, not per-render), then substitutes + sends per recipient. A 500-recipient send runs the block → HTML generator 1 time, not 500.

---

## 8. Validation + security

### 8.1 Body-level

- `body_blocks` must be `Block[]` with 1..200 entries (hard cap).
- Each block: `id` string 1..64, `type` in allowed set, `props` object.
- Unknown `type` → `400 unknown_block_type` with the id.
- Schema violations per type → `400 bad_block_props` with `{ id, field, reason }`.

### 8.2 HTML sanitisation in `text` blocks

Server MUST re-sanitise on receive, even if the FE already did. Allowed tags per §4.1. Any `<script>`, `<style>`, `<iframe>`, `<embed>`, `<object>`, inline event handlers (`onclick=`, etc.) → stripped. CSS `expression()` / `url(javascript:…)` → stripped. The library of choice (whatever the Python / Node SES layer uses today) needs an allowlist-based sanitiser, not a denylist.

### 8.3 Incompatible combinations

- `body_blocks` + `template_mode: "plain"` → `400 blocks_require_branded`. Plain mode is intentionally for the "one-shot reply from the member record" flow (brief 131); mixing it with a block body makes no semantic sense (no header/footer to render blocks inside).
- `body_blocks` + `body_html` both populated → `400 ambiguous_body`.

### 8.4 Rate-limits

- Preview (§6.8): no explicit limit — editor fires this frequently. Monitor and add if it becomes a problem.
- Drafts (§6.4–6.6): 60 writes/min per user. Debounced autosave on the FE should sit comfortably under this.
- Send (§6.7): unchanged from today's bulk-email rate limit.

---

## 9. Image library integration

Image blocks store `cloudflare_image_id` — the same key brief 132's library uses. Picking an image from the library modal (brief 132 picker) emits a block with the id set.

**Why not the URL directly:**
- Library deletes (brief 132 §4.2) would silently leave dead images in old drafts. Storing the key lets the render step detect deletion and warn.
- When the library introduces image variants (future), the key stays stable; the resolved URL doesn't.

**Draft send vs library delete race:**
- If the image is deleted BETWEEN save and send, the render step (§7.2) skips the block and emits a warning.
- Preview (§6.8) surfaces the same warning so the sender notices before they send.
- No referential integrity on the database side — drafts hold loose ids, not FKs, because draft ↔ library coupling isn't worth the DELETE cascade dance.

---

## 10. Frontend plan

Where this lands on the CRM side — for backend sanity-check:

1. **New route step** in `ComposeView.vue` — or rework into a two-pane builder. Step 1 (Recipients) is unchanged; step 2 (Compose) becomes a block builder; step 3 (Preview) hits §6.8.
2. **Block palette** rail on the left of the compose pane. Click or drag to insert.
3. **Live canvas** middle pane. Each block has inline edit affordances:
   - `text` — click to edit, minimal WYSIWYG toolbar (bold / italic / link / bullet / heading).
   - `image` — "Pick from library" opens brief 132's picker modal.
   - `button` — label + URL inputs in a side panel.
   - `columns` — nested slots with their own palette.
   - `tournament` — "Pick a tournament" opens a modal listing the club's tournaments via `GET /clubs/:id/tournaments` (brief's existing endpoint). Filter by `status: 'live'` by default; "Show past / draft" widens. Row selection sets `tournament_id` and closes.
   - `event` — "Pick an event" opens a modal listing the club's events via `GET /clubs/:id/events?from={today}`. Default filter excludes `event_type: 'tournament'` (push authors to the tournament block). "Show past" widens the date range. Row selection sets `event_id` and closes.
   - `social_links` — a 6-checkbox grid of platforms; disabled rows show "No URL set — add in Settings → Brand".
4. **Properties rail** on the right — selected block's settings (align, width_pct, etc.).
5. **Template picker** — the first screen when `compose_blocks: true` (behind a feature flag during rollout) shows the §5 catalogue as cards. Pick → populate the canvas.
6. **Draft autosave** — PATCH to §6.5 debounced 1.5s on any change. "Saved just now" chip.
7. **Preview** — hits §6.8 and renders the returned HTML in an `<iframe srcdoc>` so the modal's CSS doesn't leak in.

New components: `EmailBuilder.vue`, `EmailBlockRenderer.vue` (inside the FE preview pane), `EmailBlockPalette.vue`, plus per-block editors. All scoped to the compose view — none appear in the website editor.

---

## 11. Rollout + migration

1. **Migration** — `email_drafts`, `email_block_templates` created. Seed §5 catalogue rows.
2. **Backend §6 endpoints** ship alongside the existing bulk-email path. Legacy clients (member-detail reply, inbox) keep sending `body_html` and are untouched.
3. **FE builder** lands behind a `email_block_builder` feature flag. First clubs: internal test clubs + Naenae. Flipped per-club until confidence.
4. **Deprecation path for `body_html` on `/bulk-email`** — not planned. It's load-bearing for the reply flow and for integrations we don't own.

---

## 12. Open questions

1. **Owner-authored custom templates.** A club wanting to save their newsletter layout for next month's send is natural. Should we extend the `email_block_templates` table with `club_id NULL` (global) vs `club_id = X` (owner-authored), with a new `POST /clubs/:id/email/block-templates` endpoint? Recommend defer — bundle with a follow-up brief if the ask lands twice.
2. **Shared drafts.** A committee member starts a draft, the chair finishes it. Add `shared: boolean` on the draft? Recommend defer; `GET /drafts` can list only own drafts, and if two committee members want shared editing the whole "collaborate on a document" space opens up.
3. **Dynamic content blocks** — upcoming events, recent member joiners, honour-board latest. Each would be a server-rendered block pulling from its own table at send time. Really valuable but opens a big surface (how do you preview "the next 3 events" without side effects?). Recommend separate brief.
4. **RSVP / feedback blocks** — a button that creates an event RSVP record on click. Requires tracked-URL infrastructure (brief 70 §click tracking already does some of this). Separate brief.
5. **`mailto:` links in text blocks.** Trade-off: convenient ("email the committee") vs opens a link to an unknown Mail app. Recommend ALLOW `mailto:` on `<a href>` — mail clients already treat them intentionally. Flag.
6. **Per-recipient block visibility.** "Show this button only to active members." Interesting but conditions are a slippery slope. Recommend defer.
7. **Attachment blocks.** A PDF link block that pulls from brief 118's block-PDFs. Flag; low effort if library endpoint exists.
8. ~~**Image block — allow external URLs?**~~ **Resolved — no external URLs. Library is the only source.** Picker surfaces the "Upload new" tab so owners can add fresh images to the library without leaving the compose flow (brief 132's existing picker already does this). Rationale: every image gets the same delete / reference / audit story, no second pathway for assets to go missing on send, no CORS surprises in email clients.

---

## 13. Non-goals

- **No visual drag-and-drop on the backend.** The FE sends an ordered array; backend doesn't know or care how the user got there.
- **No analytics on individual blocks.** Click tracking stays at the whole-email level (brief 70).
- **No block-level permissions.** Any `owner` / `admin` can use any block type.
- **No raw-HTML block.** Intentional — if the owner wants raw HTML they can use the existing `body_html` path. Mixing raw HTML into a block would defeat the sanitisation story.
- **No custom fonts or colour pickers in blocks.** The club's saved template drives those. Blocks pick `tone: "accent" | "ink"` only.
- **No embedded video.** See §4.7 — email clients don't render it reliably; we don't pretend.
- **No cross-brief refactor of the member-detail reply or inbox composers.** They stay `body_html`-only with `template_mode: "plain"`.
- **No live-collaboration on drafts.** One owner per draft; concurrent edits = last-write-wins.

---

## 14. Acceptance criteria

- [ ] `GET /email/block-templates` returns the §5 catalogue with full `blocks[]` per entry.
- [ ] `GET / POST / PATCH / DELETE /email/drafts` round-trip a block array; `GET` scoped to the caller.
- [ ] `POST /members/bulk-email` with `body_blocks` sends a rendered HTML email per recipient, with tokens substituted and the club's header/footer wrapping.
- [ ] `POST /email/preview` returns the exact HTML the recipient will see for a given `preview_user_id`.
- [ ] Image block referencing a deleted library image renders the email with the block skipped + a preview warning emitted; send does NOT fail.
- [ ] Nested `columns` → `400 nested_columns_not_allowed`.
- [ ] `body_blocks` + `template_mode: "plain"` → `400 blocks_require_branded`.
- [ ] `body_blocks` + `body_html` both populated → `400 ambiguous_body`.
- [ ] `text` block containing `<script>` / `<iframe>` / `javascript:` href → stripped, email still sends with the bad bits gone.
- [ ] Draft autosave at 60 writes/min stays under the rate-limit without 429ing.
- [ ] Backwards-compat: any current caller sending `body_html` without `body_blocks` sees zero behavioural change.

---

## 15. Phased delivery

- **P0 — catalogue + drafts + render.** §3 + §4 + §5 + §6 + §7. Everything the FE needs to replace the plain textarea.
- **P1 — preview warnings + rate-limit tuning.** Can land in the same release as P0 if backend has capacity; P0 can ship with "silently drop unknown tokens" if needed.
- **P2 — owner-authored templates** (§12.1), **shared drafts** (§12.2), **dynamic content blocks** (§12.3). Separate briefs when each is asked for.
