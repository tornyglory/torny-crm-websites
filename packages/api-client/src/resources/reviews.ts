// Club reviews — brief 138.
//
// Admin CRUD + a public "leave a review" endpoint. Reviews feed the
// Reviews content block's aggregate score + card list; the `/site`
// payload also carries them so the public FE doesn't need a second
// fetch.
//
// Routes land on VENUE_BASE (same stack as brief 132 image library,
// brief 137 contact map — CrmStack is at the CFN 500-resource cap).
// Same JWT + authorizer as every other authed endpoint.
//
// Error codes follow the "422 field_error" convention — see brief
// 138 §4 for the full matrix.

import { VENUE_BASE } from '../config'
import { ApiError, authedFetch, publicFetch } from '../http'

// ── Types ─────────────────────────────────────────────────────────

/** Where a review surfaced from. Admin-authored is the current
 *  default; external sources are reserved for a future brief that
 *  wires Google Business / Facebook OAuth. */
export type ReviewSource = 'admin' | 'public_form' | 'google' | 'facebook' | 'torny'

/** Visibility state. `pending` = awaiting moderation (public form
 *  submissions); `published` = live on the public site; `hidden` =
 *  admin-suppressed (kept for audit, not shown). */
export type ReviewStatus = 'pending' | 'published' | 'hidden'

/**
 * A single club review. The FE's `ReviewItem` content-blocks type is a
 * subset of this — the resource shape carries extra admin-only fields
 * (status, moderation metadata). Mapping happens in the CRM layer.
 */
export interface ClubReview {
  id: number
  club_id: number
  author: string
  author_role: string | null
  author_email: string | null
  author_avatar_url: string | null
  pull_quote: string | null
  body: string
  /** 1..5 integer or half-step. NULL = no rating given (e.g. a
   *  written-only testimonial). */
  rating: number | null
  source: ReviewSource
  /** Free-text label shown on the FE's source chip — "Google",
   *  "Facebook", "Torny". Derived server-side from `source` when the
   *  admin hasn't supplied a custom one. */
  source_label: string | null
  /** ISO 8601 date the review event happened — e.g. the Google
   *  review's `createTime`, or the admin's entered date. Separate
   *  from `created_at` which is when the row was persisted. */
  review_date: string | null
  status: ReviewStatus
  /** Pretty human date label admins can override — "3 weeks ago",
   *  "Member since 2008", "October 2026". When NULL the FE formats
   *  `review_date` with its own date library. */
  date_label: string | null
  created_at: string
  updated_at: string
}

/** Aggregate stats computed server-side over every `published` review
 *  for the club. Delivered on `/site` so the block can render the big
 *  score without walking the list. */
export interface ClubReviewAggregate {
  /** Mean rating across published reviews with non-null `rating`.
   *  NULL when no rated reviews exist (block hides the score stat). */
  average_rating: number | null
  /** Count of published reviews, regardless of whether they have a
   *  rating. Shown as "Based on {N} reviews". */
  review_count: number
}

export interface ListParams {
  /** When omitted, admin list returns every status so the CRM can show
   *  moderation queues. Pass `'published'` to preview what the public
   *  site sees. */
  status?: ReviewStatus | 'all'
  cursor?: string | null
  limit?: number
  /** Case-insensitive match against author / body. */
  search?: string
}

export interface ListResponse {
  reviews: ClubReview[]
  aggregate: ClubReviewAggregate
  nextCursor: string | null
}

export interface CreateReviewInput {
  author: string
  author_role?: string | null
  author_email?: string | null
  author_avatar_url?: string | null
  pull_quote?: string | null
  body: string
  rating?: number | null
  source?: ReviewSource
  source_label?: string | null
  review_date?: string | null
  date_label?: string | null
  /** Defaults to `'published'` when admin creates (they're trusted);
   *  the public endpoint ignores this and always creates `pending`. */
  status?: ReviewStatus
}

export type UpdateReviewInput = Partial<CreateReviewInput>

/** Public "leave a review" submission. Rate-limited by IP server-side;
 *  always lands as `status: 'pending'` for admin moderation. */
export interface SubmitReviewInput {
  author: string
  author_email?: string | null
  body: string
  rating?: number | null
  /** Optional honeypot — admins see submissions with a filled hp as
   *  obvious spam; backend auto-rejects them. Keep the field name
   *  stable; brief 138 §3.3 documents the convention. */
  hp?: string
}

export interface SubmitReviewResult {
  id: number
  status: 'pending'
}

/** Admin-facing error codes. See brief 138 §4 for the full matrix. */
export type ReviewErrorCode =
  | 'author_required'
  | 'author_too_long'
  | 'body_required'
  | 'body_too_long'
  | 'rating_invalid'
  | 'review_not_found'
  | 'status_invalid'
  | 'source_invalid'
  | 'source_label_too_long'
  | 'rate_limited'
  | 'spam_rejected'

interface Envelope<T> {
  status: 'success'
  message?: string
  data: T
}

// ── Admin endpoints ───────────────────────────────────────────────

function buildListUrl(clubId: number, params: ListParams): string {
  const qs = new URLSearchParams()
  if (params.status !== undefined) qs.set('status', params.status)
  if (params.cursor) qs.set('cursor', params.cursor)
  if (params.limit !== undefined) qs.set('limit', String(params.limit))
  if (params.search !== undefined && params.search.length > 0) {
    qs.set('search', params.search)
  }
  const tail = qs.toString()
  return tail.length > 0
    ? `${VENUE_BASE}/clubs/${clubId}/reviews?${tail}`
    : `${VENUE_BASE}/clubs/${clubId}/reviews`
}

/** GET /clubs/{club_id}/reviews — paginated list for the CRM. */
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

/** POST /clubs/{club_id}/reviews — create a review. */
export async function create(
  clubId: number,
  input: CreateReviewInput,
  opts: { signal?: AbortSignal } = {},
): Promise<ClubReview> {
  const res = await authedFetch<Envelope<ClubReview>>(
    `${VENUE_BASE}/clubs/${clubId}/reviews`,
    { method: 'POST', body: JSON.stringify(input), signal: opts.signal },
  )
  return res.data
}

/** PATCH /clubs/{club_id}/reviews/{id} — partial update. */
export async function update(
  clubId: number,
  reviewId: number,
  input: UpdateReviewInput,
  opts: { signal?: AbortSignal } = {},
): Promise<ClubReview> {
  const res = await authedFetch<Envelope<ClubReview>>(
    `${VENUE_BASE}/clubs/${clubId}/reviews/${reviewId}`,
    { method: 'PATCH', body: JSON.stringify(input), signal: opts.signal },
  )
  return res.data
}

/** DELETE /clubs/{club_id}/reviews/{id} — hard delete. For "hide but
 *  keep for audit", patch `status: 'hidden'` instead. */
export async function remove(
  clubId: number,
  reviewId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<void> {
  await authedFetch<null>(
    `${VENUE_BASE}/clubs/${clubId}/reviews/${reviewId}`,
    { method: 'DELETE', signal: opts.signal },
  )
}

// ── Public endpoint ───────────────────────────────────────────────

/**
 * POST /public/clubs/{slug}/reviews — "leave a review" form. Always
 * lands as `status: 'pending'` — admins moderate in the CRM before
 * the review surfaces on the public site.
 *
 * Returns 429 `rate_limited` when the IP has exceeded 3 submissions
 * per hour (see brief 138 §3.2); surfaced as ApiError.
 */
export async function submit(
  clubSlug: string,
  input: SubmitReviewInput,
  opts: { signal?: AbortSignal } = {},
): Promise<SubmitReviewResult> {
  try {
    const res = await publicFetch<Envelope<SubmitReviewResult>>(
      `${VENUE_BASE}/public/clubs/${encodeURIComponent(clubSlug)}/reviews`,
      { method: 'POST', body: JSON.stringify(input), signal: opts.signal },
    )
    return res.data
  } catch (err) {
    // Surface `spam_rejected` as-is so the FE can show a friendly
    // "we've received your feedback" message rather than a scary
    // 422 — honeypot submissions get the same UX as real ones to
    // avoid tipping off bots.
    if (err instanceof ApiError && err.status === 422 && err.code === 'spam_rejected') {
      return { id: 0, status: 'pending' }
    }
    throw err
  }
}
