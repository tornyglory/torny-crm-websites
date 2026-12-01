# Brief 129 — Chrome variants (header + footer layouts)

> **STATUS — SHIPPED 2026-12-01** (commit `eb59b7f`).
>
> Two curated-list pickers that control the *layout* of a public club
> site's header and footer. Structural twin of `style_preset` /
> `font_pair` / `color_scheme` — the FE already knows this pattern.
>
> **Base URL:** everything in this brief lives on **TornyVenueStack**
> (`https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod/`).
> ⚠️ **Not** the SAM API at `ieg3lhlyy0...` — same trap as the honour-
> board brief; hitting it gets you a 403 "MissingAuthenticationToken"
> that the browser surfaces as a CORS failure.
>
> **Why VenueStack and not CrmStack like the other brand pickers?**
> CrmStack is at 509/500 CFN resources. Confirmed by a failed deploy
> attempt — three new resources overflow it. Everything else in the
> brand surface (style-preset, font-pair, color-scheme) stays on
> CrmStack (`byi59x19m4...`). Settings → Brand in the CRM will hit
> **two base URLs**: VenueStack for chrome, CrmStack for everything
> else. Not elegant but unavoidable until we free CRM capacity.
>
> **Prereq:** `color_scheme` (brief 37) + `style_preset` (brief 23) +
> `font_pair` (brief 22) all live — they're the existing pickers the
> FE puts chrome next to on the Brand settings card.

**Scope shipped:**
- `GET /chrome-variants` — public, 4 header + 4 footer variants with heights and capability flags.
- `PATCH /clubs/{club_id}/chrome-variants` — owner/admin picks both (or either), stored on `clubs_data`.
- `/public/clubs/{slug}/site` payload — new `chrome` sibling to `club.fonts`/`style`/`color_scheme`.
- `/clubs/{club_id}/settings` → `brand.header_variant` + `brand.header_variant_resolved` + footer twin.
- `/clubs/{club_id}` compact payload → same `chrome.{header,footer}` block as `/site`.

**Deviation from the original brief:**
- Response shape uses `{field}_resolved` for the full object instead of the brief's flat `effective_{field}_slug`. Matches what `style_preset_resolved` / `color_scheme_resolved` already emit, so one FE transformer works across all pickers.

---

## 1. Base URL cheat sheet

| Endpoint | Method | Base URL |
|---|---|---|
| `/chrome-variants` | `GET` | `VENUE` (`tbqlfxlc0e...`) |
| `/clubs/{club_id}/chrome-variants` | `PATCH` | `VENUE` |
| `/public/clubs/{slug}/site` (now carries `chrome`) | `GET` | `CRM` (`byi59x19m4...`) — unchanged URL |
| `/clubs/{club_id}` (now carries `chrome`) | `GET` | `CRM` — unchanged URL |
| `/clubs/{club_id}/settings` (now carries `brand.header_variant` + twin) | `GET` | `CRM` — unchanged URL |

Same auth token works on both base URLs.

---

## 2. GET — list variants

```
GET /chrome-variants
```

Public, no JWT. Cached `public, max-age=3600, stale-while-revalidate=86400`.

**Response:**

```jsonc
{
    "status": "success",
    "data": {
        "default_header_slug": "classic",
        "default_footer_slug": "columns",
        "headers": [
            {
                "slug": "classic",
                "name": "Classic",
                "description": "Logo left, nav centre, utility right. The default.",
                "height": { "desktop": 87, "mobile": 73 },
                "capabilities": {
                    "shows_tagline": false,
                    "shows_today_game": false,
                    "sticky_safe": true
                },
                "preview_image_url": null,
                "is_default": true
            },
            {
                "slug": "centered",
                "name": "Centered",
                "description": "Logo centred as a masthead; nav splits left + right of the lockup.",
                "height": { "desktop": 120, "mobile": 104 },
                "capabilities": { "shows_tagline": true,  "shows_today_game": false, "sticky_safe": true },
                "preview_image_url": null
            },
            {
                "slug": "minimal",
                "name": "Minimal",
                "description": "Logo lockup left, \"Menu\" word-pill right. Nav opens in a magazine-index drawer.",
                "height": { "desktop": 72, "mobile": 64 },
                "capabilities": { "shows_tagline": false, "shows_today_game": false, "sticky_safe": true },
                "preview_image_url": null
            },
            {
                "slug": "billboard",
                "name": "Billboard",
                "description": "Inverted ink band with the club name slab + today's game; utility strip of nav links below.",
                "height": { "desktop": 180, "mobile": 180 },
                "capabilities": { "shows_tagline": true,  "shows_today_game": true,  "sticky_safe": false },
                "preview_image_url": null
            }
        ],
        "footers": [
            { "slug": "columns",  "name": "Columns",  "description": "4-column dark footer with address, nav, legal, socials.", "height": { "desktop": 403, "mobile": 820 }, "capabilities": { "shows_hours_table": false, "shows_signup_form": false, "shows_status_chip": true  }, "preview_image_url": null, "is_default": true },
            { "slug": "minimal",  "name": "Minimal",  "description": "Single row: © + socials + legal. ~96 px tall.",            "height": { "desktop":  96, "mobile": 128 }, "capabilities": { "shows_hours_table": false, "shows_signup_form": false, "shows_status_chip": false }, "preview_image_url": null },
            { "slug": "address",  "name": "Address",  "description": "Three-card grid — visit / hours / contact — with hairline dividers and a \"green open now\" chip.", "height": { "desktop": 360, "mobile": 640 }, "capabilities": { "shows_hours_table": true, "shows_signup_form": false, "shows_status_chip": true }, "preview_image_url": null },
            { "slug": "signup",   "name": "Signup",   "description": "Hero CTA copy + email capture pill above the legal row.", "height": { "desktop": 320, "mobile": 540 }, "capabilities": { "shows_hours_table": false, "shows_signup_form": true,  "shows_status_chip": false }, "preview_image_url": null }
        ]
    }
}
```

**Field vocab:**
- **`height.desktop` / `height.mobile`** — approximate rendered pixel heights. Used by the Nuxt layout to pre-allocate chrome space on hydration (avoids CLS). Not binding at render time; the component measures itself.
- **`capabilities.*`** — booleans to drive conditional UI. `sticky_safe: false` on `billboard` means the sticky-header mixin no-ops; `shows_today_game: true` means the component expects a `nextGame` prop. CRM uses them to surface per-variant hints ("this variant doesn't stick on scroll").
- **`preview_image_url`** — nullable. P1 per brief §10 — the CRM renders a JS-drawn preview card until this is populated.

---

## 3. PATCH — set the club's variants

```
PATCH /clubs/{club_id}/chrome-variants
```

Owner or admin on the club + `settings:brand` permission. `committee`/`player` → `403`.

Partial body: omit a key to leave it unchanged, pass `null` to reset to the default. The CRM can either send both keys when the user picks a starter-pack or send one when a toggle flips.

**Request shapes:**

```jsonc
// Both
{ "header_variant": "billboard", "footer_variant": "address" }

// One
{ "header_variant": "centered" }

// Reset header to default, leave footer alone
{ "header_variant": null }
```

**200 response:**

```jsonc
{
    "status": "success",
    "data": {
        "clubId": 5,
        "header_variant": "billboard",                  // stored slug (may be null)
        "footer_variant": "address",
        "header_variant_resolved": {                    // always a real object
            "slug": "billboard",
            "height": { "desktop": 180, "mobile": 180 },
            "capabilities": {
                "shows_tagline": true,
                "shows_today_game": true,
                "sticky_safe": false
            }
        },
        "footer_variant_resolved": {
            "slug": "address",
            "height": { "desktop": 360, "mobile": 640 },
            "capabilities": {
                "shows_hours_table": true,
                "shows_signup_form": false,
                "shows_status_chip": true
            }
        }
    }
}
```

**Side effects:** fires the Nuxt revalidate webhook with `purge: "all"`, `reason: "settings.chrome_variants_updated"`. Chrome renders on every page so the whole site gets rebuilt.

**Errors:**

| Case | HTTP | `code` |
|---|---|---|
| Malformed JSON body | 400 | `bad_json` |
| `header_variant` not string/null | 400 | `bad_json` |
| `footer_variant` not string/null | 400 | `bad_json` |
| Neither field present | 400 | `empty_patch` |
| Header slug not in curated list | 400 | `unknown_header_variant` |
| Footer slug not in curated list | 400 | `unknown_footer_variant` |
| Not owner/admin | 403 | `forbidden` |
| Club not found | 404 | `not_found` |
| Missing / invalid JWT | 401 | `unauthorized` |

---

## 4. Payload integrations (these endpoints already exist)

### 4.1 `GET /public/clubs/{slug}/site`

`data.club.chrome` is now **always present**, falling back to the default variants when the club has stored nulls.

```jsonc
"club": {
  // …existing keys (fonts, style, color_scheme, navigation, etc.)
  "chrome": {
    "header": {
      "slug": "billboard",
      "height": { "desktop": 180, "mobile": 180 },
      "capabilities": {
        "shows_tagline": true,
        "shows_today_game": true,
        "sticky_safe": false
      }
    },
    "footer": {
      "slug": "address",
      "height": { "desktop": 360, "mobile": 640 },
      "capabilities": {
        "shows_hours_table": true,
        "shows_signup_form": false,
        "shows_status_chip": true
      }
    }
  }
}
```

### 4.2 `GET /clubs/{club_id}` (CRM sidebar hydrator)

`data.chrome` — same shape as §4.1.

### 4.3 `GET /clubs/{club_id}/settings`

`data.brand` grows four fields:

```jsonc
"brand": {
  // …existing style_preset, font_pair, color_scheme, logo_url etc.
  "header_variant": "billboard",                 // stored slug (may be null)
  "header_variant_resolved": { /* §3 shape */ },
  "footer_variant": "address",
  "footer_variant_resolved": { /* §3 shape */ }
}
```

Matches the `{field}` + `{field}_resolved` convention the FE already reads for the other brand pickers — same transformer pattern.

---

## 5. FE suggestions (non-binding)

### 5.1 Vue component wiring

Mirror the slug-switcher pattern the brief proposed in §7.1:

```
packages/content-blocks/src/chrome/
  SiteHeader.vue                 // thin switch on chrome.header.slug
  SiteFooter.vue                 // thin switch on chrome.footer.slug
  headers/{Classic,Centered,Minimal,Billboard}Header.vue
  footers/{Columns,Minimal,Address,Signup}Footer.vue
```

Each component takes the same flat prop set and ignores what it doesn't render. Unknown slug (shouldn't happen — backend validates writes) falls through to the default rather than throwing.

### 5.2 Sticky header behaviour

Read `chrome.header.capabilities.sticky_safe` in the sticky-header mixin. `false` (billboard) → mixin no-ops, header scrolls off normally. Prevents a two-line sticky banner from dominating the viewport.

### 5.3 CRM picker

Settings → Brand grows a **Chrome** section below Style / Image / Colours. Two picker cards (header + footer), each rendering the curated list as a grid of preview tiles.

- Hovering a tile shows the capability badges ("has today's game", "has hours table", etc.).
- "Current pick" chip on the active variant.
- Clicking any other tile fires `PATCH /chrome-variants`.
- Both pickers share one autosave debounce so rapid-fire toggling doesn't fire two writes.
- Render the fallback preview from JS until `preview_image_url` is populated.

### 5.4 Pre-hydration layout shift

Use `chrome.{header,footer}.height.{desktop,mobile}` to reserve chrome space before component hydration. Matters most for `billboard` — 180 px chrome on both breakpoints is visible-above-the-fold territory.

### 5.5 What happens on reset

Sending `{ "header_variant": null }` returns `header_variant: null, header_variant_resolved: { slug: "classic", …}`. The CRM should surface this as the default's "Classic" tile being active, not a separate "cleared" state.

---

## 6. Verification

```bash
VENUE=https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod
CRM=https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod
TOKEN=<admin JWT for a club you own>
CLUB=5

# 1. List variants (public, no auth).
curl -s "$VENUE/chrome-variants" | jq
# Expect: default_header_slug: "classic", default_footer_slug: "columns",
#         4 headers + 4 footers.

# 2. Pick billboard + address.
curl -s -X PATCH "$VENUE/clubs/$CLUB/chrome-variants" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"header_variant":"billboard","footer_variant":"address"}' | jq
# Expect: 200 with header_variant_resolved.capabilities.sticky_safe: false.

# 3. Partial — switch only the footer to "signup".
curl -s -X PATCH "$VENUE/clubs/$CLUB/chrome-variants" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"footer_variant":"signup"}' | jq
# Expect: 200 with header_variant unchanged, footer_variant: "signup".

# 4. Validation — bad slug.
curl -s -X PATCH "$VENUE/clubs/$CLUB/chrome-variants" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"header_variant":"bogus"}' | jq
# Expect: 400 { "code": "unknown_header_variant" }.

# 5. Reset both to defaults.
curl -s -X PATCH "$VENUE/clubs/$CLUB/chrome-variants" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"header_variant":null,"footer_variant":null}' | jq
# Expect: 200 with header_variant: null, header_variant_resolved.slug: "classic".

# 6. Confirm the /site payload reflects the pick.
curl -s "$CRM/public/clubs/<your-subdomain>/site" | jq '.data.club.chrome'
# Expect: chrome.header.slug + chrome.footer.slug matching what you just stored
#         (or the defaults after step 5).
```

---

## 7. Non-goals / what you'll NOT get from this ship

- **No per-page chrome.** Chrome is site-wide. A page-level override would conflict with sticky behaviour + long-page sidebar nav.
- **No custom variant upload.** New variants = a brief + a component ship + a one-line addition to `utils/chrome-variants.js`.
- **No brand-preset coupling.** Variants are layout-only — components inherit `--color-ink` / `--color-ground` from the active color scheme. A starter-pack brief (future) will recommend a header + footer + brand combo but owners mix freely.
- **No colour overrides on the chrome itself.** Brief 130 (proposed, `backend-chrome-colour-overrides-brief.md`) covers this. For now the chrome colours entirely follow the colour scheme.
- **No mobile-only variant pick.** One slug per side applies across breakpoints.
- **No a/b testing.** Owner picks; visitors see what's stored.

---

## 8. Related briefs

- **Brief 22 (`font_pair`)** — structural twin, same CRM slot.
- **Brief 23 (`style_preset`)** — reference implementation; same PATCH shape, same revalidate hook.
- **Brief 25 (`club_navigation`)** — nav *links*. Orthogonal to this brief (nav *layout*).
- **Brief 37 (`color_scheme`)** — chrome colours flow from here today. Chrome components read `--color-ink` / `--color-ground` from the active scheme.
- **Brief 115 (footer-config-owned-by-club)** — footer *content* (links, socials, address) was already configurable; this brief adds *layout* on top. Both layers coexist cleanly — `AddressFooter` reads the footer-config address, `SignupFooter` reads the footer-config socials + legal, etc.
- **Brief 128 (honour-board formats + presets)** — same stack-split pattern (VenueStack for writes because CrmStack was full).
- **Brief 130 (chrome colour overrides, proposed)** — extends this endpoint with two optional background-token fields. Backend spec lives at `backend-chrome-colour-overrides-brief.md`. Not scheduled.

---

## 9. Contact

Nev on `#torny-eng`. Design source: Paper `Torny — v2 Design` (board id `01KZX37F1CDTDNBY3S09EW61K4`). Every variant has a named artboard with tokens pulled from the file's design system — `get_jsx` output on each artboard is the fastest path to the Vue component.
