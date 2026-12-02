/**
 * Club-wide video library state — brief 133.
 *
 * Sibling to `useClubImageLibrary`. Videos are identified by the composite
 * `(backend, backend_id)` — we do NOT dedup to one key client-side,
 * because the two backends emit different playback URL shapes and don't
 * map 1:1. Delete takes both.
 *
 * Each hook call is a fresh local state container. Don't lift to module
 * scope — picker modal + Settings pane open simultaneously and fighting
 * over a shared cursor would be nasty.
 */
import { computed, ref } from 'vue'
import {
  videoLibrary,
  ApiError,
  type LibraryVideo,
  type VideoBackend,
  type VideoLibraryDeleteOutcome,
  type VideoProcessStatus,
} from '@torny/api-client'

export interface LoadOpts {
  backend?: VideoBackend | VideoBackend[]
  process_status?: VideoProcessStatus | VideoProcessStatus[]
  search?: string
  /** Fetch the next page keyed on `nextCursor` and append; otherwise replace. */
  append?: boolean
  signal?: AbortSignal
}

/** Stable key for a library video — pairs of (backend, id) are globally unique. */
export function videoKey(video: Pick<LibraryVideo, 'backend' | 'backend_id'>): string {
  return `${video.backend}:${video.backend_id}`
}

export function useClubVideoLibrary(clubId: () => number | null) {
  const videos = ref<LibraryVideo[]>([])
  const nextCursor = ref<string | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)

  const hasMore = computed(() => nextCursor.value !== null)
  const isEmpty = computed(() => !loading.value && videos.value.length === 0)

  async function load(opts: LoadOpts = {}): Promise<void> {
    const cid = clubId()
    if (cid == null) {
      error.value = 'No active club — refresh and try again.'
      return
    }
    loading.value = true
    error.value = null
    try {
      const page = await videoLibrary.list(
        cid,
        {
          cursor: opts.append ? nextCursor.value : null,
          limit: 24,
          backend: opts.backend,
          process_status: opts.process_status,
          search: opts.search,
        },
        { signal: opts.signal },
      )
      videos.value = opts.append ? [...videos.value, ...page.videos] : page.videos
      nextCursor.value = page.nextCursor
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
      error.value = err instanceof ApiError
        ? err.message
        : err instanceof Error ? err.message : 'Could not load the video library.'
    } finally {
      loading.value = false
    }
  }

  /**
   * DELETE /library/videos?backend=&id= — returns the refs-aware outcome
   * without throwing on 409. Removes the local row on 204 so grids don't
   * need a follow-up refetch. Other errors throw as ApiError for callers
   * to surface. 403/404 after a prior successful delete are treated as
   * already-gone (idempotent retry).
   */
  async function deleteVideo(
    backend: VideoBackend,
    backendId: string,
  ): Promise<VideoLibraryDeleteOutcome> {
    const cid = clubId()
    if (cid == null) throw new Error('No active club')

    try {
      const outcome = await videoLibrary.remove(cid, backend, backendId)
      if (outcome.ok) {
        videos.value = videos.value.filter(
          (v) => !(v.backend === backend && v.backend_id === backendId),
        )
      }
      return outcome
    } catch (err) {
      if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
        videos.value = videos.value.filter(
          (v) => !(v.backend === backend && v.backend_id === backendId),
        )
        return { ok: true }
      }
      throw err
    }
  }

  return {
    videos,
    nextCursor,
    loading,
    error,
    hasMore,
    isEmpty,
    load,
    deleteVideo,
  }
}
