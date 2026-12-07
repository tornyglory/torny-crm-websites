# Brief 154 — Theme personality tokens + named custom themes

**Feature:** extend `club_theme` (brief 153) with two new sub-objects
for layout/type personality, and add a sibling column `custom_themes`
for admin-saved named theme bundles that appear in the preset grid
alongside Torny presets.

**Status:** backend not started. FE Settings → **Themes** tab shipped
with tile-picker UI for all four new tokens and a "Save as custom
theme" card. Local state only — reloads lose the values until this
brief lands.

**Related briefs:**
- brief 153 — `club_theme` JSONB persistence (canonical base). This
  brief extends that object; no fields are renamed or removed.

---

## 1. Why

Brief 153 shipped colour theming. Colour alone makes clubs look
*recoloured*, not *redesigned*. The new tokens are:

- **Type personality** — type scale + heading case. Biggest single
  lever for visual identity; swapping a site from standard to display
  scale makes it feel like a different product.
- **Structure** — section density + card direction. Structural tokens
  that let a theme change *how* content lays out, not just *what
  colour* it is.
- **Custom themes** — admins save their current token bundle under a
  name. It appears in the preset grid next to Torny's Classic / Navy /
  etc. Lets us ship design presets slowly over time while clubs keep
  control of their own saved look.

---

## 2. Proposed shape

### 2.1 `club_theme` — additive fields

Same JSONB column from brief 153. Add two optional sub-objects:

```jsonc
{
    "preset":    "navy",                                      // existing — brief 153
    "overrides": { "accent": "#D97706" },                     // existing — brief 153

    // NEW — brief 154
    "type_personality": {
        "scale": "display",                                   // "compact" | "standard" | "display" | null
        "case":  "upper"                                      // "sentence" | "upper" | null
    },
    "structure": {
        "density":        "airy",                             // "tight" | "standard" | "airy" | null
        "card_direction": "row"                               // "column" | "row" | null
    }
}
```

Null = inherit from preset / FE default. Both sub-objects are optional
— a null or absent sub-object means "no overrides at this layer".

Validation:
- Each enum field: validate against its whitelist OR accept null.
  Unknown values → `invalid_enum_value` (§3.3).
- `type_personality` + `structure` are open objects — unknown keys
  pass through silently (forward compat).

### 2.2 `custom_themes` — new JSONB column

```sql
ALTER TABLE clubs_data ADD COLUMN custom_themes JSONB NULL;
```

Value shape — a JSON array of saved theme bundles:

```jsonc
{
    "custom_themes": [
        {
            "slug":       "our-1945-classic",                  // FE-generated kebab-case from name
            "name":       "Our 1945 Classic",                  // display label shown in CRM preset grid
            "tokens": {
                // Snapshot of the full club_theme at save time —
                // same keys as §2.1. Preset refers to a TORNY preset
                // slug (classic/navy/etc), NOT another custom slug.
                "preset":           "classic",
                "overrides":        { "accent": "#8B1A1A" },
                "type_personality": { "scale": "display", "case": "upper" },
                "structure":        { "density": "airy", "card_direction": "column" }
            },
            "created_at": "2026-12-07T05:14:00Z"
        }
    ]
}
```

Null or missing = club has saved zero custom themes.

Validation:
- Array of ≤ 24 entries (sanity cap — admin UI won't ship a "delete
  all" bulk control, 24 is well above any realistic club's needs).
- `slug` matches `^[a-z0-9]+(?:-[a-z0-9]+)*$`, max 48 chars.
- `name` is a non-empty string, max 60 chars.
- `tokens` shape matches §2.1 validation rules.
- `created_at` ISO 8601 timestamp — server MAY stamp this on save
  rather than trusting the client.

### 2.3 Activating a custom theme

Admin picks a custom theme from the CRM preset grid → FE writes:

```jsonc
{
    "club_theme": {
        "preset": "our-1945-classic",   // ← matches a custom_themes[].slug
        "overrides": null,
        "type_personality": null,
        "structure": null
    }
}
```

The `preset` field accepts EITHER a Torny preset slug OR a
`custom_themes[].slug` on the same club. Server doesn't need to
cross-check — FE guarantees custom slugs don't collide with Torny
preset slugs (FE owns both lists). Backend just stores + echoes.

---

## 3. Endpoints

### 3.1 `PATCH /clubs/{cid}/brand-assets`

Extend §3.1 from brief 153 to accept `club_theme.type_personality`,
`club_theme.structure`, and the top-level `custom_themes` array.

**Partial semantics for the new sub-objects:**

```jsonc
// Set just the scale (preserves other type_personality keys)
{ "club_theme": { "type_personality": { "scale": "display" } } }

// Clear structure overrides, keep type_personality untouched
{ "club_theme": { "structure": null } }

// Nested null on a specific key = reset that one, keep siblings
{ "club_theme": { "type_personality": { "case": null } } }
```

Merge rules for `type_personality` and `structure` mirror the
brief-153 rule for `overrides`:
- Absent sub-object → leave unchanged.
- Sub-object = null → clear the whole sub-object.
- Sub-object present with keys → **shallow merge** with existing
  values. A key explicitly set to null resets that key only.

**Custom themes PATCH shape** (full-array replace):

```jsonc
{
    "custom_themes": [
        { "slug": "warm-gold", "name": "Warm gold", "tokens": { … } },
        { "slug": "our-1945-classic", "name": "Our 1945 Classic", "tokens": { … } }
    ]
}
```

FE sends the whole array on every save — simpler than per-item
POST/DELETE endpoints, and the array is small (≤ 24 entries). Server
replaces wholesale.

- `custom_themes: null` → clear the list.
- `custom_themes` absent → leave unchanged.
- Duplicate slugs in the array → 400 `duplicate_custom_theme_slug`.

Admin+ only. Same gate as brief 153.

### 3.2 `GET /public/clubs/{subdomain}/site`

Add to `site.club`:

```jsonc
{
    "club": {
        "club_theme": {
            "preset":           "our-1945-classic",
            "overrides":        null,
            "type_personality": { "scale": "display", "case": "upper" },
            "structure":        { "density": "airy", "card_direction": "column" }
        },
        "custom_themes": [
            { "slug": "our-1945-classic", "name": "Our 1945 Classic", "tokens": { … } }
        ]
    }
}
```

Why ship `custom_themes` on the public `/site` payload at all? So
PageRenderer can resolve a custom-slug `preset` → the saved token
bundle without an extra round-trip. If `preset` doesn't match a Torny
slug, PageRenderer looks it up in `custom_themes` and renders from
that bundle.

Null / missing `custom_themes` on the public response = none saved.

### 3.3 Error codes

New additions to the brief-153 table:

| HTTP | code | When |
|---|---|---|
| 400 | `invalid_enum_value`              | A `type_personality` / `structure` key was given a value outside its whitelist. |
| 400 | `invalid_custom_theme_slug`       | Slug fails the regex or exceeds 48 chars. |
| 400 | `custom_theme_name_required`      | Empty / whitespace-only name. |
| 400 | `duplicate_custom_theme_slug`     | Array contains ≥ 2 entries with the same slug. |
| 400 | `too_many_custom_themes`          | Array exceeds 24 entries. |

---

## 4. Blocks need to consume the new tokens

Separate FE work tracked here as context — not backend work.

The new `type_personality` and `structure` tokens only *mean*
something if blocks respect them. PageRenderer will emit:

```css
:root {
  --type-scale: …;        /* consumed by heading classes via clamp() */
  --heading-case: …;      /* text-transform on display headings */
  --section-density: …;   /* padding scale factor on block containers */
  --card-direction: …;    /* flex-direction on card components */
}
```

Blocks sweep lands after this brief in a separate FE PR — some blocks
will need their hardcoded `padding` / `flex-direction` replaced with
`var(--section-density)` / `var(--card-direction)` references.
Backend doesn't need to care about this; it's render-side only.

---

## 5. Verification

```bash
CRM="…"; TOKEN="…"; CID=5

# 1. Set type_personality
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"club_theme": {"type_personality": {"scale": "display", "case": "upper"}}}' \
  | jq '.club_theme.type_personality'
# → { "scale": "display", "case": "upper" }

# 2. Shallow-merge: update one key, keep siblings
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"club_theme": {"type_personality": {"case": "sentence"}}}' \
  | jq '.club_theme.type_personality'
# → { "scale": "display", "case": "sentence" }  ← scale preserved

# 3. Clear a single key with null
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"club_theme": {"type_personality": {"scale": null}}}' \
  | jq '.club_theme.type_personality'
# → { "scale": null, "case": "sentence" }

# 4. Save a custom theme bundle
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{
    "custom_themes": [
      {
        "slug": "our-1945-classic",
        "name": "Our 1945 Classic",
        "tokens": {
          "preset": "classic",
          "overrides": {"accent": "#8B1A1A"},
          "type_personality": {"scale": "display", "case": "upper"},
          "structure": {"density": "airy", "card_direction": "column"}
        }
      }
    ]
  }' | jq '.custom_themes[0].slug'
# → "our-1945-classic"

# 5. Activate the custom theme
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"club_theme": {"preset": "our-1945-classic", "overrides": null}}' \
  | jq '.club_theme.preset'
# → "our-1945-classic"

# 6. Bad enum rejected
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"club_theme": {"structure": {"density": "cramped"}}}' \
  | jq '.code'
# → "invalid_enum_value"

# 7. Duplicate custom slugs rejected
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"custom_themes": [{"slug":"x","name":"X","tokens":{}}, {"slug":"x","name":"Y","tokens":{}}]}' \
  | jq '.code'
# → "duplicate_custom_theme_slug"

# 8. Public /site echoes both
curl -s "$CRM/public/clubs/<subdomain>/site" \
  | jq '{ theme: .data.club.club_theme, customs: .data.club.custom_themes }'
# → both objects present
```

Pass criteria:
- ✓ `type_personality` + `structure` persist with shallow-merge
  semantics matching brief 153's `overrides` behaviour.
- ✓ `custom_themes` array round-trips through PATCH + GET.
- ✓ `preset` accepts a custom slug and echoes it unchanged.
- ✓ All five new error codes fire on their respective bad inputs.
- ✓ `/site` includes both `club_theme` (expanded) and `custom_themes`.
- ✓ Brief 153 behaviour unchanged — `preset` + `overrides` keep
  working exactly as before.

---

## 6. Non-goals

- Enforcing that `preset` matches either a Torny preset or a
  `custom_themes[].slug` on the same club. FE owns the resolution —
  server stores whatever string is sent.
- Versioning the `tokens` snapshot inside a custom theme. If we ever
  rename a role token (unlikely), FE will migrate stored custom
  themes on read.
- Per-item POST/DELETE endpoints for `custom_themes`. The array is
  small; wholesale replace is simpler and the CRM already serialises
  the full array on every save.
- Validating contrast or accessibility of saved custom themes.
- Server-side migration of brief-153 data. No columns are renamed or
  removed; all additions are nullable.

---

## 7. Contact

Nev on Slack (`#torny-eng`). Same column + endpoint shape as brief
153 — can ship the two changes in one PR (both touch the same JSONB
column + the new `custom_themes` column).
