// Member segments — saved filter queries over the roster.
//
// Backend brief 149 (live). Routes live on the Venue API, not the CRM
// stack (CRM hit the CloudFormation 500-resource cap).
//
//   GET    /clubs/{id}/segments              admin+  list
//   POST   /clubs/{id}/segments              admin+  create
//   GET    /clubs/{id}/segments/{sid}        admin+  single
//   PATCH  /clubs/{id}/segments/{sid}        admin+  rename / replace filter
//   DELETE /clubs/{id}/segments/{sid}        admin+  soft delete
//
// `filters` matches `ListRosterParams` 1:1 so the same JSON that
// persists as a segment can be posted straight at `GET /clubs/:id/members`
// or at the bulk-email endpoint's `recipients.filter` field.

import { VENUE_BASE } from '../config'
import { authedFetch } from '../http'
import type { ListRosterParams } from './members'

// ── Types ─────────────────────────────────────────────────────────

/** Segment filter payload. Thin alias so callers import the right name,
 *  but the shape is literally `ListRosterParams` — any field the roster
 *  endpoint accepts can be persisted in a segment. */
export type SegmentFilters = ListRosterParams

export interface SegmentCreatedBy {
  user_id: number
  name: string | null
}

export interface Segment {
  segment_id: number
  name: string
  filters: SegmentFilters
  created_by: SegmentCreatedBy
  /** ISO 8601 UTC. */
  created_at: string
  /** ISO 8601 UTC. Jumps on every rename / filter replace — the server
   *  orders the list by this field DESC so most-recently-touched floats
   *  to the top. */
  updated_at: string
}

/** POST / PATCH shared input. For PATCH, send only what's changing —
 *  `{ name }`, `{ filters }`, or both. Empty patch returns `400
 *  empty_patch`. */
export interface SegmentWriteInput {
  name?: string
  filters?: SegmentFilters
}

/** Brief 149 §4 error codes. 400s and 409s echo as
 *  `{ status: 'error', code, message, slug?, season_id? }`. Resolve +
 *  surface by code; the two optional fields narrow the offender for
 *  facet-slug + season-id errors. */
export type SegmentErrorCode =
  | 'name_missing'
  | 'name_too_long'
  | 'invalid_filter_shape'
  | 'invalid_facet_slug'
  | 'invalid_season_id'
  | 'invalid_sort'
  | 'empty_patch'
  | 'bad_json'
  | 'bad_params'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'name_in_use'

// ── Envelope ──────────────────────────────────────────────────────

interface Envelope<T> {
  status: 'success'
  message?: string
  data: T
}

// ── Endpoints ─────────────────────────────────────────────────────

/** GET /clubs/{cid}/segments — admin+ list. Active rows only, ordered
 *  by `updated_at DESC`. */
export async function list(
  clubId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<Segment[]> {
  const res = await authedFetch<Envelope<{ segments: Segment[] }>>(
    `${VENUE_BASE}/clubs/${clubId}/segments`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data.segments
}

/** GET /clubs/{cid}/segments/{sid}. */
export async function get(
  clubId: number,
  segmentId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<Segment> {
  const res = await authedFetch<Envelope<Segment>>(
    `${VENUE_BASE}/clubs/${clubId}/segments/${segmentId}`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data
}

/** POST /clubs/{cid}/segments — admin+ create. 409 `name_in_use` on
 *  case-insensitive name collision. */
export async function create(
  clubId: number,
  input: { name: string; filters: SegmentFilters },
  opts: { signal?: AbortSignal } = {},
): Promise<Segment> {
  const res = await authedFetch<Envelope<Segment>>(
    `${VENUE_BASE}/clubs/${clubId}/segments`,
    {
      method: 'POST',
      body: JSON.stringify(input),
      signal: opts.signal,
    },
  )
  return res.data
}

/** PATCH /clubs/{cid}/segments/{sid} — partial update. Send `name`,
 *  `filters`, or both. Omitting both returns `400 empty_patch`. */
export async function patch(
  clubId: number,
  segmentId: number,
  input: SegmentWriteInput,
  opts: { signal?: AbortSignal } = {},
): Promise<Segment> {
  const res = await authedFetch<Envelope<Segment>>(
    `${VENUE_BASE}/clubs/${clubId}/segments/${segmentId}`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
      signal: opts.signal,
    },
  )
  return res.data
}

/** DELETE /clubs/{cid}/segments/{sid} — soft delete. 204, no body. The
 *  name becomes immediately reusable on a fresh create. */
export async function remove(
  clubId: number,
  segmentId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<void> {
  await authedFetch<Envelope<null>>(
    `${VENUE_BASE}/clubs/${clubId}/segments/${segmentId}`,
    { method: 'DELETE', signal: opts.signal },
  )
}
