# Brief 132 — Club-wide image library + reusable picker

**Status:** proposed. Not yet scoped on the backend roadmap.

**Feature:** every image a club has ever uploaded — logo, website block photos, gallery rows, venue-package heroes — is browsable from one "library" surface. Every `ImagePicker` call-site in the CRM gains a "From library" tab next to "Upload new", so owners can grab an image they already have instead of re-uploading. New call-sites that haven't been built yet (email templates per brief 45 / 131, tournament heroes, honour-board entry photos) pick this up for free because they'll use the same picker.

**Why now:** clubs are already duplicating the same assets. The Naenae logo is sitting in Cloudflare as five separate `cloudflare_image_id`s because every screen asks for "Upload" and never shows the ones that exist. When email templates land (brief 131 + the upcoming template builder) the problem compounds — every template header needs a logo, every welcome email needs the same clubhouse photo, and nobody will remember which URL to paste. Fix: a single read endpoint that unions every `images` row owned by the club, and a picker that lets you choose instead of re-upload.

**Prereq:** brief 18 live (block-images table), the existing `media.*` endpoints live (generic image confirm flow). No new Cloudflare integration — same storage, new read surface.

**Related briefs:**
- Brief 18 — `page_block_images`. This brief reads from it but doesn't change the write path.
- Brief 28 — honour-board entry photos (`content_type: 'avatar'`). Same.
- Brief 45 / 131 — email templates and plain-mode replies. The template builder needs this picker; scoping this now unblocks that work.
- Brief 73 — venue-package hero uploads. Same storage, surfaced in the library alongside everything else.
- Brief 60 — page-slug allowlist on media uploads. The library endpoint inherits those permission checks unchanged; it only reads.

---

## 1. Base URL + auth

Same stack as the existing `media/*` endpoints — `MEDIA_BASE`. Bearer JWT.

**Read gate:** any authed user with CRM access on the club (`owner`, `admin`, `committee` with any read permission). The library is informational; actually using a picked image is still gated by the destination's normal write permission (e.g. `website:edit` for block images).

**Delete gate:** `owner` or `admin` on the club. `committee` can picked-and-use but cannot remove. Matches the existing destructive-write pattern across the CRM (member delete, category delete, page delete).

---

## 2. Data model — one additive migration, no new tables

The `images` table (generic uploads via `media.*`) and `page_block_images` (block uploads via brief 18) already carry everything we need:

- `club_id` — via `entity_type = 'club' AND entity_id = :club_id` on `images`, or directly on `page_block_images`.
- `cloudflare_image_id` — stable, de-dup key.
- `public_url` / `thumbnail_url` — what the picker displays.
- `content_type` — the use-category (avatar / banner / hero / gallery / page / event / moment / post / rink_profile).
- `created_at` — for newest-first ordering.
- `alt` / `caption` — on block images; `images` table doesn't carry these today. Fine — the library shows alt where it exists and empty otherwise.

### 2.1 Add `original_filename` to both storage tables

Owners don't fill `alt` reliably, but the browser already has the uploader's filename at `onFile` time (`file.name`). Persisting it makes search actually useful — `"logo-v2.png"` becomes findable — and makes the delete confirm-modal (§5.3) show distinguishable rows when the same thumbnail is used in three places.

```sql
ALTER TABLE images
    ADD COLUMN original_filename VARCHAR(255) NULL AFTER caption;
-- or AFTER public_url if `caption` isn't on this table in prod; backend
-- picks the right anchor column at migration time.

ALTER TABLE page_block_images
    ADD COLUMN original_filename VARCHAR(255) NULL AFTER caption;
```

Additive, nullable, backfilled to NULL for every historic row — intentionally. Historic rows stay searchable by `alt` / `caption` as today; new rows gain filename search as uploads happen. No backfill pass.

**Normalisation on write:** the `confirm` endpoints accept `original_filename` as an optional string field, server strips any path components (`C:\Users\felicity\logo.png` → `logo.png`), caps at 255 chars, rejects control characters, keeps the extension verbatim. A missing / empty field stores NULL — never a sentinel like `"unknown.png"`.

**Entity filter — what counts as "club library":**

Include:
- `images` rows WHERE `entity_type IN ('club', 'event', 'moment', 'venue_package_hero')` AND the entity belongs to this club.
- All `page_block_images` rows for the club's pages.

Exclude:
- `images` rows WHERE `entity_type = 'user'`. Personal avatars aren't club-pool assets — surfacing them in the library leaks between members.

**Dedup:** group by `cloudflare_image_id`. One Cloudflare asset uploaded three times via three different code paths is one library row. The row tracks the earliest `created_at` and surfaces `use_count` = COUNT of referencing rows (across both tables).

---

## 3. `GET /clubs/:club_id/library/images`

### 3.1 Request

```
GET /clubs/:club_id/library/images
    ?cursor=<opaque>            paginate; omit for first page
    ?limit=48                   default 48, max 200
    ?content_type=gallery,hero  comma-separated filter; omit for all
    ?search=<q>                 case-insensitive substring across alt,
                                caption, and original_filename
```

### 3.2 Response — 200

```jsonc
{
  "status": "success",
  "data": {
    "images": [
      {
        "cloudflare_image_id": "abc123…",
        "public_url": "https://imagedelivery.net/…/public",
        "thumbnail_url": "https://imagedelivery.net/…/thumbnail",
        "content_types": ["gallery", "hero"],  // array because one asset can be used in multiple slots
        "alt": "Clubhouse at dusk",             // most-recent non-empty alt across refs
        "caption": "",
        "original_filename": "clubhouse-dusk-2024.jpg",  // from the earliest ref; null for pre-migration uploads
        "first_uploaded_at": "2026-04-14T10:11:12Z",
        "last_used_at": "2026-11-20T08:00:00Z",
        "use_count": 3,                         // number of refs across images + page_block_images
        "sources": [                            // where the asset is wired today, for the "used in" panel
          { "kind": "block",          "page_slug": "home",      "block_id": "about-123" },
          { "kind": "club_setting",   "content_type": "banner" },
          { "kind": "venue_package",  "package_id": 42 }
        ]
      }
    ],
    "nextCursor": "eyJvZmZzZXQiOjQ4fQ=="       // null when exhausted
  }
}
```

**Sort:** `last_used_at DESC` by default (most recently touched first — matches what owners actually look for). Ties break on `first_uploaded_at DESC`.

**Pagination:** cursor-based. Server caps at 200 per page; UI requests 48 for a thumbnail grid.

**Search:** case-insensitive substring across `alt`, `caption`, and `original_filename`. Pre-migration rows have `original_filename = NULL` and stay searchable by alt / caption only. No full-text ranking needed — the grid is a browsing surface, not a search engine.

### 3.3 Errors

- `401` — no auth.
- `403` — authed but not a member of this club.
- `400` — invalid `content_type` value, cursor malformed.

---

## 4. Reusing a library image — no new write endpoint, just URL emission

**The picker emits a URL. It does not clone, re-upload, or re-register.**

The existing writes already know how to accept a URL:
- Block-images (`page_block_images`): there isn't a "pick existing" endpoint today. **One small backend add (§4.1):** a `cloudflare_image_id` field on the existing `POST /clubs/:id/pages/:slug/blocks/:bid/images/confirm` so the FE can skip the "upload-url → CF POST" dance and just register a reference to an existing asset.
- Everything else (club avatar, venue-package hero, future email templates, future tournament hero): already stores the `public_url` as a string on the owner record. Picking from the library just populates that field directly — no backend change needed.

**On uploads (not reuses), the `confirm` payload gains `original_filename`:**

```jsonc
// Both media.* confirm and block-images confirm
{ "cloudflare_image_id": "abc…", "original_filename": "logo-v2.png", "alt": "…", "caption": "…" }
```

The FE's `ImagePicker.vue` reads `file.name` from the file handle and passes it through on every new upload. Backend validation per §2.1 (strip paths, 255-char cap, control chars rejected). When the field is omitted (older clients, legacy call-sites not yet updated) the row stores NULL — no regression.

**On reuses (`reuse_from_library: true`) the FE does NOT pass `original_filename`.** The backend copies nothing — the new reference row shares no filename of its own; the library's row already has the canonical filename from the earliest upload (§3.2 `original_filename`), and that's what surfaces when either ref gets picked again.

### 4.1 Block-image confirm — accept an existing `cloudflare_image_id`

Today `confirm` requires the FE to have just POST'd to Cloudflare. Extend it so one of two shapes works:

```jsonc
// Current — new upload
{ "cloudflare_image_id": "abc123…", /* …the just-uploaded one */ }

// New — reference an existing asset
{ "cloudflare_image_id": "abc123…", "reuse_from_library": true }
```

Backend validation when `reuse_from_library: true`:
- The `cloudflare_image_id` must already exist in either `images` or `page_block_images` under this club. Otherwise `403 not_in_club_library` — prevents a caller enumerating Cloudflare ids and attaching arbitrary assets.
- Everything else (alt, caption, position) works as before.

No new Cloudflare charge; no new storage row — just a new `page_block_images` row pointing at the existing CF asset.

### 4.2 `DELETE /clubs/:club_id/library/images/:cloudflare_image_id`

Removes an asset from the club's library. Refuses when anything still points at it.

**Request:** no body.

**Response — 204 No Content** when the delete succeeded.

**Response — 409 `image_in_use`** when at least one ref remains. Body:

```jsonc
{
  "status": "error",
  "code": "image_in_use",
  "message": "This image is used in 3 places. Unlink it first.",
  "data": {
    "use_count": 3,
    "sources": [
      { "kind": "block",         "page_slug": "home",      "block_id": "about-123" },
      { "kind": "club_setting",  "content_type": "banner" },
      { "kind": "venue_package", "package_id": 42 }
    ]
  }
}
```

The `sources[]` shape matches §3.2 exactly, so the UI can render the same "Used in" panel in both the browse and the confirm-delete views.

**Behaviour on success:**
- Hard-delete the rows in `images` + `page_block_images` that reference this `cloudflare_image_id` for this club.
- Fire a `DELETE` on the Cloudflare image API so storage is actually freed (not just hidden). Cloudflare failure is non-fatal — log + continue; a nightly sweeper reconciles orphans. We do not want to block the user's delete on Cloudflare 5xx.
- If the owner picked the "Unlink from all sources first" path in the UI (§5.3), the CRM has already null'd / cleared each reference before this call lands; the backend still verifies zero refs remain.

**Errors:**
- `401` — no auth.
- `403 forbidden` — not `owner` / `admin` on this club, or `cloudflare_image_id` isn't in this club's library.
- `404 not_found` — asset doesn't exist in the club's library (already deleted, or never was).
- `409 image_in_use` — as above.

**Idempotency:** a second DELETE after a successful one returns `404 not_found`. The UI treats 404 the same as 204 for retry safety.

**Audit:** standard admin-action audit row on success — `action: 'library_image_deleted'`, payload `{ cloudflare_image_id, use_count_at_delete: 0 }`.

---

## 5. Component changes — `ImagePicker.vue`

Current API shape stays. The component gains a second render mode behind an optional prop:

```ts
const props = withDefaults(defineProps<{
  modelValue: string | null | undefined
  imageId?: number | null
  pageSlug?: PageSlug
  blockId?: string
  alt?: string
  caption?: string
  contentType?: MediaContentType
  // NEW
  libraryEnabled?: boolean       // default true; opt out for PII-sensitive slots (member avatars)
  aspect?: string
  maxSizeMb?: number
  label?: string
  hint?: string
}>(), { /* …existing defaults, libraryEnabled: true */ })
```

UI changes:
- The dropzone gets a header strip with two tabs: **Upload new** (current UI) and **From library** (new).
- Library tab fetches `GET /clubs/:id/library/images` with a `content_type` filter matching the picker's `contentType` prop. A "Show all" toggle widens the filter.
- Grid of thumbnails, newest first. Hover shows alt + "Used N times". Click picks.
- Picking a library image:
  - In **block-scoped mode** (`pageSlug + blockId` provided): POST to `/images/confirm` with `reuse_from_library: true` (§4.1). Emit `update:modelValue` (public URL) + `update:imageId` (new row id).
  - In **legacy club-scoped mode**: emit `update:modelValue` with the picked `public_url`. No backend call. Parent persists the URL to its own record exactly as it does for an upload today.

All 10+ existing `ImagePicker` call-sites inherit the library tab with no code change.

### 5.1 Opt-out cases

A handful of call-sites shouldn't show the library:
- Member avatar upload (brief 64 §member-record-completeness) — personal, not club-pool. Pass `libraryEnabled={false}`.

Default stays `libraryEnabled=true`; opt-out is the exception.

### 5.3 Delete flow — surfacing `image_in_use`

The library grid shows a `⋯` menu per thumbnail with "Delete from library". Click → confirm modal. The modal fetches `GET /clubs/:id/library/images` for this `cloudflare_image_id` (or reads from the already-loaded row) to show `use_count` + `sources[]`.

Two paths from the confirm modal:

- **`use_count === 0`** → single-button confirm. Hits `DELETE`. On 204, remove the thumbnail from the grid.
- **`use_count > 0`** → modal lists each source as a row with its own "Unlink" button:
  - `{ kind: 'block', … }` → PATCH the block's image prop to null (same endpoint the Website editor already uses for block edits).
  - `{ kind: 'club_setting', content_type: 'banner' }` → PATCH the club record, clearing the slot.
  - `{ kind: 'venue_package', package_id }` → PATCH the venue package, clearing `hero_image_url`.
  - Future `kind` values (email templates, tournament heroes) hook into the same list — each new consumer registers its own unlink handler.

As each unlink completes, the row disappears from the modal and `use_count` decrements. When it hits 0, the "Delete from library" button enables. One final `DELETE` hits §4.2 and the asset is gone.

**Why the FE walks the unlink rather than the backend cascading:** cascading a library delete through every consumer table (and firing every corresponding Nuxt revalidate, email-template republish, etc.) is a lot of implicit action. Explicit per-source unlinks keep the owner in control and audit-friendly — each unlink is a normal PATCH against the owning record, which the audit trail already covers.

### 5.2 New call-sites coming up

The picker going into these is why the brief is worth shipping before another builder lands:
- **Email template builder** (brief 45 + 131 follow-up) — logo, hero image, inline asset picker in the wrap editor.
- **Tournament hero** — no endpoint today; builder lands soon with brief 125-era work. Will use the same picker from day one.
- **Honour-board entry photos** — brief 28 non-goal "no per-entry photo cropping / focal-point" doesn't preclude an entry-photo picker; a library-driven one has zero extra backend work.

---

## 6. Rollout plan

1. **Backend §3** — ship `GET /clubs/:id/library/images` first. Stand-alone endpoint; no FE wiring yet; verified by curl + unit tests.
2. **Backend §4.1** — extend block-images `confirm` to accept `reuse_from_library`. Backfill is a no-op; existing callers never send the flag.
3. **Backend §4.2** — ship `DELETE /library/images/:cfid` with the `409 image_in_use` contract. Backend verifies refs-zero on every call; never cascades.
4. **Frontend §5** — add the "From library" tab + the delete flow to `ImagePicker.vue` and the browse grid. Ship behind a `libraryEnabled` prop (defaults on). Smoke-test with the Website Editor's gallery block as the first real use.
5. **Frontend sweep** — flip `libraryEnabled={false}` only on member-avatar slots; everywhere else inherits the library.
6. **Email template builder** — picks this up when it lands. No library-specific work at that point.

---

## 7. Open questions

1. ~~**`content_type` taxonomy — do we need "logo" / "template_hero" / "tournament_hero" as new values?**~~ **Resolved — wait.** Ship §3 with the current enum (`avatar / banner / gallery / hero / page / event / moment / post / rink_profile`). Each future surface (email template builder, tournament hero, etc.) owns its own enum addition when its brief lands — one-line `ALTER TABLE images MODIFY COLUMN content_type ENUM(…)` per feature. Pre-committing to a vocabulary we haven't designed the UI for would either be wrong or carry dead values forever.
2. ~~**Library deletion.**~~ **Resolved — bundled into P0.** See §4.2 for the endpoint, §5.3 for the unlink-first UI flow. No cascading backend delete; FE walks each reference, then the final DELETE hits a zero-ref asset.
3. ~~**Original filename.**~~ **Resolved — bundled into P0.** Migration in §2.1, write path in §4, search in §3.2. Historic rows stay NULL; new uploads capture `file.name` automatically. Owners will find images they recognise by name instead of eyeballing thumbnails.
4. ~~**Cross-club library for multi-club owners.**~~ **Resolved — impersonated club only.** A platform admin impersonating via brief 124 sees exactly what the owner sees: this club's library, no admin-pool / cross-tenant view. An "all libraries" admin surface would be a separate brief (different auth gate, different endpoint) and shouldn't be pre-empted here.

---

## 8. Non-goals

- **No tagging, no folders, no favourites.** Browsing + search is enough for v1. If a club's library gets to the "I can't find my logo" point, the right fix is first filename storage (§7.3), then light tagging — but not in this brief.
- **No in-library editing.** No re-cropping, no re-compressing, no alt-text edits from the library UI. Edit at the source (block properties panel for block images, settings panel for logos).
- **No cascading delete.** The DELETE endpoint (§4.2) only succeeds at zero refs; the backend never silently nulls references across consumer tables. The owner walks each unlink explicitly through the UI.
- **No reordering endpoint.** The library's order is deterministic (`last_used_at DESC`); owners don't curate it.
- **No upload endpoint.** Uploads keep going through the existing `media.*` and `block-images` writes. The library is a read surface only.
- **No bulk "delete all unused" sweeper.** Platform-level housekeeping, not a user feature.
- **No user-avatar surfacing.** Member avatars aren't club-pool assets (see §2 Exclude).

---

## 9. Acceptance criteria

- [ ] `GET /clubs/:id/library/images` returns the §3.2 shape, deduped by `cloudflare_image_id`, sorted by `last_used_at DESC`, paginated via cursor.
- [ ] `content_type` filter accepts comma-separated values; invalid values → `400`.
- [ ] `search` matches `alt` / `caption` / `original_filename` case-insensitive substring; pre-migration rows (`original_filename IS NULL`) remain searchable via alt / caption.
- [ ] `confirm` endpoints (both `media.*` and block-images) accept `original_filename`, strip path components, cap at 255 chars, reject control characters; omitted / empty stores NULL.
- [ ] The delete confirm modal (§5.3) shows `original_filename` under each thumbnail where present — distinguishable per source even when visually identical.
- [ ] Block-images `confirm` accepts `reuse_from_library: true` with an existing-under-this-club `cloudflare_image_id` and writes a new `page_block_images` row without a new Cloudflare upload. Invalid id → `403 not_in_club_library`.
- [ ] `ImagePicker.vue` renders both tabs when `libraryEnabled !== false`; picking a library image works in both block-scoped and legacy modes.
- [ ] Member-avatar call-sites pass `libraryEnabled={false}` and render only the Upload tab.
- [ ] A user with CRM read permission on the club can list the library but cannot delete.
- [ ] `DELETE /library/images/:cfid` returns `409 image_in_use` with a well-formed `sources[]` payload when refs exist; `204` when refs are zero; `404` on a second delete.
- [ ] After a successful delete, the Cloudflare asset is removed (verified by a follow-up GET on the Cloudflare image API returning 404) — or, on Cloudflare 5xx, the DB rows are still removed and a sweeper is scheduled.
- [ ] The confirm-delete UI walks each listed source, unlinks via the owning consumer's PATCH endpoint, and only enables the final DELETE at zero refs.

---

## 10. Phased delivery

- **P0 — read endpoint + picker tab + delete with refs + filename capture.** §2.1 + §3 + §4 (upload path) + §4.2 (delete) + §5. The production-grade MVP: owners can browse by name, pick, and delete — delete explicitly refuses until every reference is unlinked. One release.
- **P1 — reuse path for block images.** §4.1. Avoids the "picking from library re-POSTs to Cloudflare" ugliness in the block-scoped case. Small backend change, big correctness win. Can land in the same release as P0 if backend has capacity.
