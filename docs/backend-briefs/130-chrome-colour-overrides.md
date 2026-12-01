# Brief 130 — Chrome colour overrides

> **STATUS — PROPOSED 2026-12-01.**
>
> Lets a club pick a background token for the header and/or footer
> independently of the rest of the colour scheme. Solves the "my scheme
> looks great except the footer should be dark" case without inventing
> a parallel colour system. Font colour auto-derives from the chosen
> background via relative-luminance contrast — no FE picker for text,
> no combinatorial design space to verify.
>
> **Scope is deliberately narrow:** two nullable columns, one handler
> extension, same three payload integrations as brief 129. Everything
> else (per-link colour, border-colour overrides, gradients) is out of
> scope and will stay out until a club asks.
>
> **Prereq:** brief 129 live (chrome variant layouts). Brief 37
> (`color_scheme`) live — the token→hex resolver reads from it.
>
> **Target stack:** TornyVenueStack — same as brief 129. The PATCH
> endpoint is the brief 129 endpoint extended, not a new route; the
> Lambda is already there.

---

## 1. The design decision

**Picker type: token, not freeform hex.** Tokens are the four scheme
colours the club already uses: `ink` / `ground` / `surface` / `accent`.
Picking by token means a palette-swap on the parent `color_scheme`
automatically repropagates to the chrome — the club doesn't end up with
a navy footer that fights against their new terracotta brand. A
freeform hex picker would let a club nail one specific colour but
guarantee more bad-looking combinations as the scheme evolves.

**Font colour is computed, not picked.** Given a background token, the
resolver picks either `ink` or `ground` as the text colour based on the
background's relative luminance. The FE never has to show a text-colour
picker; the designer isn't asked to verify 4×4 = 16 fg/bg combos per
chrome variant.

**Per-variant defaults replace an always-null baseline.** Brief 129 made
each chrome variant imply a design intent — billboard is dark-by-default,
minimal is transparent-by-default. Rather than force every club to set
`header_bg_token: "ink"` to get the billboard variant looking right, each
chrome variant declares a `default_background_token` the resolver uses
when the club's override is NULL. The CRM picker shows this default as
the "match variant" option so the model stays obvious.

---

## 2. Schema change

Two nullable columns on `clubs_data`, same pattern as brief 129.

```sql
ALTER TABLE clubs_data
    ADD COLUMN header_bg_token VARCHAR(16) NULL AFTER footer_variant,
    ADD COLUMN footer_bg_token VARCHAR(16) NULL AFTER header_bg_token;
```

Values validated against the four allowed tokens at write time; no
enum constraint so adding a token to the scheme (brief 37 follow-up)
doesn't require a migration round-trip.

**Blast radius:** additive. Existing rows get NULLs, which the resolver
maps to each variant's `default_background_token`.

---

## 3. `utils/chrome-variants.js` — add `default_background_token` to each variant

Each entry in `HEADER_VARIANTS` and `FOOTER_VARIANTS` grows one field:

```js
{
    slug: 'billboard',
    // …existing fields
    default_background_token: 'ink',   // billboard is dark-by-default
    default_text_token: 'ground',      // and light-text-by-default
}
```

Suggested defaults (final values signed off with product at build time;
these are the brief's pins):

| Variant | `default_background_token` | `default_text_token` |
|---|---|---|
| `classic` | `ground` | `ink` |
| `centered` | `ground` | `ink` |
| `minimal` | `ground` | `ink` |
| `billboard` | `ink` | `ground` |
| `columns` | `ink` | `ground` |
| `minimal` (footer) | `ground` | `ink` |
| `address` | `ground` | `ink` |
| `signup` | `surface` | `ink` |

These land in the same commit as the schema + handler changes.

---

## 4. Resolver — `resolveChromeColour(variantDefaults, override, scheme)`

Pure function, no DB. Lives in `utils/chrome-variants.js` so the public
payload resolver + settings endpoint + PATCH response share one
implementation.

```js
// variantDefaults = { default_background_token, default_text_token }
// override = 'ink' | 'ground' | 'surface' | 'accent' | null
// scheme = publicSchemeFor(club.color_scheme) — { ink, ground, surface, accent }
// Returns:
//   {
//     background_token: 'ink',
//     background_hex: '#121212',
//     text_token: 'ground',
//     text_hex: '#fdfdfd',
//     is_default: false,                  // true when override was null
//   }
```

Text-token selection rule:
- If the chrome variant declares a non-null `default_text_token` AND the
  caller didn't override the background, use the variant's declared
  text token.
- Otherwise, auto-pick: compute relative luminance of the background's
  hex. If < 0.5, text = `ground` (light). If ≥ 0.5, text = `ink` (dark).

This keeps the pin table in §3 as the *designed* pairings but gracefully
handles user overrides without a text picker.

---

## 5. `PATCH /clubs/:club_id/chrome-variants` — extend the brief 129 endpoint

Request accepts two new optional keys, same partial-patch semantics
(omit = untouched, null = reset to variant default):

```jsonc
{
  "header_variant": "billboard",
  "footer_variant": "columns",
  "header_bg_token": "accent",         // override: use the scheme's accent
  "footer_bg_token": null              // reset: use the variant's default (ink)
}
```

Validation:
- `header_bg_token` / `footer_bg_token` must be `null` or one of
  `['ink', 'ground', 'surface', 'accent']`.
- Otherwise `400 bad_bg_token` with a message naming the invalid value.

Response gains `header_colour_resolved` + `footer_colour_resolved`:

```jsonc
{
  "status": "success",
  "data": {
    "clubId": 5,
    "header_variant": "billboard",
    "footer_variant": "columns",
    "header_bg_token": "accent",
    "footer_bg_token": null,
    "header_variant_resolved": { /* unchanged §129 shape */ },
    "footer_variant_resolved": { /* unchanged §129 shape */ },
    "header_colour_resolved": {
      "background_token": "accent",
      "background_hex": "#c35a3f",
      "text_token": "ground",
      "text_hex": "#fdfdfd",
      "is_default": false
    },
    "footer_colour_resolved": {
      "background_token": "ink",
      "background_hex": "#121212",
      "text_token": "ground",
      "text_hex": "#fdfdfd",
      "is_default": true
    }
  }
}
```

Fires the same revalidate webhook with `reason:
"settings.chrome_colours_updated"` (or reuse `chrome_variants_updated`
— it already purges the whole site).

**No new endpoint.** The brief 129 PATCH route handles it. Means the CRM
has one save button for the whole Chrome card, not two.

---

## 6. Payload integrations

Same three payloads as brief 129 — the chrome object gains colour keys.

### 6.1 `/public/clubs/:slug/site`

```jsonc
"chrome": {
  "header": {
    "slug": "billboard",
    "height": { /* … */ },
    "capabilities": { /* … */ },
    "colour": {
      "background_token": "accent",
      "background_hex": "#c35a3f",
      "text_token": "ground",
      "text_hex": "#fdfdfd"
    }
  },
  "footer": { /* same shape */ }
}
```

Resolver is a two-arg wrap of §4's `resolveChromeColour`: takes the
resolved variant + the resolved scheme, returns the chrome colour block.

### 6.2 `/clubs/{id}/settings` — `brand` section

Add four fields next to the existing chrome keys:

```jsonc
"brand": {
  // …existing style + font + scheme keys unchanged
  "header_variant": "billboard",
  "header_variant_resolved": { /* …brief 129 */ },
  "header_bg_token": "accent",
  "header_colour_resolved": { /* §5 shape */ },
  "footer_variant": "columns",
  "footer_variant_resolved": { /* …brief 129 */ },
  "footer_bg_token": null,
  "footer_colour_resolved": { /* §5 shape */ }
}
```

### 6.3 `/clubs/{id}` compact payload

Same shape as `/site` under `chrome.header.colour` + `chrome.footer.colour`.

---

## 7. Errors

| Case | HTTP | `code` |
|---|---|---|
| Body contains unknown bg token | 400 | `bad_bg_token` |
| `header_bg_token` not string / null | 400 | `bad_json` |
| `footer_bg_token` not string / null | 400 | `bad_json` |
| Caller not owner/admin | 403 | `forbidden` |
| Club not found | 404 | `not_found` |
| Missing / invalid JWT | 401 | `unauthorized` |

Error shape matches brief 129 — no new error-handling patterns.

---

## 8. Frontend plan

CRM Settings → Brand grows two **token swatch pickers** below the
existing Chrome variant pickers, one per header/footer. Each shows four
swatches labelled with the scheme's current ink/ground/surface/accent
colour. A fifth "Match variant default (X)" tile shows the variant's
baked-in default and is the active pick when the club hasn't overridden.

No text-colour picker. No hex picker.

Autosave shares the brief 129 debounce — layout + colour changes
coalesce into one PATCH.

Public site: Nuxt layout reads `club.chrome.header.colour.background_hex`
+ `.text_hex` and sets CSS vars on the chrome component. Works even for
the existing `color_scheme` palette switch: because the overrides are
tokens, not hexes, the resolved values follow the scheme automatically.

---

## 9. Non-goals

- **No per-link colour.** Nav link colour follows `text_hex` with a
  CSS `color-mix` to accent. If a club wants mint-green links on a dark
  header, that's a separate brief.
- **No border / divider overrides.** Chrome borders stay driven by the
  active `style_preset`.
- **No gradient backgrounds.** Flat token backgrounds only.
- **No freeform hex escape hatch.** If a club needs a brand-specific
  colour, they put it on their `color_scheme` (brief 37). Chrome then
  inherits automatically.
- **No per-page chrome colour.** Chrome is site-wide, same as brief 129.

---

## 10. Acceptance criteria

- [ ] `PATCH /clubs/:id/chrome-variants` accepts partial bodies containing any subset of `header_variant` / `footer_variant` / `header_bg_token` / `footer_bg_token`. Omit = untouched; `null` = reset to variant default.
- [ ] Each chrome variant in `utils/chrome-variants.js` carries `default_background_token` + `default_text_token`.
- [ ] `resolveChromeColour` auto-picks text colour from background luminance when the user overrides the background but not the variant.
- [ ] Response includes `header_colour_resolved` + `footer_colour_resolved` with both token and hex.
- [ ] Bad token (`"magenta"`) → `400 bad_bg_token`.
- [ ] `/public/clubs/:slug/site`, `/clubs/{id}`, and `/clubs/{id}/settings` all carry the resolved colour block.
- [ ] Changing `color_scheme` (brief 37 endpoint) automatically updates the resolved hex on the next read — stored overrides are tokens, not hexes.
- [ ] Revalidate webhook fires on PATCH.

---

## 11. Priority

- **P0 ship-together** — §2 migration + §3 variant defaults + §4 resolver + §5 PATCH extension + §6 payload integration. One ship because the handler, utility, and three payload emitters all touch each other; splitting would leave the system in an inconsistent state.
- **P1** — nothing. If the CRM swatch picker takes longer than expected, the backend can ship first; the FE can read `/chrome-variants` to render the swatch labels until it lands.

---

## 12. Open questions — CLOSED

1. **Freeform hex vs token.** Token. See §1.
2. **Should text colour be a separate field?** No. Auto-derive from background via luminance; variant defaults pin the "designed" pairings.
3. **What tokens are valid?** `ink`, `ground`, `surface`, `accent`. These are the four scheme-provided tokens today; adding more requires a brief 37 follow-up.
4. **Per-variant defaults.** Yes — each chrome variant declares one. §3 table pins the initial values.
5. **Starter-pack bulk apply.** Brief 129 §11 Q3 answer stands: this endpoint stays atomic; the (future) starter-pack endpoint fans out multiple PATCHes internally.
6. **Change the revalidate reason or reuse?** Reuse `chrome_variants_updated` — same blast radius (full purge), no downstream code keys off the reason string.

---

## 13. Contact

Nev on `#torny-eng`. Design source stays on Paper (`Torny — v2 Design`,
board id `01KZX37F1CDTDNBY3S09EW61K4`) — add swatch-picker annotations
to the existing chrome-variant artboards rather than creating new ones.
