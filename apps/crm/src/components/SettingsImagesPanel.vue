<script setup lang="ts">
/**
 * Settings → Images (brief 132 §5).
 *
 * Browse surface over the club image library, with a refs-aware delete
 * flow. Grid is the shared `ClubImageLibraryGrid` in manage mode; the
 * delete modal is bespoke to this screen because it owns the unlink
 * walk-through against each consumer's PATCH / DELETE endpoint.
 *
 * Why the FE walks the refs rather than the backend cascading: explicit
 * per-source unlinks keep the owner in control and audit-friendly. Each
 * unlink is a normal PATCH against the owning record, which the audit
 * trail already covers.
 */
import { computed, ref } from 'vue'
import {
  ApiError,
  blockImages,
  clubs,
  imageLibrary,
  venuePackages,
  type LibraryImage,
  type LibrarySource,
} from '@torny/api-client'
import { useClubStore } from '@/stores/club'
import { useToast } from '@/composables/useToast'
import ClubImageLibraryGrid from '@/components/ClubImageLibraryGrid.vue'
import ImageDetailModal from '@/components/ImageDetailModal.vue'
import CrmModal from '@/components/modals/CrmModal.vue'

const club = useClubStore()
const toast = useToast()
const clubId = computed(() => club.current?.id ?? null)

// Grid owns the displayed list — we call its exposed `dropImage` after a
// successful delete so the panel and grid stay in sync without needing a
// shared composable instance.
const gridRef = ref<InstanceType<typeof ClubImageLibraryGrid> | null>(null)

/** The grid's rendered image list, surfaced for the detail modal's
 *  prev/next navigation. `defineExpose` auto-unwraps refs when they're
 *  read through a template ref, so `images` here is the plain array
 *  rather than the `Ref<T[]>` wrapper. */
const gridImages = computed<LibraryImage[]>(() => {
  const g = gridRef.value as unknown as { images?: LibraryImage[] } | null
  return g?.images ?? []
})

// ── Detail-modal state ────────────────────────────────────────────

const inspectedCfId = ref<string | null>(null)
const inspectOpen = computed(() => inspectedCfId.value !== null)

function openInspect(image: LibraryImage): void {
  inspectedCfId.value = image.cloudflare_image_id
}

function closeInspect(): void {
  inspectedCfId.value = null
}

function navInspect(cfId: string): void {
  inspectedCfId.value = cfId
}

// ── Delete-modal state ────────────────────────────────────────────

/** The image the user is deleting, or null when the modal is closed. */
const target = ref<LibraryImage | null>(null)

/** Local mirror of sources as they get unlinked, so the modal ticks down
 *  without hitting the library endpoint between each PATCH. */
const workingSources = ref<LibrarySource[]>([])

/** Keyed on a stable string so per-source busy state survives a splice. */
const pendingSources = ref<Set<string>>(new Set())

const deleting = ref(false)
const errorMessage = ref<string | null>(null)

const useCount = computed(() => workingSources.value.length)
const canFinalDelete = computed(() => useCount.value === 0 && !deleting.value)

function sourceKey(src: LibrarySource): string {
  switch (src.kind) {
    case 'block':         return `block:${src.page_slug}:${src.block_id}`
    case 'club_setting':  return `club_setting:${src.field}`
    case 'venue_package': return `venue_package:${src.package_id}:${src.field}`
    case 'tournament':    return `tournament:${src.tournament_id}:${src.field}`
  }
}

function sourceLabel(src: LibrarySource): string {
  switch (src.kind) {
    case 'block':         return `Website block (${src.page_slug} page)`
    case 'club_setting':  return src.field === 'logo_url'    ? 'Club logo'
                                : src.field === 'favicon_url' ? 'Favicon'
                                                              : `Club setting (${src.field})`
    case 'venue_package': return `Venue package #${src.package_id} hero`
    case 'tournament':    return `Tournament #${src.tournament_id}`
  }
}

// ── Open / close ──────────────────────────────────────────────────

function requestDelete(image: LibraryImage): void {
  // Opening the confirm-delete modal while the detail modal is open
  // would stack them — close the detail first so there's one clear
  // focus target.
  inspectedCfId.value = null
  target.value = image
  workingSources.value = [...image.sources]
  pendingSources.value = new Set()
  errorMessage.value = null
}

function closeModal(): void {
  if (deleting.value) return
  target.value = null
  workingSources.value = []
  pendingSources.value = new Set()
  errorMessage.value = null
}

// ── Unlink one source ─────────────────────────────────────────────

async function unlinkSource(src: LibrarySource): Promise<void> {
  const image = target.value
  const cid = clubId.value
  if (!image || cid == null) return

  const key = sourceKey(src)
  if (pendingSources.value.has(key)) return

  pendingSources.value.add(key)
  errorMessage.value = null

  try {
    if (src.kind === 'block') {
      // The library source doesn't carry the per-block `image_id` — fetch
      // the block's current images and find the row by cloudflare_image_id.
      // If the row is already gone (racy prior delete), treat as success.
      const rows = await blockImages.list(cid, src.page_slug as any, src.block_id)
      const match = rows.find((r) => r.cloudflare_image_id === image.cloudflare_image_id)
      if (match) {
        await blockImages.remove(cid, src.page_slug as any, src.block_id, match.id)
      }
    } else if (src.kind === 'club_setting') {
      // `clubs.updateBrandAssets` only nulls `logo_url` / `favicon_url`
      // today. Any other field would reach the generic setter — guard
      // against that so we never blindly PATCH an unknown slot.
      if (src.field === 'logo_url' || src.field === 'favicon_url') {
        await clubs.updateBrandAssets(cid, { [src.field]: null })
      } else {
        throw new ApiError(400, `Unknown club setting: ${src.field}`)
      }
    } else if (src.kind === 'venue_package') {
      // Nested arrays on the venue-package PATCH are whole-shape replace
      // when supplied — omitting them leaves slots/addons untouched.
      await venuePackages.update(cid, src.package_id, { [src.field]: null } as never)
    } else if (src.kind === 'tournament') {
      // Reserved for brief 125. Backend doesn't emit this today.
      throw new ApiError(501, 'Tournament hero unlink not supported yet.')
    }

    // Success — drop the row from the working list. The grid's displayed
    // use_count doesn't live-update per unlink; the delete at the end is
    // what triggers the row removal in the grid.
    workingSources.value = workingSources.value.filter((s) => sourceKey(s) !== key)
  } catch (err) {
    errorMessage.value = err instanceof ApiError
      ? (err.message || 'Could not unlink this reference.')
      : err instanceof Error ? err.message : 'Could not unlink this reference.'
  } finally {
    pendingSources.value.delete(key)
  }
}

// ── Final delete ──────────────────────────────────────────────────

async function finalise(): Promise<void> {
  const image = target.value
  const cid = clubId.value
  if (!image || cid == null || deleting.value) return
  deleting.value = true
  errorMessage.value = null

  try {
    const outcome = await imageLibrary.remove(cid, image.cloudflare_image_id)
    if (outcome.ok) {
      // Tell the grid to drop the row so the UI reflects the delete
      // without a round-trip refetch.
      gridRef.value?.dropImage(image.cloudflare_image_id)
      toast.success('Image deleted.')
      target.value = null
      workingSources.value = []
    } else {
      // Server disagreed about zero refs — most likely a race with another
      // tab or a stale local state. Replace the modal's working list with
      // the server's and keep going.
      workingSources.value = outcome.sources
      errorMessage.value = 'Something else just linked to this image. Re-check the list.'
    }
  } catch (err) {
    // Idempotency: a 403/404 after a successful prior delete means the
    // row is already gone — treat as success so the UI converges.
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
      gridRef.value?.dropImage(image.cloudflare_image_id)
      toast.success('Image deleted.')
      target.value = null
      workingSources.value = []
      return
    }
    errorMessage.value = err instanceof ApiError
      ? (err.message || 'Delete failed.')
      : err instanceof Error ? err.message : 'Delete failed.'
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <div class="imgs">
    <ClubImageLibraryGrid
      ref="gridRef"
      mode="manage"
      @inspect="openInspect"
      @request-delete="requestDelete"
    />

    <!-- Lightbox-style detail view — opens when a thumbnail is clicked.
         Prev/next pages through the currently loaded grid; "Delete image"
         hands off to the same confirm flow as the ⋯ shortcut below. -->
    <ImageDetailModal
      :open="inspectOpen"
      :images="gridImages"
      :current-cf-id="inspectedCfId"
      @close="closeInspect"
      @nav="navInspect"
      @delete="requestDelete"
    />

    <!-- Confirm-delete modal: same CrmModal shell the Members "Remove"
         pattern uses. Two body branches — zero refs is a straight confirm;
         non-zero shows the sources list and gates the final Delete until
         the owner has walked the unlinks. -->
    <CrmModal
      :open="target !== null"
      eyebrow="Image library"
      :title="useCount === 0 ? 'Delete this image?' : 'This image is still in use'"
      :width="useCount === 0 ? 'sm' : 'md'"
      @close="closeModal"
    >
      <template v-if="target">
        <div class="confirm">
          <div class="confirm__preview">
            <img :src="target.thumbnail_url" :alt="target.alt || target.original_filename || ''" class="confirm__thumb" />
            <div class="confirm__meta">
              <div class="confirm__name">{{ target.original_filename || target.alt || 'Untitled image' }}</div>
              <div class="confirm__sub">{{ useCount === 0 ? 'Not used anywhere' : `Used in ${useCount} ${useCount === 1 ? 'place' : 'places'}` }}</div>
            </div>
          </div>

          <!-- Zero-refs path — plain confirm -->
          <p v-if="useCount === 0" class="confirm__body">
            This permanently removes the image from Cloudflare. You can't undo it, and any direct links to the URL will stop working.
          </p>

          <!-- Non-zero-refs path — walk the sources list -->
          <template v-else>
            <p class="confirm__body">
              Unlink this image from everywhere it's wired before you can delete it. Each unlink is a normal edit on the page or record it's attached to.
            </p>
            <ul class="src-list">
              <li
                v-for="src in workingSources"
                :key="sourceKey(src)"
                class="src"
              >
                <span class="src__label">{{ sourceLabel(src) }}</span>
                <button
                  type="button"
                  class="src__btn"
                  :disabled="pendingSources.has(sourceKey(src))"
                  @click="unlinkSource(src)"
                >
                  {{ pendingSources.has(sourceKey(src)) ? 'Unlinking…' : 'Unlink' }}
                </button>
              </li>
            </ul>
          </template>

          <div v-if="errorMessage" class="confirm__error" role="alert">{{ errorMessage }}</div>
        </div>
      </template>

      <template #footer>
        <button type="button" class="btn btn--outline" :disabled="deleting" @click="closeModal">Cancel</button>
        <button
          type="button"
          class="btn btn--primary confirm__danger"
          :disabled="!canFinalDelete"
          @click="finalise"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M3 4h10M6 4V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1M5 4l1 9a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1l1-9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          {{ deleting ? 'Deleting…' : 'Delete permanently' }}
        </button>
      </template>
    </CrmModal>
  </div>
</template>

<style scoped>
.imgs { display: flex; flex-direction: column; gap: 20px; }

.confirm { display: flex; flex-direction: column; gap: 14px; }

.confirm__preview { display: flex; gap: 14px; align-items: center; padding: 10px; border: 1px solid var(--color-hairline); border-radius: 10px; background: var(--color-surface); }
.confirm__thumb { width: 64px; height: 64px; object-fit: cover; border-radius: 8px; background: #fff; }
.confirm__meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.confirm__name { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.confirm__sub { font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--color-fog); }

.confirm__body { font-family: var(--font-body); font-size: 13px; line-height: 1.5; color: var(--color-ink); margin: 0; }

.src-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 6px; }
.src { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 12px; background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 10px; }
.src__label { font-family: var(--font-body); font-size: 12px; font-weight: 500; color: var(--color-ink); }
.src__btn {
  padding: 5px 12px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 999px;
  font-family: var(--font-body);
  font-size: 11px;
  font-weight: 600;
  color: var(--color-ink);
  cursor: pointer;
}
.src__btn:hover:not(:disabled) { border-color: var(--color-accent); color: var(--color-accent); }
.src__btn:disabled { opacity: 0.6; cursor: wait; }

.confirm__error { padding: 8px 12px; background: #FEE2E2; color: #991B1B; border-radius: 8px; font-family: var(--font-body); font-size: 12px; }

/* Button vocabulary ported from MemberDetailView — the CRM's `.btn` family
 * is defined per-component (no global sheet). Keep the shapes identical
 * across modal footers so the house pattern stays coherent. */
.btn { display: inline-flex; align-items: center; gap: 6px; padding: 8px 16px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; border: 0; white-space: nowrap; }
.btn--outline { background: #fff; color: var(--color-ink); border: 1px solid var(--color-hairline); }
.btn--outline:hover:not(:disabled) { background: var(--color-surface); }
.btn--outline:disabled { opacity: 0.5; cursor: not-allowed; }
.btn--primary { background: var(--color-ink); color: #fff; transition: background 0.15s ease; }
.btn--primary:hover:not(:disabled) { background: var(--color-graphite); }
.btn--primary:disabled { opacity: 0.5; cursor: not-allowed; }

/* Primary-styled danger button for the destructive CTA in the confirm
 * footer. Matches Members Remove's `.confirm-delete__danger`. */
.confirm__danger { background: #991B1B; color: #fff; }
.confirm__danger:not(:disabled):hover { background: #7F1D1D; }
.confirm__danger:disabled { background: #991B1B; opacity: 0.6; cursor: not-allowed; }
</style>
