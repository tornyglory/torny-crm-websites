# Brief 158 — page_block_images unique constraint breaks multi-slot blocks

**Feature:** fix the `page_block_images.uniq_page_block_image` unique
constraint so admins can attach the same source image to multiple
slots of the same block without a 500. Current symptom: picking an
image from the library for a VenueSpaces slot when that same image
is already attached to another slot of the same block throws:

```
{
    "status":  "error",
    "code":    "internal",
    "message": "Internal server error",
    "details": "Duplicate entry '5-functions-blk_mtaql64lvk52t8-1189' for key 'page_block_images.uniq_page_block_image'"
}
```

**Status:** backend not started. Reproduced today against Naenae BC
(`clubs_data.id = 5`, page `functions`, block
`blk_mtaql64lvk52t8`). The FE now surfaces a friendlier error
("That image is already used elsewhere in this block…") in
`apps/crm/src/components/ImagePicker.vue:pickFromLibrary`, so the
raw SQL message no longer reaches admins, but the actual workflow is
still blocked.

**Related briefs:**
- brief 18 — block-images API (upload-url → CF POST → confirm → row
  in `page_block_images`). Original schema that introduced this
  constraint.
- brief 132 — "From library" launcher in ImagePicker. Current path
  into the broken confirm flow.
- brief 151 — most recent allowlist admit (clubPillars); clubPillars
  slots also use per-slot `imageId`, so the same multi-slot issue
  would land there once a club reuses an image across slots.

---

## 1. Where it hurts

Blocks whose Props shape has **per-slot `imageId` arrays** (not just
one top-level image) legitimately want the same image on multiple
slots. The constraint blocks that.

Affected blocks today:

| Block | Slots | Shape |
|---|---|---|
| `venueSpaces` | up to N spaces per block | `VenueSpaceItem.imageUrl` + per-slot `imageId` (brief 18) |
| `clubPillars` | 3 slots | `ClubPillarSlotProps.imageUrl` + `imageId` (brief 151) |
| `gallery` | N tiles | `GalleryImage.url` (no imageId today, uses URL direct — uniq constraint doesn't bite yet) |
| `hero` / `fullBleedImage` / `mediaSplit` | 1 hero image | one per block, constraint fine |

Any future block that puts images on an array of child items is a
candidate to trip over this.

---

## 2. Reproduction

1. On any CRM page editor, add a `venueSpaces` block with at least
   two spaces.
2. Upload image A to slot 1 (fresh upload → succeeds, registers row
   with `image_id = 1189`).
3. On slot 2, click **"From library"**, choose the same image A.
4. ← 500 with the duplicate-key payload above.

The FE's `pickFromLibrary` now catches the error and shows:
*"That image is already used elsewhere in this block. Pick a
different image, or remove it from the other slot first."* — so
admins no longer see the raw internal error, but the operation
still can't complete.

---

## 3. Proposed fixes (pick one)

### 3.1 Drop the `uniq_page_block_image` constraint

The invariant the constraint is trying to enforce
(`(club_id, page_slug, block_id, image_id)` unique) assumes one
block = one image. That assumption was true in brief 18 but became
false when brief 73 / 151 introduced multi-slot blocks.

Dropping it in a migration is the cleanest option — it lets the
table hold multiple references to the same source image from the
same block, each with its own row id, which is what ImagePicker
expects when it emits `update:imageId` back to a per-slot v-model.

```sql
ALTER TABLE page_block_images DROP INDEX uniq_page_block_image;
```

Row-level uniqueness (no duplicate rows at all) can stay enforced
via the PK on `id`. The soft-delete flow for stale references stays
unchanged — delete-by-row-id doesn't care whether another row
references the same image.

### 3.2 Make `confirmFromLibrary` upsert instead of insert

An alternative: on duplicate key, SELECT the existing row and
return it as the "confirm" response. The FE would then have the
same `page_block_images.id` for both slot A and slot B — which
breaks the per-slot `imageId` identity (removing slot A would
silently remove slot B too). So this is strictly worse than §3.1
for multi-slot blocks.

**Prefer §3.1.**

### 3.3 Add a `slot_index` column to the unique key

```sql
ALTER TABLE page_block_images
    ADD COLUMN slot_index INT NULL,
    DROP INDEX uniq_page_block_image,
    ADD UNIQUE KEY uniq_page_block_image_slot (club_id, page_slug, block_id, image_id, slot_index);
```

Lets two slots hold the same image with different `slot_index`
values. But the FE would need to start passing `slot_index` on
every confirm / delete call, which is a surface-area increase for
every image-picker caller. Overkill for the handful of places that
actually need multi-slot support — §3.1 is simpler.

---

## 4. Verification

After the fix:

- `POST /clubs/5/pages/functions/blocks/blk_mtaql64lvk52t8/images/confirm`
  with `cloudflare_image_id` of an image **already** linked to this
  block returns 200 with a NEW row id (distinct from the existing
  reference).
- Removing one of the duplicate references leaves the other row
  intact (and the Cloudflare asset, which is ref-counted elsewhere).
- Existing flows for single-image blocks (hero, mediaSplit, etc.)
  keep working.

---

## 5. Non-goals

- **No change to the FE confirm payload shape.** The existing
  `confirm` call stays the same — it just stops 500ing on the
  multi-slot case.
- **No change to soft-delete behaviour.** When a block is
  deleted from a page, all its `page_block_images` rows are
  soft-deleted the same way.
- **No change to Cloudflare asset ref-counting** — multiple rows
  pointing at the same `cloudflare_image_id` is already the
  intended state for multi-slot blocks; the constraint was just
  blocking it.
