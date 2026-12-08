<script setup lang="ts">
/**
 * Reusable image picker.
 *
 * Two upload modes, chosen at prop level:
 *
 *   1. Block-scoped (page builder) — pass `pageSlug` + `blockId`. Uploads
 *      go through the block-images API (brief 18): upload-url → CF POST
 *      → confirm. Emits both `update:modelValue` (public URL) and
 *      `update:imageId` (row id) so the parent can track ownership for
 *      later PATCH/DELETE.
 *
 *   2. Legacy club-scoped — omit `pageSlug` and `blockId`. Uploads use
 *      the `media.uploadClubImage()` flow. Used by the club logo /
 *      avatar picker and anywhere that isn't a block prop yet.
 *
 * Plus a "From library" launcher (brief 132) — opens a full-screen modal
 * over every call-site so the thumbnail grid isn't cramped by the host
 * sidebar / card. Picking from the library skips the Cloudflare
 * round-trip:
 *   - Block-scoped: POST confirm with `reuse_from_library: true` so the
 *     backend writes a new reference row against the existing CF asset.
 *   - Legacy: emit the picked `public_url` directly; parent persists the
 *     URL to its own record, same as it does for an upload today.
 *
 * `libraryEnabled={false}` opts out of the library launcher for
 * PII-sensitive slots (member avatars, if those ever route through this
 * component).
 *
 * v-modelled on the URL string. `v-model:imageId` gets you the row id
 * for block-scoped mode. Empty string / null / undefined = no image.
 */
import { ref, computed } from 'vue'
import {
  blockImages,
  media,
  ApiError,
  type LibraryImage,
  type MediaContentType,
  type PageSlug,
} from '@torny/api-client'
import { useClubStore } from '@/stores/club'
import ClubImageLibraryGrid from '@/components/ClubImageLibraryGrid.vue'
import ClubVideoLibraryGrid from '@/components/ClubVideoLibraryGrid.vue'
import CrmModal from '@/components/modals/CrmModal.vue'

const props = withDefaults(defineProps<{
  modelValue: string | null | undefined
  /** Row id from the block-images API. Optional; only set in block-scoped mode. */
  imageId?: number | null
  /** Passing pageSlug + blockId switches on block-scoped upload. */
  pageSlug?: PageSlug
  blockId?: string
  /** Alt text saved with the image on `confirm`. Only applied in block-scoped mode. */
  alt?: string
  caption?: string
  /** Cloudflare content_type slot for the legacy club-scoped flow. */
  contentType?: MediaContentType
  /** Opt out of the "From library" tab (brief 132). Defaults on. */
  libraryEnabled?: boolean
  aspect?: string
  maxSizeMb?: number
  label?: string
  hint?: string
}>(), {
  imageId: null,
  contentType: 'gallery',
  libraryEnabled: true,
  aspect: '16 / 9',
  maxSizeMb: 10,
  label: '',
  hint: '',
  alt: '',
  caption: '',
})

const emit = defineEmits<{
  'update:modelValue': [value: string]
  'update:imageId': [value: number | null]
}>()

const clubStore = useClubStore()
const fileInput = ref<HTMLInputElement | null>(null)
const uploading = ref(false)
const error = ref<string | null>(null)
const localPreview = ref<string | null>(null)
/** Full-screen library modal is launched from a secondary button next to
 *  Choose file / Replace, rather than rendered inline. Pickers live inside
 *  tight panels (website editor sidebar, settings cards) where an inline
 *  thumbnail grid gets cramped. */
const libraryOpen = ref(false)

/** Active library tab inside the picker's media modal. Defaults to the
 *  picker's native type; users can switch to Videos to browse them, but
 *  picking a video in an image slot shows an inline notice rather than
 *  firing — see the grid's `canPick` prop. */
const libraryTab = ref<'images' | 'videos'>('images')

const previewUrl = computed(() => localPreview.value ?? props.modelValue ?? null)

const isBlockScoped = computed(() => Boolean(props.pageSlug && props.blockId))

const ACCEPTED = 'image/png,image/jpeg,image/gif,image/webp,image/svg+xml'
const ACCEPTED_MIME = new Set(ACCEPTED.split(','))

function openPicker() {
  if (uploading.value) return
  fileInput.value?.click()
}

async function onFile(e: Event) {
  const target = e.target as HTMLInputElement
  const file = target.files?.[0]
  target.value = ''
  if (!file) return

  error.value = null

  if (!ACCEPTED_MIME.has(file.type)) {
    error.value = 'Please pick a PNG, JPG, GIF, WebP, or SVG.'
    return
  }
  if (file.size > props.maxSizeMb * 1024 * 1024) {
    error.value = `Keep it under ${props.maxSizeMb} MB.`
    return
  }

  const clubId = clubStore.current?.id
  if (clubId == null || typeof clubId !== 'number') {
    error.value = 'No active club — refresh and try again.'
    return
  }

  if (localPreview.value) URL.revokeObjectURL(localPreview.value)
  localPreview.value = URL.createObjectURL(file)
  uploading.value = true

  try {
    if (isBlockScoped.value) {
      // Replace-on-upload: soft-delete the previous image so the block
      // doesn't leave orphans hanging around before publish reconciles.
      const prevId = props.imageId
      const confirmed = await blockImages.upload(clubId, props.pageSlug!, props.blockId!, file, {
        alt: props.alt,
        caption: props.caption,
      })
      if (prevId != null) {
        blockImages
          .remove(clubId, props.pageSlug!, props.blockId!, prevId)
          .catch(() => { /* ignore */ })
      }
      emit('update:modelValue', confirmed.public_url)
      emit('update:imageId', confirmed.id)
    } else {
      const confirmed = await media.uploadClubImage(clubId, file, {
        contentType: props.contentType,
      })
      emit('update:modelValue', confirmed.public_url)
    }
  } catch (err) {
    if (err instanceof ApiError) {
      error.value = err.code === 'too_many_images'
        ? 'This block already has 20 images — remove one first.'
        : err.status === 403
          ? "You don't have permission to upload images for this club."
          : (err.message || 'Upload failed')
    } else {
      error.value = err instanceof Error ? err.message : 'Upload failed'
    }
    if (localPreview.value) URL.revokeObjectURL(localPreview.value)
    localPreview.value = null
  } finally {
    uploading.value = false
  }
}

async function pickFromLibrary(image: LibraryImage): Promise<void> {
  if (uploading.value) return
  const clubId = clubStore.current?.id
  if (clubId == null || typeof clubId !== 'number') {
    error.value = 'No active club — refresh and try again.'
    return
  }

  // Close the modal right away for a snappy perceived response. The
  // backend confirm / emit can finish in the background without blocking
  // the host surface from refreshing.
  libraryOpen.value = false
  error.value = null
  uploading.value = true

  try {
    if (isBlockScoped.value) {
      // Block-scoped reuse: register a new reference row against the
      // existing Cloudflare asset. The previous image on this block (if
      // any) gets soft-deleted the same way as a fresh upload.
      const prevId = props.imageId
      const confirmed = await blockImages.confirmFromLibrary(
        clubId,
        props.pageSlug!,
        props.blockId!,
        image.cloudflare_image_id,
        { alt: props.alt, caption: props.caption },
      )
      if (prevId != null) {
        blockImages
          .remove(clubId, props.pageSlug!, props.blockId!, prevId)
          .catch(() => { /* ignore */ })
      }
      emit('update:modelValue', confirmed.public_url)
      emit('update:imageId', confirmed.id)
    } else {
      // Legacy club-scoped: parent holds the URL on its own record. Just
      // emit it — no backend call required here; the parent will PATCH.
      emit('update:modelValue', image.public_url)
    }
    if (localPreview.value) URL.revokeObjectURL(localPreview.value)
    localPreview.value = null
  } catch (err) {
    if (err instanceof ApiError) {
      // Brief 158 — the backend throws a 500 when the chosen image is
      // already linked to this block on another slot. Unique constraint
      // `page_block_images.uniq_page_block_image` collides on
      // `(club_id, page_slug, block_id, image_id)`. Translate the raw
      // SQL error into something an admin can act on until the backend
      // makes the attach idempotent.
      const details = (err as ApiError & { details?: string }).details ?? err.message ?? ''
      const isDupe = /uniq_page_block_image|Duplicate entry/i.test(String(details))
      if (isDupe) {
        error.value = "That image is already used elsewhere in this block. Pick a different image, or remove it from the other slot first."
      } else {
        error.value = err.status === 403
          ? "You don't have access to that image."
          : (err.message || 'Could not reuse that image.')
      }
    } else {
      error.value = err instanceof Error ? err.message : 'Could not reuse that image.'
    }
  } finally {
    uploading.value = false
  }
}

async function remove() {
  if (uploading.value) return
  const clubId = clubStore.current?.id
  const prevId = props.imageId

  if (localPreview.value) URL.revokeObjectURL(localPreview.value)
  localPreview.value = null
  error.value = null

  emit('update:modelValue', '')
  emit('update:imageId', null)

  if (isBlockScoped.value && typeof clubId === 'number' && prevId != null) {
    try {
      await blockImages.remove(clubId, props.pageSlug!, props.blockId!, prevId)
    } catch { /* ignore */ }
  }
}
</script>

<template>
  <div class="picker">
    <div v-if="label" class="picker__label">{{ label }}</div>

    <button
      type="button"
      class="picker__frame"
      :class="{ 'picker__frame--empty': !previewUrl, 'picker__frame--busy': uploading }"
      :style="{ aspectRatio: aspect } as any"
      :disabled="uploading"
      @click="openPicker"
    >
      <img v-if="previewUrl" :src="previewUrl" alt="" class="picker__img" />
      <div v-else class="picker__prompt">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" width="20" height="20">
          <path d="M12 5v14M5 12h14" />
        </svg>
        <span>Add image</span>
      </div>
      <span v-if="uploading" class="picker__spinner" aria-label="Uploading" />
    </button>

    <input ref="fileInput" type="file" :accept="ACCEPTED" hidden @change="onFile" />

    <div class="picker__actions">
      <button type="button" class="picker__btn" :disabled="uploading" @click="openPicker">
        {{ uploading ? 'Uploading…' : previewUrl ? 'Replace' : 'Upload new' }}
      </button>
      <button
        v-if="libraryEnabled"
        type="button"
        class="picker__btn picker__btn--ghost"
        :disabled="uploading"
        @click="libraryOpen = true"
      >
        From library
      </button>
      <button v-if="previewUrl && !uploading" type="button" class="picker__remove" @click="remove">Remove</button>
    </div>

    <div v-if="hint && !error" class="picker__hint">{{ hint }}</div>
    <div v-if="error" class="picker__error" role="alert">{{ error }}</div>

    <!-- Full-screen media library modal. Images + Videos tabs so the user
         can browse everything, even though this picker only accepts images.
         The Videos tab is `canPick={false}` — clicking shows an inline hint
         rather than emitting a pick the parent can't handle. -->
    <CrmModal
      v-if="libraryEnabled"
      :open="libraryOpen"
      eyebrow="Media library"
      title="Pick media"
      width="xl"
      @close="libraryOpen = false"
    >
      <div class="picker-modal">
        <div class="picker-modal__tabs" role="tablist">
          <button
            type="button"
            role="tab"
            class="picker-modal__tab"
            :class="{ 'picker-modal__tab--active': libraryTab === 'images' }"
            :aria-selected="libraryTab === 'images'"
            @click="libraryTab = 'images'"
          >Images</button>
          <button
            type="button"
            role="tab"
            class="picker-modal__tab"
            :class="{ 'picker-modal__tab--active': libraryTab === 'videos' }"
            :aria-selected="libraryTab === 'videos'"
            @click="libraryTab = 'videos'"
          >Videos</button>
        </div>

        <!-- Default to "all" images — the picker's own `contentType` is
             the upload slot's hint, not a browse filter. The user can
             re-filter inside the grid if they want. -->
        <ClubImageLibraryGrid
          v-if="libraryOpen && libraryTab === 'images'"
          mode="pick"
          :selected-url="modelValue ?? null"
          @pick="pickFromLibrary"
        />
        <ClubVideoLibraryGrid
          v-else-if="libraryOpen && libraryTab === 'videos'"
          mode="pick"
          :can-pick="false"
          pick-disabled-message="Videos can't be used in an image slot — switch to a video block to attach one."
        />
      </div>
    </CrmModal>
  </div>
</template>

<style scoped>
.picker { display: flex; flex-direction: column; gap: 8px; }
.picker__label { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-fog); }

.picker__frame { position: relative; width: 100%; padding: 0; background: var(--color-surface); border: 1px dashed var(--color-hairline); border-radius: 10px; overflow: hidden; cursor: pointer; color: var(--color-fog); transition: border-color 0.12s ease, background-color 0.12s ease; }
.picker__frame:hover:not(:disabled) { border-color: var(--color-accent); color: var(--color-accent); background: color-mix(in oklab, var(--color-accent) 6%, var(--color-surface)); }
.picker__frame--empty { border-style: dashed; }
.picker__frame:not(.picker__frame--empty) { border-style: solid; }
.picker__frame--busy { cursor: wait; }
.picker__img { width: 100%; height: 100%; object-fit: cover; display: block; }
.picker__prompt { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px; width: 100%; height: 100%; font-family: var(--font-body); font-size: 12px; }
.picker__spinner { position: absolute; top: 8px; right: 8px; width: 18px; height: 18px; border: 2px solid rgba(255,255,255,0.4); border-top-color: #fff; border-radius: 999px; animation: pkr-spin 0.8s linear infinite; background: rgba(0,0,0,0.35); box-sizing: border-box; }
@keyframes pkr-spin { to { transform: rotate(360deg); } }

/* `flex-wrap` so narrow sidebar embeddings (e.g. Website editor's block
 * props pane) wrap the Upload / From library / Remove row rather than
 * overflow horizontally once brief 132 added the library launcher. */
.picker__actions { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.picker__btn { padding: 7px 14px; background: var(--color-ink); color: #fff; border: 0; border-radius: 999px; font-family: var(--font-body); font-size: 12px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.picker__btn:hover:not(:disabled) { background: var(--color-graphite); }
.picker__btn:disabled { opacity: 0.5; cursor: not-allowed; }
.picker__btn--ghost { background: #fff; color: var(--color-ink); border: 1px solid var(--color-hairline); }
.picker__btn--ghost:hover:not(:disabled) { background: var(--color-surface); color: var(--color-ink); }
.picker__remove { background: transparent; border: 0; padding: 0; font-family: var(--font-body); font-size: 12px; font-weight: 500; color: var(--color-danger); cursor: pointer; }
.picker__remove:hover { text-decoration: underline; }

.picker__hint { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); }
.picker__error { padding: 8px 10px; background: #FEE2E2; color: #991B1B; border-radius: 8px; font-family: var(--font-body); font-size: 12px; }

.picker-modal { display: flex; flex-direction: column; gap: 14px; }
.picker-modal__tabs {
  display: inline-flex;
  padding: 3px;
  background: var(--color-surface);
  border: 1px solid var(--color-hairline);
  border-radius: 999px;
  align-self: flex-start;
}
.picker-modal__tab {
  padding: 7px 18px;
  background: transparent;
  border: 0;
  border-radius: 999px;
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: 600;
  color: var(--color-fog);
  cursor: pointer;
}
.picker-modal__tab--active { background: #fff; color: var(--color-ink); box-shadow: 0 1px 2px rgba(0,0,0,0.04); }
</style>
