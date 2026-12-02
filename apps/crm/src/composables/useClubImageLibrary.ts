/**
 * Club-wide image library state — brief 132.
 *
 * Shared across the "From library" tab in `ImagePicker.vue` and the
 * standalone browse screen at `/settings/images`. Each hook call is a
 * fresh local state container — don't lift to a module-level ref; two
 * surfaces open simultaneously (picker tab + Settings pane) would fight
 * over the same cursor otherwise.
 *
 * Load patterns:
 *   await lib.load({ contentType: 'gallery' })           // first page, replaces
 *   await lib.load({ contentType: 'gallery', append: true })  // next page
 *
 * Delete returns the backend's refs-aware outcome without throwing on
 * 409 — callers switch on `outcome.ok` to drive the walk-through UI.
 */
import { computed, ref } from 'vue'
import {
  imageLibrary,
  ApiError,
  type LibraryImage,
  type ImageLibraryDeleteOutcome,
} from '@torny/api-client'

export interface LoadOpts {
  /** Comma-separated string or array. Omit / empty for all content types. */
  contentType?: string | string[]
  search?: string
  /** Fetch the next page keyed on `nextCursor` and append; otherwise replace. */
  append?: boolean
  signal?: AbortSignal
}

export function useClubImageLibrary(clubId: () => number | null) {
  const images = ref<LibraryImage[]>([])
  const nextCursor = ref<string | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)

  const hasMore = computed(() => nextCursor.value !== null)
  const isEmpty = computed(() => !loading.value && images.value.length === 0)

  async function load(opts: LoadOpts = {}): Promise<void> {
    const cid = clubId()
    if (cid == null) {
      error.value = 'No active club — refresh and try again.'
      return
    }
    loading.value = true
    error.value = null
    try {
      const page = await imageLibrary.list(
        cid,
        {
          cursor: opts.append ? nextCursor.value : null,
          limit: 48,
          content_type: opts.contentType,
          search: opts.search,
        },
        { signal: opts.signal },
      )
      images.value = opts.append ? [...images.value, ...page.images] : page.images
      nextCursor.value = page.nextCursor
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
      error.value = err instanceof ApiError
        ? err.message
        : err instanceof Error ? err.message : 'Could not load the library.'
    } finally {
      loading.value = false
    }
  }

  /**
   * Hits DELETE /library/images/:cfid. Returns the refs-aware outcome
   * without throwing on 409 — switch on `outcome.ok` to drive the modal.
   * Removes the local row on 204 so grids don't need a follow-up refetch.
   *
   * Non-409 errors still throw as ApiError; callers wrap in try/catch.
   */
  async function deleteImage(cloudflareImageId: string): Promise<ImageLibraryDeleteOutcome> {
    const cid = clubId()
    if (cid == null) throw new Error('No active club')

    try {
      const outcome = await imageLibrary.remove(cid, cloudflareImageId)
      if (outcome.ok) {
        images.value = images.value.filter((img) => img.cloudflare_image_id !== cloudflareImageId)
      }
      return outcome
    } catch (err) {
      // Idempotency: a racy second delete after a successful prior one
      // returns 403 or 404 depending on tenancy collapse. Treat either as
      // already-gone so the grid converges without a scary toast.
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        images.value = images.value.filter((img) => img.cloudflare_image_id !== cloudflareImageId)
        return { ok: true }
      }
      throw err
    }
  }

  /**
   * Local optimistic bump — call after a block/setting consumer successfully
   * unlinks a reference, so the live `use_count` + `sources[]` on the picker
   * grid reflect the state the backend will return on the next fetch without
   * a full round-trip. The confirm-delete modal uses this to walk the list.
   */
  function dropSource(cloudflareImageId: string, predicate: (src: LibraryImage['sources'][number]) => boolean): void {
    const idx = images.value.findIndex((img) => img.cloudflare_image_id === cloudflareImageId)
    if (idx < 0) return
    const img = images.value[idx]!
    const nextSources = img.sources.filter((src) => !predicate(src))
    if (nextSources.length === img.sources.length) return
    images.value.splice(idx, 1, {
      ...img,
      sources: nextSources,
      use_count: Math.max(0, img.use_count - (img.sources.length - nextSources.length)),
    })
  }

  return {
    images,
    nextCursor,
    loading,
    error,
    hasMore,
    isEmpty,
    load,
    deleteImage,
    dropSource,
  }
}
