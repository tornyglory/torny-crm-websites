# Brief 129 — Chrome variants (header + footer layouts)

**Feature:** two curated-list pickers that control the *layout* of a public club site's header and footer. Owners pick a slug from each list; the public-site payload resolves to a full Vue component name the Nuxt layout mounts. Same contract as `style_preset` (brief 23), `font_pair` (brief 22), and `color_scheme` (brief 37) — just applied to chrome layout rather than brand treatment.

**Related:**
- Brief 22 (`font_pair`) — structural twin for the picker + payload shape.
- Brief 23 (`style_preset`) — reference implementation; this brief mirrors it endpoint-for-endpoint.
- Brief 25 (`club_navigation`) — nav *links* (the menu items). This brief covers nav *layout* (how those items are arranged). They stay orthogonal.
- Brief 37 (`color_scheme`) — same stored-slug + resolved-payload pattern.
- Brief 115 (`footer-config-owned-by-club`) — the footer's *content* (links, socials, address) is already configurable; this brief adds *layout* on top.
- Brief 127 (honour-board bulk import) — note on schema: FK target for clubs is `clubs_data(club_id)`, not `clubs(id)`.

**Status:** proposed. Designs live on the Paper file `Torny — v2 Design` (board id `01KZX37F1CDTDNBY3S09EW61K4`). Every variant has a Desktop + Mobile artboard; the three new header variants also have drawer-open mobile artboards. Starter-pack brief (future) will bundle a recommended header + footer variant per vibe — this brief ships the primitives.

**Prereq:** none. Brief 115 nice-to-have (makes the footer content richer regardless of variant) but not blocking.

**Target stack:** TornyVenueStack — matches briefs 128 + 127. The CRM and SAM stacks are at the CFN 500-resource cap.

---

## 1. Base URL + auth

Writes + reads on **`VENUE_BASE`** = `https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod`.

- `GET /chrome-variants` — public, no auth, cacheable.
- `PATCH /clubs/:club_id/chrome-variants` — Bearer JWT, owner or admin on the club.
- `/public/clubs/:slug/site` payload extension — public, served through the existing CRM payload (no new endpoint).

---

## 2. Curated variant lists (code, not data)

Both lists live as JS modules in `utils/chrome-variants.js` — same pattern as `utils/style-presets.js` and `utils/font-pairs.js`. A new slug requires a code deploy. This is intentional: variants are paired with Vue components that must exist on the frontend before the slug becomes picker-safe.

### 2.1 Header variants

| Slug | Name | Description | Preview |
|---|---|---|---|
| `classic` | Classic | Logo left, nav centre, utility right. The default. | — |
| `centered` | Centered | Logo centred as a masthead; nav splits left + right of the lockup. | — |
| `minimal` | Minimal | Logo lockup left, "Menu" word-pill right. Nav opens in a magazine-index drawer. | — |
| `billboard` | Billboard | Inverted ink band with the club name slab + today's game surfaced; utility strip of nav links below. | — |

### 2.2 Footer variants

| Slug | Name | Description | Preview |
|---|---|---|---|
| `columns` | Columns | 4-column dark footer with address, nav, legal, socials. The default. | — |
| `minimal` | Minimal | Single row: © + socials + legal. ~96 px tall. | — |
| `address` | Address | Three-card grid — visit / hours / contact — with hairline dividers and "green open now" chip. | — |
| `signup` | Signup | Hero CTA copy + email capture pill above the legal row. | — |

Preview images will be added in a follow-up migration once the variants land on the public site; they aren't blocking. See `preview_image_url` in §3.

---

## 3. `GET /chrome-variants`

Public (no JWT). `Cache-Control: public, max-age=3600, stale-while-revalidate=86400` — matches the other preset lists; variants only change on deploy.

**200 Success:**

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
        "description": "Logo left, nav centre, utility right.",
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
        "slug": "billboard",
        "name": "Billboard",
        "description": "Inverted ink band with big title + today's game surfaced.",
        "height": { "desktop": 180, "mobile": 180 },
        "capabilities": {
          "shows_tagline": true,
          "shows_today_game": true,
          "sticky_safe": false
        },
        "preview_image_url": null
      }
      // …centered, minimal
    ],
    "footers": [
      {
        "slug": "columns",
        "name": "Columns",
        "description": "4-column dark footer with address, nav, legal, socials.",
        "height": { "desktop": 403, "mobile": 820 },
        "capabilities": {
          "shows_hours_table": false,
          "shows_signup_form": false,
          "shows_status_chip": true
        },
        "preview_image_url": null,
        "is_default": true
      }
      // …minimal, address, signup
    ]
  }
}
```

### Field vocab

- **`height.desktop` / `height.mobile`** — approximate rendered pixel heights, used by the CRM picker's per-variant card preview so owners can see footprint at a glance. Not binding on the FE at render time.
- **`capabilities.*`** — booleans the CRM uses to show per-variant warnings. Example: `sticky_safe: false` means the Nuxt sticky-header mixin can't snap-attach this variant (the `billboard` is too tall); the CRM would surface a hint "this variant doesn't stick to the top on scroll."
- **`capabilities.shows_today_game`** — set true where the variant surfaces the next event. Backend already serves next-event on the `/site` payload; the FE conditionally renders. Same with `shows_hours_table` + `shows_status_chip` for footers.
- **`preview_image_url`** — nullable string, points at a CDN URL. The CRM shows a JS-drawn preview card until this is populated.

---

## 4. `PATCH /clubs/:club_id/chrome-variants`

🔒 Owner or admin on the club. `committee`/`player` → `403`.

Both slugs are patched in one body so the CRM can either batch the change (apply a starter-pack vibe) or send partial updates (user toggles one picker, leaves the other). Omit a key to leave it unchanged; pass `null` to reset to the default.

**Request:**

```jsonc
{
  "header_variant": "billboard",
  "footer_variant": "address"
}
```

Partial — change just the header:

```json
{ "header_variant": "centered" }
```

Reset header to default, leave footer alone:

```json
{ "header_variant": null }
```

**200 Success:**

```jsonc
{
  "status": "success",
  "data": {
    "clubId": 5,
    "header_variant": "billboard",       // stored slug, may be null
    "footer_variant": "address",
    "effective_header_slug": "billboard", // always a real slug
    "effective_footer_slug": "address"
  }
}
```

**Side effects:** fires the Nuxt revalidate webhook with `purge: "all"`, `reason: "settings.chrome_variants_updated"`. Chrome renders on every page, so a change invalidates everything.

**Errors:**

| Case | HTTP | `code` |
|---|---|---|
| Bad JSON body | 400 | `bad_json` |
| `header_variant` not a string / null | 400 | `bad_json` |
| `footer_variant` not a string / null | 400 | `bad_json` |
| Neither field present | 400 | `empty_patch` |
| Header slug not in curated list | 400 | `unknown_header_variant` |
| Footer slug not in curated list | 400 | `unknown_footer_variant` |
| Not owner/admin on this club | 403 | `forbidden` |
| Unknown `club_id` | 404 | `not_found` |
| Missing / invalid JWT | 401 | `unauthorized` |

---

## 5. `/public/clubs/:slug/site` — the `chrome` field

Add a `chrome` sibling to `club.fonts`, `club.style`, `club.color_scheme`. **Always populated**; falls back to the two `is_default` variants when the club has stored nulls.

```jsonc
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
```

The FE's Nuxt layout (`apps/club-sites/layouts/default.vue`) reads `chrome.header.slug` + `chrome.footer.slug` and mounts the matching component (see §7). The `capabilities` map lets individual block authors key off features without a separate lookup round-trip.

---

## 6. Schema change

Two nullable columns on `clubs_data`, same pattern as `style_preset` + `font_pair`:

```sql
ALTER TABLE clubs_data
  ADD COLUMN header_variant VARCHAR(48) NULL AFTER style_preset,
  ADD COLUMN footer_variant VARCHAR(48) NULL AFTER header_variant;
```

No DB-level enum constraint — validate against the JS module at write time (same pattern as `style_preset`). Keeping the slug list out of the DB means adding a variant is one commit on the handler + one commit on the FE components; no migration round-trip.

**Blast radius:** additive. Existing rows get NULLs, which the resolver maps to the defaults.

---

## 7. Frontend plan

### 7.1 Package layout

```
packages/content-blocks/src/chrome/
  SiteHeader.vue         (existing — refactored to a slug-router)
  SiteFooter.vue         (existing — refactored to a slug-router)
  headers/
    ClassicHeader.vue    (extracted from the current SiteHeader body)
    CenteredHeader.vue   (new)
    MinimalHeader.vue    (new)
    BillboardHeader.vue  (new)
  footers/
    ColumnsFooter.vue    (extracted from the current SiteFooter body)
    MinimalFooter.vue    (new)
    AddressFooter.vue    (new)
    SignupFooter.vue     (new)
```

`SiteHeader.vue` becomes a tiny switch:

```vue
<script setup lang="ts">
import ClassicHeader from './headers/ClassicHeader.vue'
import CenteredHeader from './headers/CenteredHeader.vue'
import MinimalHeader from './headers/MinimalHeader.vue'
import BillboardHeader from './headers/BillboardHeader.vue'

const map = {
  classic:   ClassicHeader,
  centered:  CenteredHeader,
  minimal:   MinimalHeader,
  billboard: BillboardHeader,
} as const

const props = defineProps<{ slug: keyof typeof map; /* shared props */ }>()
const Component = map[props.slug] ?? ClassicHeader
</script>

<template><component :is="Component" v-bind="$attrs" /></template>
```

Same shape for `SiteFooter.vue`. The Nuxt layout reads `club.chrome.header.slug` from the hydrated site payload and passes it in. Unknown slugs (shouldn't happen — backend validates on write) fall back to default rather than throwing.

### 7.2 Shared props contract

Every header component accepts the same props so the layout doesn't branch per-slug:

```ts
interface SiteHeaderProps {
  clubName: string
  tagline: string | null
  logoUrl: string | null
  nav: { href: string; label: string }[]
  nextGame: { label: string; time: string } | null  // for billboard
  signInHref: string
  joinHref: string
}
```

Footer components take a similarly flat prop list. Each variant simply ignores the props it doesn't render — `MinimalFooter` doesn't look at `hours`, `AddressFooter` doesn't look at the newsletter config, and so on. No conditional data fetches.

### 7.3 Design source of truth

All eight new components (3 headers + 3 footers desktop, matching mobile) are designed on the Paper file **`Torny — v2 Design`** (`01KZX37F1CDTDNBY3S09EW61K4`) with the following artboards:

| Variant | Desktop artboard | Mobile artboard | Mobile drawer |
|---|---|---|---|
| Nav · Centered | `Nav · Desktop · Centered` | `Nav · Mobile · Centered` | `Nav · Mobile · Centered (drawer open)` |
| Nav · Minimal | `Nav · Desktop · Minimal` | `Nav · Mobile · Minimal` | `Nav · Mobile · Minimal (drawer open)` |
| Nav · Billboard | `Nav · Desktop · Billboard` | `Nav · Mobile · Billboard` | `Nav · Mobile · Billboard (drawer open)` |
| Footer · Minimal | `Footer · Desktop · Minimal` | `Footer · Mobile · Minimal` | — |
| Footer · Address | `Footer · Desktop · Address` | `Footer · Mobile · Address` | — |
| Footer · Signup | `Footer · Desktop · Signup` | `Footer · Mobile · Signup` | — |

Each uses the file's design tokens (`--color-ground`, `--color-ink`, `--color-accent`, `--font-display`, etc.) so a brand preset swap propagates automatically — the chrome will never need to hard-code colour.

### 7.4 CRM picker

The two pickers live in **`apps/crm/src/components/WebsiteSettingsPanel.vue`**, slotted directly after `ColorSchemePicker` (currently around line 1211). The existing stack is `FontPicker` → `StylePicker` → `ColorSchemePicker`; the new `ChromeVariantsPicker` extends that stack so clubs change every brand + layout decision in one scroll of the Brand panel. No new nav slot, no new route — reuses the same panel owners already know for brand decisions.

Component boundary:

```
apps/crm/src/components/
  ChromeVariantsPicker.vue       (new — wraps the two sub-pickers)
```

`ChromeVariantsPicker.vue` renders two labelled sections ("Header layout" + "Footer layout"), each a grid of preview tiles. Props + emits mirror `StylePicker` exactly:

```ts
defineProps<{ headerSlug: string | null; footerSlug: string | null }>()
defineEmits<{
  (e: 'update:headerSlug', slug: string | null): void
  (e: 'update:footerSlug', slug: string | null): void
}>()
```

Each tile = preview image (or JS-drawn fallback until `preview_image_url` lands) + name + capability badges (`has today's game`, `has hours table`, `sticky`, etc.). "Current pick" chip stays on the active variant; clicking any other tile emits the update event; `WebsiteSettingsPanel` wires that to `PATCH /chrome-variants` via the same debounced autosave pattern it uses for font-pair + style-preset changes.

**Secondary surface (P1):** a condensed version of the picker in the Website editor top bar (`apps/crm/src/views/website/WebsiteEditorView.vue`) so owners can flip chrome without leaving the editor. Dropdown of 4 headers + 4 footers with the preview thumbnails inline. Reads/writes the same CRM endpoints — just a different entry point into the same state.

### 7.5 Sticky behaviour

The existing sticky-header mixin reads `chrome.header.capabilities.sticky_safe`. When `false` (billboard), the mixin no-ops — the header scrolls off normally. Prevents an awkward two-line sticky header dominating the viewport on scroll. Document this in the Minimal/Centered mobile designs when we add them.

---

## 8. Non-goals

- **No per-page chrome.** Chrome is site-wide. A page-level override would conflict with the sticky behaviour + the sidebar navigation on long pages.
- **No custom variant upload.** Owners pick from curated lists. New variants require a brief + a component ship.
- **No brand-preset coupling.** Variants are layout-only — `BillboardHeader` doesn't own a colour; it inherits whatever `--color-ink` / `--color-ground` the club's active colour scheme resolves to. Starter-pack brief (future) will *recommend* a header + footer + brand combination, but the user can mix freely.
- **No mobile-only variant.** Each variant has both desktop + mobile treatments; we don't let clubs pick "classic on desktop, minimal on mobile." Keeps the decision tree small.
- **No a/b testing.** Owners pick; what visitors see is deterministic.

---

## 9. Acceptance criteria

- [ ] `GET /chrome-variants` returns the §3 shape with 4 headers + 4 footers, both defaults flagged.
- [ ] `PATCH /clubs/:id/chrome-variants` accepts partial bodies, validates slugs against the JS module, and returns `effective_*` slugs.
- [ ] Error codes in §4 return on the right rows.
- [ ] Owner/admin can call PATCH; committee/player get 403.
- [ ] `/public/clubs/:slug/site` payload includes a fully resolved `chrome` object with both defaults when the club has stored nulls.
- [ ] Nuxt revalidate webhook fires on PATCH with `reason: "settings.chrome_variants_updated"`.
- [ ] Changing variants doesn't affect `club_navigation` links (brief 25 data stays intact).

---

## 10. Priority

- **P0 ship-together** — §3 GET + §4 PATCH + §5 `/site` payload extension + §6 schema. One migration, two handlers, 20-line resolver on the public payload. FE components can ship behind a feature flag and flip on when backend's green.
- **P1** — `preview_image_url` population (§3). Easy to defer; CRM renders a JS preview in the meantime.
- **P2** — per-variant analytics (which variants get picked, which get abandoned after 1 session). Separate brief; out of scope here.

---

## 11. Open questions

1. **Capability boolean set.** Current list is prescriptive (`shows_today_game`, `shows_hours_table`, etc.). As we add variants the list grows. Alternative: a free-form `tags: string[]`. **Recommend** keep booleans for now — the CRM can key off them without a lookup. Reconsider if we hit 10+.
2. **Should the `/site` payload embed the variant's `height` fields at all?** The FE will render the component and get the real height from layout. Including it for display purposes in the CRM picker only, which could fetch `/chrome-variants` directly. **Recommend** keep in the payload so the Nuxt layout can pre-allocate space before hydration (avoids layout shift).
3. **Mixing the stored slug with a future "starter pack" bulk apply.** Starter-pack brief will POST a vibe slug that sets `chrome.header_variant` + `chrome.footer_variant` + a bunch of brand presets at once. Should the chrome endpoint stay atomic (one PATCH per changed field) or accept a starter-pack hint? **Recommend** keep this endpoint atomic; the starter-pack bulk endpoint lives in its own brief and internally fans out.
4. **Preview image hosting.** CDN URLs or inline SVGs baked into the JS module? **Recommend** CDN URLs added via a follow-up migration once the first real-site screenshots exist. Deferring is cheap.

---

## 12. Contact

Nev on `#torny-eng`. Paper source: `Torny — v2 Design`, board id `01KZX37F1CDTDNBY3S09EW61K4`. Every variant has a named artboard with inline-style CSS values pulled from the file's token set — exported `get_jsx` output is the fastest path to the Vue components.
