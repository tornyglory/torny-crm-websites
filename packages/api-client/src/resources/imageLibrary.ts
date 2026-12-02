// Club-wide image library — brief 132 live.
//
// Two endpoints on VENUE_BASE (TornyVenueStack — brief 132 overflowed off
// the CRM stack, which is at the CFN 500-resource cap):
//   GET    /clubs/{club_id}/library/images                        — paginated list
//   DELETE /clubs/{club_id}/library/images/{cloudflare_image_id}  — refs-aware delete
//
// Same JWT + authorizer as every other authed endpoint; only the hostname
// differs. The block-images `confirm` endpoint (which now accepts
// `reuse_from_library` + `original_filename` per brief 132 §3) stays on
// CRM_BASE — see blockImages.ts.
//
// Backend unions `images` (generic uploads) + `page_block_images` (block uploads),
// deduped by `cloudflare_image_id`. `use_count` counts live refs only.

import { VENUE_BASE } from '../config'
import { ApiError, authedFetch } from '../http'

// ── Types ─────────────────────────────────────────────────────────

/**
 * Where a library image is currently wired. Each `kind` carries the fields the
 * delete walk-through needs to issue the matching unlink PATCH / DELETE.
 */
export type LibrarySource =
  | { kind: 'block'; page_slug: string; block_id: string }
  | { kind: 'club_setting'; field: 'logo_url' | 'favicon_url' | (string & {}) }
  | { kind: 'venue_package'; package_id: number; field: 'hero_image_url' | (string & {}) }
  // Reserved for brief 125 — surfaces when tournament heroes ship.
  | { kind: 'tournament'; tournament_id: number; field: string }

export interface LibraryImage {
  cloudflare_image_id: string
  public_url: string
  thumbnail_url: string
  /** Distinct `content_type` values across all live refs, stable-sorted. */
  content_types: string[]
  /** Most-recent non-empty alt across refs. Empty string when none set. */
  alt: string
  /** Most-recent non-empty caption across refs. Empty string when none set. */
  caption: string
  /** From the earliest ref. NULL for pre-migration uploads. */
  original_filename: string | null
  first_uploaded_at: string
  last_used_at: string
  /** Count of live consumer refs. Matches `sources.length`. */
  use_count: number
  sources: LibrarySource[]
}

export interface ListParams {
  cursor?: string | null
  limit?: number
  /** Comma-separated on the wire. Pass an array; the resource joins it. */
  content_type?: string | string[]
  search?: string
}

export interface ListResponse {
  images: LibraryImage[]
  /** `null` when exhausted. Feed back into the next call as `cursor`. */
  nextCursor: string | null
}

/**
 * Normalised DELETE outcome. `ok: true` = 204; `ok: false` + `code: 'image_in_use'`
 * = 409 with the refs payload. Other errors still throw via ApiError.
 */
export type DeleteOutcome =
  | { ok: true }
  | { ok: false; code: 'image_in_use'; use_count: number; sources: LibrarySource[] }

interface Envelope<T> {
  status: 'success'
  message?: string
  data: T
}

// ── Endpoints ─────────────────────────────────────────────────────

function buildListUrl(clubId: number, params: ListParams): string {
  const qs = new URLSearchParams()
  if (params.cursor) qs.set('cursor', params.cursor)
  if (params.limit !== undefined) qs.set('limit', String(params.limit))
  if (params.content_type !== undefined) {
    const value = Array.isArray(params.content_type)
      ? params.content_type.join(',')
      : params.content_type
    if (value.length > 0) qs.set('content_type', value)
  }
  if (params.search !== undefined && params.search.length > 0) {
    qs.set('search', params.search)
  }
  const tail = qs.toString()
  return tail.length > 0
    ? `${VENUE_BASE}/clubs/${clubId}/library/images?${tail}`
    : `${VENUE_BASE}/clubs/${clubId}/library/images`
}

/**
 * GET /clubs/{club_id}/library/images — paginated list of every image the
 * club has uploaded, deduped by `cloudflare_image_id`.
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
 * DELETE /clubs/{club_id}/library/images/{cloudflare_image_id} — refs-aware.
 *
 * Returns a discriminated result:
 *   - `{ ok: true }` when the asset was deleted (204).
 *   - `{ ok: false, code: 'image_in_use', ... }` when at least one live ref
 *     remains (409). The caller walks `sources[]` and clears each
 *     reference, then retries this call.
 *
 * Other errors (401, 403, 400, 404, 5xx) throw as ApiError for the caller
 * to surface normally.
 */
export async function remove(
  clubId: number,
  cloudflareImageId: string,
  opts: { signal?: AbortSignal } = {},
): Promise<DeleteOutcome> {
  try {
    await authedFetch<null>(
      `${VENUE_BASE}/clubs/${clubId}/library/images/${encodeURIComponent(cloudflareImageId)}`,
      { method: 'DELETE', signal: opts.signal },
    )
    return { ok: true }
  } catch (err) {
    // 409 image_in_use is a normal flow signal — surface it as data so the
    // delete UI can render the unlink walk-through without catching an
    // exception. Every other status still throws.
    if (err instanceof ApiError && err.status === 409 && err.code === 'image_in_use') {
      const data = (err.body?.data ?? {}) as { use_count?: number; sources?: LibrarySource[] }
      return {
        ok: false,
        code: 'image_in_use',
        use_count: data.use_count ?? 0,
        sources: data.sources ?? [],
      }
    }
    throw err
  }
}
