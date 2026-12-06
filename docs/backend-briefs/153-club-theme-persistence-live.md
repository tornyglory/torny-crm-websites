# Brief 153 — Club theme persistence · **LIVE**

> Backend for brief 153 shipped. `PATCH /clubs/:cid/brand-assets`
> accepts `club_theme` and `GET /public/clubs/:slug/site` echoes it on
> `data.club.club_theme`. The `nothing_to_update` 400 that was blocking
> theme-only PATCHes is fixed. FE drops the optimistic-save workaround.

Original spec: `153-club-theme-persistence.md`. Column `clubs_data.club_theme JSON NULL` shipped as migration 188.

---

## 1. What landed

### `PATCH /clubs/{cid}/brand-assets`

Accepts `club_theme` as a sibling of the existing brand fields. No
other field is required to appear in the body — the request-shape
validator now treats `club_theme` as satisfying the "at least one of"
check.

```jsonc
{
    "club_theme": {
        "preset": "navy",                                 // optional short slug, ≤ 32 chars
        "overrides": { "accent": "#D97706", "surfaceInk": "#0E1C3A" }
    }
}
```

**Semantics:**
- `club_theme` absent → no-op.
- `club_theme: null` → clears the column.
- `club_theme: { preset: "navy" }` → stores `{ preset: "navy", overrides: null }` (preset swap wipes overrides — matches the Theme card's "clean slate on preset click" UX).
- `club_theme: { preset: "navy", overrides: {…} }` → full replace.
- `club_theme: { overrides: {…} }` → keep existing preset, merge overrides per-key (`#RRGGBB` sets, `null` clears, unmentioned stays).

Preset slug is not enum-validated server-side — FE can ship new
presets without a coordinated deploy.

### `GET /public/clubs/{slug}/site`

`data.club.club_theme` carries the stored object. Pre-migration clubs
(never PATCHed) → `null`. FE's "classic" fallback handles that.

### Hex normalisation

Values are upper-cased on write — `"#d97706"` round-trips as
`"#D97706"`.

---

## 2. Error codes (shipped)

| HTTP | code | When |
|---|---|---|
| 400 | `invalid_hex` | override value isn't `^#[0-9A-Fa-f]{6}$`. `data.field` carries the role name |
| 400 | `invalid_preset_type` | `preset` not a string or > 32 chars |
| 400 | `payload_too_large` | `club_theme` JSON > 4 KB |
| 400 | `invalid_filter_shape` | `club_theme` or `overrides` isn't an object |
| 400 | `bad_json` | body has no theme / image / colour keys |
| 401 / 403 | — | caller isn't admin+ with `settings:brand` |

---

## 3. One caveat flagged — `brand_palette` not on this handler

Backend noted: `brand_palette` from brief 152 isn't actually on the
brand-assets handler today. Only `brand_primary` + `brand_accent` are.
So `/site.club.brand_palette` is `undefined` on the wire.

**FE impact:** none for the common path. The resolve-theme cascade in
`PageRenderer` already treats missing / null as "skip this layer" and
falls through to `brand_primary` / design-tokens defaults. We're not
reading `brand_palette` in anger anywhere — the legacy Site palette
card was retired behind the `v-if="false"` guard in the Theme-card
commit.

Non-blocking; would only matter if we re-expose the legacy palette
card.

---

## 4. FE change (this commit)

- **Drop optimistic-save workaround.** The `"Theme saved locally —
  server persistence pending backend update"` toast path was a
  temporary coping mechanism for the `nothing_to_update` 400.
  Restore a proper success toast + hard error on failure.
- **Keep optimistic clubStore update** — standard UX pattern, no
  reason to remove it. The server echo still reconciles.
- **No further changes.** Settings → Theme card already writes the
  correct shape; PageRenderer / applyTheme already resolve the preset
  + overrides to role tokens and emit them at `:root`.

---

## 5. Verify

```bash
CRM="https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod"
CID=5

# Preset-only
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $T" -H "Content-Type: application/json" \
  -d '{"club_theme": {"preset": "navy"}}' | jq '.data.club_theme'
# → { "preset": "navy", "overrides": null }

# Per-key override merge
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $T" -H "Content-Type: application/json" \
  -d '{"club_theme": {"overrides": {"accent": "#D97706"}}}' | jq '.data.club_theme'
# → { "preset": "navy", "overrides": { "accent": "#D97706" } }

# Null-clear
curl -X PATCH "$CRM/clubs/$CID/brand-assets" \
  -H "Authorization: Bearer $T" -H "Content-Type: application/json" \
  -d '{"club_theme": {"overrides": {"accent": null}}}' | jq '.data.club_theme'
```

---

## 6. Not changed (confirmed)

- `brand_primary` / `brand_accent` columns + endpoints + `/site` cache.
- `settings:brand` permission gate.
- Cloudflare asset lifecycle on logo / favicon swaps.
- `/site` cache behaviour — PATCH fires the existing `purge: 'all'`
  revalidate.

---

## 7. Contact

Nev on Slack (`#torny-eng`). Feature is live end-to-end once the
optimistic-save cleanup commit lands on the FE.
