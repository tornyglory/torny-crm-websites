# Brief 136 — `PATCH /clubs/{id}/profile` for post-onboarding edits

**Status:** proposed. Finishes the "Settings → Club & brand" wire-up that's been a UI stub since brief 99.

**Feature:** a single dedicated PATCH endpoint for the canonical club identity + contact fields that the public `/site` payload reads. The CRM's Settings → Club & brand card has had the inputs since brief 99, but the Save button has been a `toast.success('Club profile saved.')` stub this whole time. Today the inputs bind to `onboarding.data.*` and the only write path is `/clubs/{id}/onboarding`, which updates the wizard staging table — not the canonical columns that get served to the public site.

Confirmed live today: user updates `PUBLIC EMAIL = manager@naenaebowls.nz` in the CRM, clicks Save. Server-side `/public/clubs/naenae-bowling-club/site` still returns `"email": "admin@naenaebowls.nz"`. Edits land nowhere.

**Prereq:** none. The columns already exist in `clubs_data` — this brief just adds the write endpoint.

**Related briefs:**
- Brief 11 — onboarding wizard. `/clubs/{id}/onboarding` PATCH remains the write path during onboarding; this brief's endpoint is purely for post-completion edits.
- Brief 24 — brand assets (`/clubs/{id}/brand-assets`). Same shape as this brief — targeted PATCH, dedicated revalidate reason.
- Brief 115 — footer config. Sibling of this brief — each per-club settings slice gets its own PATCH so the revalidate hook can be specific.
- Brief 100 — analytics. Confirmed the "CRUD-on-VenueStack + revalidate" pattern this brief should follow.

---

## 1. Base URL + auth

Backend owner chooses whichever stack has headroom — `VENUE_BASE` has it, `CRM_BASE` is at the CFN 500-resource cap (noted in brief 100 preamble). Same JWT either way.

**Auth:** role `admin+` **and** permission `settings:profile` (or whichever existing permission bundle `admin`/`owner` already carry for club-identity edits — `settings:write` if that lands first; otherwise the `settings:integrations` precedent from brief 100 is fine). Committee without the permission → `403 forbidden_permission` with `required` echoed back, matching brief 100's shape.

---

## 2. `PATCH /clubs/{club_id}/profile`

Partial-patch semantics (same as brief 100 §3):

- **Field absent** → no-op.
- **Field present, `null`** → clear the column.
- **Field present, non-null** → set.

### 2.1 Request body

All fields optional. Ship these in P0 — these are what the Settings → Club & brand card already exposes and what the public `/site` payload reads:

```jsonc
{
    // Identity
    "name":                "Naenae Bowling Club",
    "tagline":             "Come and experience the difference!",
    "short_description":   "The Naenae Bowling Club is a premier …",
    "year_founded":        1945,
    "legal_name":          "Naenae Bowling Club Incorporated",
    "incorporation_number": "123456",
    "time_zone":           "Pacific/Auckland",

    // Public contact (what the /site payload returns as `contact.{email,phone,address,google_maps_url}`)
    "email":            "manager@naenaebowls.nz",
    "phone":            "04 567 5823",
    "address":          "25 Vogel Street, Naenae, Lower Hutt 5011",
    "google_maps_url":  null
}
```

Fields NOT in scope for this brief (they have their own endpoints already):
- `logo_url` / `favicon_url` / `accent_colour` — brief 24 `/brand-assets`.
- `subdomain` — brief 98.
- `email_handle` — brief 121.
- `ga4_measurement_id` / `gtm_container_id` / `cookie_banner` — brief 100.
- `onboarding.*` wizard data — brief 11 `/onboarding`.

### 2.2 Validation

| Field | Rule |
|---|---|
| `name` | string, 1..120 chars |
| `tagline` | string, 0..160 chars, null allowed |
| `short_description` | string, 0..4096 chars, null allowed |
| `year_founded` | int, 1800..current+1, null allowed |
| `legal_name` | string, 0..240 chars, null allowed |
| `incorporation_number` | string, 0..64 chars, null allowed |
| `time_zone` | string, must be a valid IANA tz identifier (`Pacific/Auckland`, `Australia/Sydney`, etc.), null allowed |
| `email` | string, must match `^[^@\s]+@[^@\s]+\.[^@\s]+$`, null allowed to clear |
| `phone` | string, 0..40 chars, null allowed. No format regex — clubs in NZ / AU / UK / US have very different conventions. |
| `address` | string, 0..300 chars, null allowed |
| `google_maps_url` | string, must start with `https://`, null allowed. Length cap 2048. |

Validation errors return `422` with typed `code`:

- `name_invalid`, `name_too_long`
- `tagline_too_long`
- `short_description_too_long`
- `year_founded_out_of_range`
- `legal_name_too_long`
- `incorporation_number_too_long`
- `time_zone_invalid`
- `email_invalid`
- `phone_too_long`
- `address_too_long`
- `google_maps_url_invalid`

### 2.3 Response

```jsonc
{
    "status": "success",
    "data": {
        "club_id": 5,
        // Every field from the request body echoed with its post-write value
        "name": "Naenae Bowling Club",
        "tagline": "Come and experience the difference!",
        "short_description": "…",
        "year_founded": 1945,
        "legal_name": "Naenae Bowling Club Incorporated",
        "incorporation_number": "123456",
        "time_zone": "Pacific/Auckland",
        "email": "manager@naenaebowls.nz",
        "phone": "04 567 5823",
        "address": "25 Vogel Street, Naenae, Lower Hutt 5011",
        "google_maps_url": null
    }
}
```

Same envelope + same keys as `GET /clubs/{id}/settings` returns for these fields today — makes FE state sync trivial.

### 2.4 Errors

| HTTP | `code` | When |
|---|---|---|
| 400 | `bad_json` | body is not JSON |
| 401 | `unauthorized` | missing / invalid JWT |
| 403 | `forbidden` | no club membership |
| 403 | `forbidden_permission` + `"required": "settings:profile"` | role is `member` / `player` without the permission |
| 404 | `not_found` | club_id doesn't exist |
| 409 | `account_suspended` | club is suspended |
| 422 | one of §2.2 codes | per-field validation |

### 2.5 Side effect

On any successful write, fire `revalidateClubSite({ purge: 'all', reason: 'settings.profile_updated' })`. The `/public/clubs/{slug}/site` cache invalidates; next page render on the public site reads the new values. Same hook brief 100 PATCH uses.

---

## 3. CRM FE wiring (already in place, waiting on this endpoint)

The CRM FE change lands with this brief or just after. For reference — zero new UI:

1. Add `clubs.updateProfile(clubId, patch)` to `packages/api-client/src/resources/clubs.ts` with typed `ClubProfilePatch` + `ClubProfileResult` + `ClubProfileErrorCode` export covering the §2.4 codes.
2. In `SettingsView.vue`, replace the current `saveClubProfile()` (which force-PATCHes `/onboarding` — doesn't update canonical columns) with a direct `clubs.updateProfile(cid, dirtyPatch)` call. Dirty-field tracking can mirror the brief 100 analytics pattern (per-field draft, flush changed keys on Save).
3. The inputs already bind to a local ref via `onboarding.data.*`; a short follow-up moves them to a dedicated `profileDraft` that's not entangled with the onboarding wizard's completion-guarded autosave.

---

## 4. Verification

```bash
VENUE="https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod"
CRM="https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod"
TOKEN="…"   # owner JWT
CLUB=5

# 1. PATCH a single field
curl -s -X PATCH "$VENUE/clubs/$CLUB/profile" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"email":"manager@naenaebowls.nz"}' | jq
# → 200 { data: { email: "manager@naenaebowls.nz", ... } }

# 2. Public payload reflects the change immediately (revalidate purges cache)
curl -s "$CRM/public/clubs/naenae-bowling-club/site" | jq '.data.contact.email'
# → "manager@naenaebowls.nz"

# 3. XSS / scheme injection attempt on google_maps_url → 422
curl -s -X PATCH "$VENUE/clubs/$CLUB/profile" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"google_maps_url":"javascript:alert(1)"}'
# → 422 { code: "google_maps_url_invalid" }

# 4. Clear a field by sending null
curl -s -X PATCH "$VENUE/clubs/$CLUB/profile" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"tagline":null}' | jq '.data.tagline'
# → null

# 5. Partial patch — omitted keys untouched
curl -s -X PATCH "$VENUE/clubs/$CLUB/profile" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"phone":"021 555 0000"}' | jq '{phone: .data.phone, email: .data.email}'
# → { phone: "021 555 0000", email: "manager@…" }   (email unchanged)

# 6. Committee without permission → 403
curl -s -X PATCH "$VENUE/clubs/$CLUB/profile" \
    -H "Authorization: Bearer $COMMITTEE_TOKEN" \
    -d '{"tagline":"hi"}'
# → 403 { code: "forbidden_permission", required: "settings:profile" }
```

---

## 5. Pass criteria

- ✓ PATCH persists every §2.1 field to the canonical `clubs_data` columns (NOT to the onboarding staging table).
- ✓ Partial-patch semantics work identically to brief 100 (`absent = no-op`, `null = clear`, `value = set`).
- ✓ Validation errors surface the exact §2.2 `code` string per field.
- ✓ On successful write, `revalidateClubSite({ purge: 'all', reason: 'settings.profile_updated' })` fires.
- ✓ The next `GET /public/clubs/{slug}/site` call (post-revalidate) returns the updated `club.*` and `contact.*` fields.
- ✓ Non-owner / under-permissioned callers can't mutate.

---

## 6. Non-goals

- Logo / favicon / colour / font / style-preset edits — brief 24 already owns those.
- Subdomain / domain edits — brief 98 / 99.
- Email-handle (the inbox the club sends from) — brief 121.
- Analytics IDs — brief 100.
- Onboarding wizard data — brief 11 `/onboarding` PATCH. (This endpoint and `/onboarding` write to different tables and are not aliases — don't try to unify them.)
- Membership tiers — brief 36.
- Opening hours — same split (hours are their own PATCH today; keep it that way).

---

## 7. Contact

Nev on Slack (`#torny-eng`). Small surface — one endpoint, no migration (columns exist). Shape mirrors brief 100 §3 so it should be a copy-adapt.
