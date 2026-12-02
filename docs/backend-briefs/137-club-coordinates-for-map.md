# Brief 137 — `latitude` / `longitude` on the club profile for the contact-page map

**Status:** proposed. Small follow-up on brief 136 to unblock a real contact-page map (Leaflet + OpenStreetMap on the FE).

**Feature:** persist a pair of coordinates per club and expose them on the public `/site` payload. Clubs set them one of three ways:

1. Admin pastes a Google Maps URL into the existing `google_maps_url` field (brief 136) — backend parses `@lat,lng,zoom` from the URL on save.
2. Admin pastes raw numbers in two new inputs on Settings → Club & brand (surfaced in the next brief-136 extension — this brief covers the write path).
3. Backend geocodes the `address` string via Nominatim (OSM's free geocoder) when the admin hasn't pasted either.

The FE uses the result to render a Leaflet + OSM tile map on the public contact page, replacing the decorative SVG placeholder we ship today.

**Prereq:** brief 136 (`PATCH /clubs/{id}/profile`) live — this brief extends it rather than adding a new endpoint. Columns backing are new; endpoint shape just grows.

**Related briefs:**
- Brief 136 — club profile PATCH. Add two columns to its request/response shape.
- Brief 100 — analytics. Same "write + revalidate + echo on /site" pattern.

---

## 1. Data model

```sql
ALTER TABLE clubs_data
    ADD COLUMN latitude  DECIMAL(9, 6) NULL,
    ADD COLUMN longitude DECIMAL(9, 6) NULL;
```

- `DECIMAL(9, 6)` covers the full WGS84 range (-180.000000 to 180.000000) with ~11 cm precision at the equator. Plenty for pinning a club building.
- Both nullable — a club with neither coordinate set gets a null-null pair in the `/site` payload, and the FE skips the map in favour of the SVG placeholder.
- Store `latitude`/`longitude` as a pair; either both or neither. If only one is provided (invalid), server rejects the PATCH with `422 coordinates_incomplete`.

No index needed — coordinates are read when the site payload is assembled, not queried.

---

## 2. Extend `PATCH /clubs/{club_id}/profile` (brief 136)

Add two optional fields to the request body:

```jsonc
{
    // …existing brief 136 fields…
    "latitude":  -41.172500,
    "longitude": 174.953000
}
```

**Partial-patch semantics are unchanged** — absent = no-op, null = clear, value = set. But:

- Sending `latitude` without `longitude` (or vice versa) → `422 coordinates_incomplete`. Clearing requires sending **both** as `null` in the same request.
- A `google_maps_url` value and a `latitude`/`longitude` value in the same request → the explicit coordinates win (they're more specific). Server parses nothing; stores both as given.

### 2.1 Validation

| Field | Rule | 422 `code` |
|---|---|---|
| `latitude` | number, -90.000000..90.000000, null allowed | `latitude_invalid` |
| `longitude` | number, -180.000000..180.000000, null allowed | `longitude_invalid` |
| pair | present together or neither | `coordinates_incomplete` (one supplied without the other) |

### 2.2 Automatic lat/lng derivation (server-side)

When the PATCH **does not include** `latitude` / `longitude` explicitly, the server derives them if possible. Two sources, tried in order:

1. **`google_maps_url` parse.** If the current (or newly-patched) `google_maps_url` matches the pattern `@([-0-9.]+),([-0-9.]+)[,]`, lift the two numbers out and store them. Google Maps URLs embed coordinates in that form: `https://maps.google.com/maps/@-41.1725,174.953,15z/data=…`. Quick regex, zero external calls.
2. **Address geocode via Nominatim.** If no Maps URL parse and the `address` column is non-empty (either just-patched or already on disk), hit `https://nominatim.openstreetmap.org/search?q=<address>&format=json&limit=1&addressdetails=0` and store the first hit's `lat` + `lon`.
   - Set `User-Agent: Torny/1.0 (admin@torny.pro)` per Nominatim's usage policy.
   - Rate-limit 1 req/sec per Nominatim's policy. Call is server-side on save, not per page view, so a club saving profile edits once a week is comfortably within the limit.
   - On transport failure, 429, or no hit: leave `latitude` / `longitude` NULL and continue the save. No error — the admin can supply coordinates explicitly if auto-derivation misses.

Derivation only fires when the PATCH doesn't supply coordinates. Admin-provided values always win, including explicit `null` (which clears and does NOT re-derive).

### 2.3 Response

The `latitude` / `longitude` keys get appended to the existing brief 136 response shape:

```jsonc
{
    "status": "success",
    "data": {
        "club_id": 5,
        "name": "Naenae Bowling Club",
        // …every other brief 136 field…
        "latitude":  -41.172500,
        "longitude": 174.953000
    }
}
```

### 2.4 New errors

| HTTP | `code` | When |
|---|---|---|
| 422 | `latitude_invalid` | lat outside -90..90 or not a number |
| 422 | `longitude_invalid` | lng outside -180..180 or not a number |
| 422 | `coordinates_incomplete` | one of the pair sent without the other (except both-null) |

Add to the `ClubProfileErrorCode` union emitted by brief 136.

---

## 3. Public `/site` payload — add lat/lng to `contact`

Extend `GET /public/clubs/{slug}/site` → `data.contact` to include the pair:

```jsonc
{
    "data": {
        "contact": {
            "email":     "manager@naenaebowls.nz",
            "phone":     "04 567 5823",
            "address":   "25 Vogel Street, Naenae, Lower Hutt 5011",
            "google_maps_url": null,
            "latitude":  -41.172500,
            "longitude": 174.953000
        }
    }
}
```

Keys always present. Null pair → the FE renders the SVG placeholder; non-null → it renders the Leaflet map.

Same revalidate hook brief 136 already uses: on PATCH success, `revalidateClubSite({ purge: 'all', reason: 'settings.profile_updated' })` invalidates the cache. No change to the hook — just the payload shape.

---

## 4. CRM FE wiring (this brief doesn't block FE; included for context)

After backend ships:

1. api-client (`clubs.ts`) — extend `ClubProfile` + `ClubProfilePatch` with `latitude: number | null` / `longitude: number | null`. Add `latitude_invalid`, `longitude_invalid`, `coordinates_incomplete` to `ClubProfileErrorCode`.
2. `SettingsView.vue` — add two inputs in the Club profile card ("Latitude" / "Longitude") bound to a new pair of refs. Include them in `buildProfilePatch`'s dirty-field diff. Surface the three new 422 codes in `clubProfileErrorCopy`.
3. `apps/club-sites` + `packages/content-blocks` — new `<ContactMap>` component using Leaflet + OSM tiles. Reads `contact.latitude` / `contact.longitude` from the site payload; renders the map when both are non-null, falls back to the current SVG placeholder otherwise.

---

## 5. Verification

```bash
VENUE="https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod"
CRM="https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod"
TOKEN="…"   # owner JWT
CLUB=5

# 1. Explicit lat/lng
curl -s -X PATCH "$VENUE/clubs/$CLUB/profile" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"latitude":-41.1725,"longitude":174.953}' | jq '{lat: .data.latitude, lng: .data.longitude}'

# 2. Clear both
curl -s -X PATCH "$VENUE/clubs/$CLUB/profile" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"latitude":null,"longitude":null}' | jq '.data.latitude'
# → null

# 3. Partial pair → 422
curl -s -X PATCH "$VENUE/clubs/$CLUB/profile" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"latitude":-41.1725}'
# → 422 { code: "coordinates_incomplete" }

# 4. Google Maps URL parse derivation — Maps URL in, lat/lng out
curl -s -X PATCH "$VENUE/clubs/$CLUB/profile" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"google_maps_url":"https://maps.google.com/maps/@-41.1725,174.953,15z/data=..."}' \
    | jq '{lat: .data.latitude, lng: .data.longitude}'
# → { "lat": -41.1725, "lng": 174.953 }

# 5. Address geocode derivation — only when no Maps URL + no explicit lat/lng
curl -s -X PATCH "$VENUE/clubs/$CLUB/profile" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"address":"25 Vogel Street, Naenae, Lower Hutt, New Zealand","google_maps_url":null}' \
    | jq '{lat: .data.latitude, lng: .data.longitude}'
# → { "lat": -41.17-ish, "lng": 174.95-ish }   (whatever Nominatim returns; may be null on transport failure)

# 6. Out-of-range → 422
curl -s -X PATCH "$VENUE/clubs/$CLUB/profile" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"latitude":95,"longitude":174.953}'
# → 422 { code: "latitude_invalid" }

# 7. Public payload reflects coordinates
curl -s "$CRM/public/clubs/naenae-bowling-club/site" | jq '.data.contact | {lat: .latitude, lng: .longitude}'
# → { "lat": -41.1725, "lng": 174.953 }
```

---

## 6. Pass criteria

- ✓ Migration adds `latitude` + `longitude` columns on `clubs_data`.
- ✓ PATCH `/clubs/{id}/profile` accepts both fields with partial semantics and the §2.1 validation rules.
- ✓ Sending one without the other → 422 `coordinates_incomplete`.
- ✓ Derivation: when PATCH omits coordinates, server parses from `google_maps_url` if possible, else geocodes `address` via Nominatim. No external call when admin supplies explicit coordinates.
- ✓ `/public/clubs/{slug}/site` → `data.contact` carries `latitude` + `longitude` (nullable, keys always present).
- ✓ Existing brief 136 revalidate hook invalidates the public cache on write.

---

## 7. Non-goals

- Reverse geocoding (coordinates → address). Admins type the address; this brief only fills in the coordinates.
- Custom map tile provider (MapLibre / OpenFreeMap / Protomaps). The FE uses OSM tiles; swapping to a vector stack later doesn't change this brief.
- Polygon / route / multi-point data. One point per club — the club building. Fields are a single lat/lng pair.
- Interactive coordinate picker UI in the CRM (drag a pin on a map). Later brief if an admin asks; for now a text input pair is fine.
- Timezone inference from coordinates. We already have `time_zone` on the profile — stays independent.

---

## 8. Contact

Nev on Slack (`#torny-eng`). Small extension to brief 136 — two columns + two new fields on an existing PATCH + two new keys on an existing GET. Should ship same day given the pattern is already in place.
