# Brief 159 — `GET /clubs/:id` missing theme fields → editor preview drift

**Feature:** add `club_theme`, `brand_palette`, and `custom_themes`
to the `GET /clubs/{club_id}` response. The CRM already PATCHes these
fields via `/brand-assets` (and the server echoes them on the PATCH
response), but a fresh page reload can't rehydrate them because the
only GET that returns the club record omits them.

**Status:** backend not started. Admin-visible symptom: the CRM
website editor's preview iframe shows the club's **legacy
`brand_primary`** colour (the pre-brief-153 single-hex column) even
when the admin has saved a Torny theme preset that resolves to a
different accent. Both the editor shell's own chrome AND the live
Nuxt site resolve the theme correctly — only the preview iframe
drifts, and only after a reload.

**Reproduction today**: Naenae BC (`clubs_data.id = 5`,
subdomain `naenae-bowling-club`).

| Source | `brand_primary` | `club_theme` | `brand_palette` |
|---|---|---|---|
| `GET /clubs/5` | `"#26DF66"` | **missing** | **missing** |
| `GET /public/clubs/naenae-bowling-club/site` | `"#26DF66"` | **missing** | **missing** |
| Live Nuxt site rendered CSS vars | `#F59E0B` (classic preset accent) | — | — |
| CRM editor preview rendered CSS vars | `#26DF66` (legacy) | — | — |

The live site falls through to the design-tokens `classic` preset
because `club_theme` is absent — the role-token `--accent` resolves
to amber. The CRM editor preview gets handed `brandPrimary = #26DF66`
via postMessage from `PreviewPane.vue` and the preview applicator
writes `--color-accent: #26DF66` on top. Role token `--accent`
without a theme bundle falls back through `tone.css` to the legacy
alias → the editor preview paints green.

**Related briefs:**
- brief 152 — `brand_palette` JSONB column + PATCH echo.
- brief 153 — `club_theme` JSONB column + PATCH echo.
- brief 154 — `custom_themes` JSONB column + PATCH echo.
- brief 136 — the existing `/clubs/:id` response shape that needs
  extending.

---

## 1. Why the drift exists

The CRM club store's `hydrateFull()` calls
`GET /clubs/{club_id}` on login + on every refresh of the Preview
button (see `apps/crm/src/stores/club.ts:119`). The hydrator already
reads `club_theme` + `brand_palette` + `custom_themes` from the
payload (both camelCase and snake_case variants supported — see
line 171-173). Today those reads land on `undefined` because the
endpoint doesn't emit them, so the store falls back to the
in-memory state from the last PATCH echo. After a hard reload
the state is lost and the preview drops back to the legacy
`brand_primary` single-colour.

Every other `brand-assets` PATCH-echoed field makes it back on the
GET. Themes are the odd ones out.

---

## 2. The fix

Include these three fields on the `GET /clubs/{club_id}` response:

```jsonc
{
    "status": "success",
    "data": {
        "id": 5,
        "slug": "naenae-bowling-club",
        "subdomain": "naenae-bowling-club",
        "name": "Naenae Bowling Club",
        "brand_primary": "#26DF66",     // already present
        // NEW — mirror the shape already echoed by PATCH /brand-assets
        "brand_palette": { "ground": null, "surface": null, "ink": null, "hairline": null, "fog": null },
        "club_theme":    { "preset": "classic", "overrides": {} },
        "custom_themes": [ … ]
    }
}
```

Shape rules (all already defined in the PATCH echo — reuse those
serializers):

- `brand_palette` — `{ ground, surface, ink, hairline, fog }` with
  any key null-or-missing for defaults. Unknown keys passed through
  for forward compat.
- `club_theme` — `{ preset, overrides, type_personality?, structure? }`
  per brief 153 + 154. `preset: null` when no theme set.
- `custom_themes` — JSON array of `{ slug, name, tokens, created_at }`.
  `null` or empty array when none saved.

If a club has never been touched since brief 153 landed, serve `null`
for `club_theme` and `[]` or `null` for `custom_themes` — the FE
already handles both shapes (same code paths used on the PATCH
echo).

### 2.1 Should the same fields land on `/public/clubs/:subdomain/site`?

Yes — the live Nuxt site's `PageRenderer` already reads
`site.value?.club.club_theme` (see
`apps/club-sites/components/PageRenderer.vue:147`). Today that path
is dead code because `/site` doesn't emit the field either. Adding
it to the public payload lets the live site resolve the theme
server-authoritatively instead of falling through to the `classic`
preset default on every pageview.

This is a smaller win than §2 (the live site's fallback at least
looks sensible — the editor preview's legacy-brand-only fallback
looks *wrong*) but it closes the drift end-to-end.

---

## 3. Verification

For any club with a saved theme:

- [ ] `GET /clubs/{id}` returns `club_theme`, `brand_palette`, and
      `custom_themes` keys with the current persisted state.
- [ ] A fresh page reload of the CRM website editor shows the same
      accent colour in the preview iframe as the live Nuxt site.
- [ ] Picking a new theme preset in Settings → Themes, saving, then
      reloading, still shows the new preset's accent in the preview.
- [ ] For clubs that have never saved a theme, all three fields are
      null (or `brand_palette` can be an all-null object shape — FE
      handles both).

For Naenae BC specifically after the fix:
- [ ] The CRM editor preview and the live site both render the same
      accent — whichever colour `club_theme` or legacy `brand_primary`
      resolves to under the brief 153 cascade (today, with no
      `club_theme` saved, both should land on amber `#F59E0B` via
      the classic preset fallback; the legacy `brand_primary`
      `#26DF66` is only honoured when no theme is active — but the
      preview currently ignores that rule).

---

## 4. Non-goals

- **No new fields.** Everything requested already exists in the
  schema from briefs 152 / 153 / 154.
- **No new endpoints.** Just extend the existing `GET /clubs/:id`
  response.
- **No FE change needed** once the backend lands — the hydrator and
  the postMessage path are already wired to read all three fields.
