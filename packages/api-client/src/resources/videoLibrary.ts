// Club-wide video library — brief 133 live. Sibling to imageLibrary.
//
// Two endpoints on VENUE_BASE (TornyVenueStack):
//   GET    /clubs/{club_id}/library/videos                       — paginated list
//   DELETE /clubs/{club_id}/library/videos?backend=&id=          — query-param delete
//
// DELETE is query-param rather than path-segment because `r2_key` values
// contain slashes that would collide with API Gateway path matching.
// Block-video confirm (which now accepts `original_filename` per brief 133)
// stays on CRM_BASE — see blockVideos.ts.
//
// Backend unions `page_block_videos` + any R2-backed `video_assets` row,
// identifying each row by the composite (backend, backend_id). `use_count`
// counts live refs only; only `block` is emitted as a `kind` today.

import { VENUE_BASE } from '../config'
import { ApiError, authedFetch } from '../http'

// ── Types ─────────────────────────────────────────────────────────

export type VideoBackend = 'r2' | 'cloudflare_stream'
export type VideoProcessStatus = 'pending' | 'ready' | 'failed'

/** Where a library video is currently wired. Only `block` emits today;
 *  future consumers (e.g. tournament hero videos) would land here. */
export type LibraryVideoSource =
  | { kind: 'block'; page_slug: string; block_id: string }

export interface LibraryVideo {
  backend: VideoBackend
  /** `cloudflare_video_id` for Stream rows, `r2_key` for R2 rows. */
  backend_id: string
  /** Trust this as emitted — HLS .m3u8 on Stream, direct CDN URL on R2. */
  playback_url: string
  thumbnail_url: string
  title: string
  caption: string
  /** From the earliest ref. NULL for pre-migration uploads. */
  original_filename: string | null
  /** R2 only; null on Stream rows. */
  mime_type: string | null
  duration_seconds: number | null
  size_bytes: number | null
  width: number | null
  height: number | null
  process_status: VideoProcessStatus
  first_uploaded_at: string
  last_used_at: string
  /** Count of live consumer refs. Matches `sources.length`. */
  use_count: number
  sources: LibraryVideoSource[]
}

export interface ListParams {
  cursor?: string | null
  limit?: number
  /** Comma-separated on the wire. Pass an array; the resource joins it. */
  backend?: VideoBackend | VideoBackend[]
  process_status?: VideoProcessStatus | VideoProcessStatus[]
  search?: string
}

export interface ListResponse {
  videos: LibraryVideo[]
  /** `null` when exhausted. Feed back into the next call as `cursor`. */
  nextCursor: string | null
}

/**
 * Normalised DELETE outcome. `ok: true` = 204; `ok: false` + `code: 'video_in_use'`
 * = 409 with the refs payload. Other errors still throw via ApiError.
 */
export type DeleteOutcome =
  | { ok: true }
  | { ok: false; code: 'video_in_use'; use_count: number; sources: LibraryVideoSource[] }

interface Envelope<T> {
  status: 'success'
  message?: string
  data: T
}

// ── Endpoints ─────────────────────────────────────────────────────

function joinCsv(value: string | string[]): string {
  return Array.isArray(value) ? value.join(',') : value
}

function buildListUrl(clubId: number, params: ListParams): string {
  const qs = new URLSearchParams()
  if (params.cursor) qs.set('cursor', params.cursor)
  if (params.limit !== undefined) qs.set('limit', String(params.limit))
  if (params.backend !== undefined) {
    const v = joinCsv(params.backend)
    if (v.length > 0) qs.set('backend', v)
  }
  if (params.process_status !== undefined) {
    const v = joinCsv(params.process_status)
    if (v.length > 0) qs.set('process_status', v)
  }
  if (params.search !== undefined && params.search.length > 0) {
    qs.set('search', params.search)
  }
  const tail = qs.toString()
  return tail.length > 0
    ? `${VENUE_BASE}/clubs/${clubId}/library/videos?${tail}`
    : `${VENUE_BASE}/clubs/${clubId}/library/videos`
}

/**
 * GET /clubs/{club_id}/library/videos — paginated list of every video the
 * club has uploaded, keyed on composite (backend, backend_id).
 *
 * Any authed member of the club can read. `player` → 403.
 */
export async function list(
  clubId: number,
  params: ListParams = {},
  opts: { signal?: AbortSignal } = {},
): Promise<ListResponse> {
  const res = await authedFetch<Envelope<ListResponse>>(
    buildListUrl(clubId, params),
    { method: 'GET', signal: opts.signal },
  )
  return res.data
}

/**
 * DELETE /clubs/{club_id}/library/videos?backend=&id=
 *
 * Query-param delete (not path-segment) — r2_key contains slashes. Returns
 * a discriminated result:
 *   - `{ ok: true }` on 204.
 *   - `{ ok: false, code: 'video_in_use', ... }` on 409 with the refs payload.
 *
 * Other errors (401, 403, 400, 5xx) throw as ApiError.
 */
export async function remove(
  clubId: number,
  backend: VideoBackend,
  backendId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<DeleteOutcome> {
  const url =
    `${VENUE_BASE}/clubs/${clubId}/library/videos` +
    `?backend=${encodeURIComponent(backend)}&id=${encodeURIComponent(backendId)}`
  try {
    await authedFetch<null>(url, { method: 'DELETE', signal: opts.signal })
    return { ok: true }
  } catch (err) {
    if (err instanceof ApiError && err.status === 409 && err.code === 'video_in_use') {
      const data = (err.body?.data ?? {}) as { use_count?: number; sources?: LibraryVideoSource[] }
      return {
        ok: false,
        code: 'video_in_use',
        use_count: data.use_count ?? 0,
        sources: data.sources ?? [],
      }
    }
    throw err
  }
}
