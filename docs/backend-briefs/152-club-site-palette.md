# Brief 152 — Club site palette (full theming, not just accent)

**Feature:** persist a per-club **site palette** — five neutral tokens
(`ground`, `surface`, `ink`, `hairline`, `fog`) alongside the existing
`brand_primary` and `brand_accent`. Lets clubs theme their entire public
site + every block without the FE touching individual block CSS.

**Status:** backend not started. FE is **already shipped** with
graceful degradation (commit `e703e74`) — the "Site palette" card is
live in Settings → Brand, PageRenderer writes any received
`brand_palette` to `:root` CSS variables, and blocks respect the
cascade. On pre-migration backends the admin can pick + apply presets
locally but the PATCH response doesn't echo `brand_palette` so the
override is lost on reload. Once this brief lands, the save round-trips
and persists.

**Related briefs:**
- brief 81 — the original `brand_primary` / `brand_accent` override.
- brief 83 — validator relaxation for colour-only PATCH on
  `/brand-assets`.
- brief 150 live — latest `/site` payload shape the FE reads from.

---

## 1. Why

New clubs onboarding want their site to feel like their club, not
"another Torny site". The two-colour model (primary + accent) covers
the splash-of-colour accents but every block still renders on a white
page with pure-black panels. A club picking "navy + gold" today sees
their accent dots turn gold but the dark panels stay `#0A0A0B`.

The elegant fix: because every block already uses semantic design
tokens (`var(--color-ink)`, `var(--color-ground)`, `var(--color-surface)`,
`var(--color-hairline)`, `var(--color-fog)` — see
`packages/design-tokens/src/tokens.css`), overriding those tokens at
the tenant root on the public site cascades to every block for free.
No block CSS changes needed.

Scope of this brief: persist the palette + expose it on `/site`. FE
handles the cascade.

---

## 2. Proposed shape

Two options — backend's pick. Both cover the same payload; difference
is schema style.

### 2a) JSONB column (my preference)

Add one column:

```sql
ALTER TABLE clubs_data ADD COLUMN brand_palette JSONB NULL;
```

Value shape:

```jsonc
{
    "ground":   "#FFFFFF",    // Page / card bg
    "surface":  "#F5F5F2",    // Subtle panel / chip bg
    "ink":      "#0A0A0B",    // Primary text + "dark panel" bg
    "hairline": "#E7E7E1",    // Borders
    "fog":      "#6B6B72"     // Secondary text
}
```

Any key may be absent / null → falls through to the design-tokens
default on the FE. Unknown keys passed through as-is (forward compat
when we add more tokens later, e.g. a `--color-ink-soft` or font
override).

Validation: each value, when present, matches `^#[0-9A-Fa-f]{6}$`. Same
regex as `brand_primary` / `brand_accent` today.

### 2b) Individual columns

Alternative if you'd rather avoid JSONB:

```sql
ALTER TABLE clubs_data
  ADD COLUMN brand_ground   CHAR(7) NULL,
  ADD COLUMN brand_surface  CHAR(7) NULL,
  ADD COLUMN brand_ink      CHAR(7) NULL,
  ADD COLUMN brand_hairline CHAR(7) NULL,
  ADD COLUMN brand_fog      CHAR(7) NULL;
```

Same semantics, 5 columns instead of 1 JSONB. Slightly more verbose on
PATCH but no JSON parsing. Both work for the FE as long as the
response shape is consistent.

---

## 3. Endpoints

### 3.1 `PATCH /clubs/{cid}/brand-assets`

Accept the palette alongside the existing fields. With shape 2a:

```jsonc
// Request
{
    "brand_palette": {
        "ground": "#FFFFFF",
        "surface": "#F5F5F2",
        "ink": "#0E1C3A",      // navy-tinted ink
        "hairline": "#E7E7E1",
        "fog": "#4C5878"
    }
}
```

With shape 2b, the keys become top-level: `brand_ground`,
`brand_surface`, etc. Partial updates — any key absent means "leave
unchanged". Explicit `null` means "reset to default".

Response echoes the full palette (even defaulted fields, as null) so
the FE can mirror into the clubStore without a GET round-trip. Same
pattern `brand_primary` / `brand_accent` already use.

Admin+ only, same as brand_primary today.

### 3.2 `GET /public/clubs/{subdomain}/site`

Add the palette to `site.club`:

```jsonc
{
    "status": "success",
    "data": {
        "club": {
            "id": 42,
            "slug": "naenae-bowling-club",
            "name": "Naenae Bowling Club",
            "brand_primary": "#2563EB",
            "brand_accent": "#16A34A",
            "brand_palette": {
                "ground": null,
                "surface": null,
                "ink": "#0E1C3A",
                "hairline": null,
                "fog": "#4C5878"
            }
        },
        …
    }
}
```

Null keys OK on read — FE treats null the same as absent (fall back
to design-tokens default). Both are fine; the key being present is
just a marker that the server knows about the palette.

### 3.3 Error codes

Same validator as brand_primary today. Extend:

| HTTP | code | When |
|---|---|---|
| 400 | `invalid_hex` | a palette value isn't `^#[0-9A-Fa-f]{6}$` |
| 400 | `unknown_palette_key` | *(optional — see §4)* value shape contains a key not in the known set |
| 400 | `payload_too_large` | palette JSON exceeds 2KB (sanity cap) |

---

## 4. Forward compat — unknown palette keys

Preference: **accept unknown keys silently, store them, echo them
back**. The FE might add `--color-accent-strong` or
`--color-fog-strong` as future design-token refinements; shipping a
backend validator that rejects unknown keys means every new token
requires a coordinated deploy. Known-key strictness buys little and
costs a lot.

If strict validation is preferred, the error code `unknown_palette_key`
in §3.3 covers it. Let me know which way you'd like it; the FE will
avoid sending unknown keys from v1 either way.

---

## 5. Not changing

- `brand_primary` / `brand_accent` — stay as sibling columns. They
  model "splash of colour" (dots, borders, button fills), distinct
  from the neutral palette. FE applies `brand_primary` as `--brand`
  independently.
- `image_style` / `logo_url` / `favicon_url` — unchanged.
- Validator relaxation from brief 83 already lets a colour-only PATCH
  pass, so palette-only payloads work out of the box.

---

## 6. Verification

```bash
CRM="…"; TOKEN="…"; CID=5

# 1. Set a navy-ish palette
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"brand_palette": {"ink":"#0E1C3A","fog":"#4C5878"}}' \
  | jq '.brand_palette'
# → { "ground": null, "surface": null, "ink": "#0E1C3A", "hairline": null, "fog": "#4C5878" }

# 2. Read back via /site
curl -s "$CRM/public/clubs/naenae-bowling-club/site" \
  | jq '.data.club.brand_palette'
# → same object

# 3. Reset ink
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"brand_palette": {"ink": null}}' \
  | jq '.brand_palette.ink'
# → null

# 4. Bad hex rejected
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"brand_palette": {"ink": "red"}}' \
  | jq '.code'
# → "invalid_hex"
```

Pass criteria:

- ✓ Palette persists per-club.
- ✓ Partial updates leave untouched keys alone; explicit `null` resets.
- ✓ Bad hex rejected with a clear code.
- ✓ `/site` includes the palette on `club`.
- ✓ Existing `brand_primary` / `brand_accent` behaviour unchanged.

---

## 7. FE already shipped (commit `e703e74`)

For context — no action needed from backend, flagging what to expect
on the wire:

- `clubStore.brandPalette` + `BlockContext.palette` carry the palette.
- `apps/club-sites/components/PageRenderer.vue` writes any non-null
  key as a `--color-<key>` CSS variable on the `.page-blocks` wrapper.
  Null keys are **not emitted** so the design-tokens default wins.
- `apps/crm/src/components/WebsiteSettingsPanel.vue` → Settings →
  Brand has the new "Site palette" card: 6 presets (Ink / Navy /
  Forest / Burgundy / Graphite / Sand), live preview tile, per-token
  hex pickers with reset buttons, global reset-all.
- CRM editor iframe preview (`apps/crm/src/preview/applyTheme.ts`)
  applies the same palette via `postMessage` so authors see their
  palette in-canvas without publishing.

Zero per-block CSS changes required — every existing block already
uses design tokens via `var(--color-ink, fallback)` etc., so the
cascade themes all 35+ blocks automatically.

**What FE needs from the PATCH response:** the `brand_palette` key
echoed in the response body. Shape 2a → the full object. Shape 2b →
the five `brand_*` top-level keys. Either works; just needs to match
how the server stores it so the round-trip persists cleanly.

---

## 8. Contact

Nev on Slack (`#torny-eng`). Happy to pair on the JSONB vs columns
decision — would rather defer to whichever is faster for you to ship.
