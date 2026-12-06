# Brief 153 — Club theme persistence (role-token themeing)

**Feature:** persist a per-club `club_theme` = `{ preset: string,
overrides: Record<RoleToken, hex> }` on the club record. Supersedes
briefs 81 / 152 as the canonical theme storage; those fields stay as
legacy columns for existing clubs.

**Status:** backend not started. FE already shipped (commit `dcd361c`):
role tokens live in `@torny/design-tokens`, six preset palettes
defined (Classic / Navy / Forest / Burgundy / Sand / Graphite),
PageRenderer resolves + emits role CSS vars at `.page-blocks`, CRM
editor preview mirrors the same via `applyTheme`, Settings → Brand
has a unified "Theme" card that writes the whole thing via
`PATCH /brand-assets`. Admin can save locally today but the value
isn't echoed by the server so reloads lose it.

**Related briefs:**
- brief 81 — `brand_primary` / `brand_accent` (legacy, kept).
- brief 152 — `brand_palette` (legacy, kept).
- brief 83 — validator relaxation on `/brand-assets` colour-only PATCH.

---

## 1. Why

The old Brand colour + Site palette cards asked clubs to think in
abstractions (ink, ground, accent) that didn't map to what they see on
their site. The new model asks ONE question — "which preset?" — and
clubs theme in 10 seconds. Advanced users unlock per-role overrides.

Backend just needs to persist the two-part theme object.

---

## 2. Proposed shape

Single JSONB column:

```sql
ALTER TABLE clubs_data ADD COLUMN club_theme JSONB NULL;
```

Value shape:

```jsonc
{
    "preset":    "navy",                                      // slug of a FE preset (classic | navy | forest | burgundy | sand | graphite)
    "overrides": {                                            // optional, per-role hex overrides
        "accent":       "#D97706",
        "surfaceInk":   "#0E1C3A"
        // other roles inherit from the preset
    }
}
```

Validation:
- `preset` is a short string (≤ 32 chars). **Not** enum-validated on
  the backend — the FE owns the list of preset slugs and may add new
  ones (Ocean, Sunset, …) without a coordinated deploy. Server just
  stores + echoes.
- `overrides` values that are non-null strings → must match
  `^#[0-9A-Fa-f]{6}$`. Null = reset that role.
- Unknown override keys pass through silently (forward compat for
  future role tokens).

---

## 3. Endpoints

### 3.1 `PATCH /clubs/{cid}/brand-assets`

**Important** — the current request-shape validator rejects PATCH
bodies that don't contain at least one of
`logo_url / favicon_url / image_style / brand_primary / brand_accent /
brand_palette`. That whitelist needs to grow to include `club_theme`
so a theme-only PATCH passes the shape check. Observed error on the
wire today:

```json
{
  "status": "error",
  "code": "nothing_to_update",
  "message": "at least one of logo_url, favicon_url, image_style, brand_primary, brand_accent, brand_palette required"
}
```

FE sends `{ club_theme: {...} }` with no other fields; validator
currently 400s before the handler runs.

Accept `club_theme` alongside existing fields:

```jsonc
{
    "club_theme": {
        "preset": "navy",
        "overrides": { "accent": "#D97706" }
    }
}
```

Partial semantics:
- `club_theme` absent → leave unchanged.
- `club_theme: null` → reset to null (FE falls back to "classic").
- `club_theme: { preset: "navy" }` without `overrides` → store
  `{ preset: "navy", overrides: null }`. The intent of a preset swap
  is a clean slate.
- `club_theme: { overrides: { accent: null } }` without `preset` →
  merge: keep existing preset, update overrides.

Response echoes the full `club_theme` object (even defaulted fields
as null) same as `brand_palette` does.

Admin+ only. Same gate as `brand_primary`.

### 3.2 `GET /public/clubs/{subdomain}/site`

Add to `site.club`:

```jsonc
{
    "club": {
        "id": 42,
        "brand_primary": "#2563EB",
        "brand_accent":  "#16A34A",
        "brand_palette": { … },
        "club_theme":    {
            "preset": "navy",
            "overrides": { "accent": "#D97706" }
        }
    }
}
```

Null or missing = pre-migration club. FE falls back to the "classic"
preset.

### 3.3 Error codes

| HTTP | code | When |
|---|---|---|
| 400 | `invalid_hex` | overrides value isn't `^#[0-9A-Fa-f]{6}$` |
| 400 | `invalid_preset_type` | `preset` isn't a string |
| 400 | `payload_too_large` | theme JSON exceeds 4KB (sanity cap) |

---

## 4. Legacy coexistence

Three colour-related columns now on the clubs_data record:

1. `brand_primary` / `brand_accent` (brief 81) — kept. FE still writes
   them from the legacy Brand card IF a club has one set
   historically. New admins touch `club_theme` instead.
2. `brand_palette` (brief 152) — kept. Legacy clubs with one saved
   keep rendering until they switch to the Theme card.
3. `club_theme` (brief 153) — new. Canonical going forward.

**Render-time priority on the FE (reference):**
1. `club_theme` preset tokens
2. `club_theme.overrides` on top
3. Legacy `brand_palette` fills any role still unset
4. Legacy `brand_primary` → `accent` fallback
5. Design-tokens defaults

Backend doesn't need to care about the priority — just stores + echoes
all three.

---

## 5. Verification

```bash
CRM="…"; TOKEN="…"; CID=5

# 1. Set a preset
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"club_theme": {"preset": "navy"}}' \
  | jq '.club_theme'
# → { "preset": "navy", "overrides": null }

# 2. Add an override
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"club_theme": {"overrides": {"accent": "#D97706"}}}' \
  | jq '.club_theme'
# → { "preset": "navy", "overrides": { "accent": "#D97706" } }

# 3. Swap preset — should wipe overrides per §3.1 merge rules
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"club_theme": {"preset": "forest", "overrides": null}}' \
  | jq '.club_theme'
# → { "preset": "forest", "overrides": null }

# 4. Bad hex rejected
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"club_theme": {"overrides": {"accent": "red"}}}' \
  | jq '.code'
# → "invalid_hex"

# 5. Read back via /site
curl -s "$CRM/public/clubs/<subdomain>/site" \
  | jq '.data.club.club_theme'
# → same object
```

Pass criteria:
- ✓ `club_theme` persists per-club with partial update semantics.
- ✓ Preset swap with `overrides: null` wipes overrides atomically.
- ✓ Per-role override merge preserves other roles.
- ✓ Bad hex rejected with `invalid_hex`.
- ✓ `/site` includes `club_theme` on `club`.
- ✓ Legacy `brand_primary` / `brand_accent` / `brand_palette`
  behaviour unchanged.

---

## 6. Non-goals

- Validating that `preset` is one of a known set. FE owns the list.
- Enforcing accessibility (contrast) on the server. FE flags
  low-contrast combos with an inline warning but doesn't block saves —
  an admin overriding to a weird palette is their choice.
- Migrating existing `brand_primary` / `brand_palette` values into
  `club_theme` server-side. FE handles the priority cascade; no data
  move needed.

---

## 7. Contact

Nev on Slack (`#torny-eng`). Same column + endpoint shape as
brief 152 — can roll with that PR if it hasn't landed yet.
