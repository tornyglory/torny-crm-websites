// Bulk member import — POST /clubs/:clubId/members/import/{preview,commit}.
// See docs/backend-briefs/09-bulk-member-import-live.md for the contract.
//
// The endpoints live on CRM_BASE and require a JWT with owner/admin role
// on the target club.

import { CRM_BASE } from '../config'
import { authedFetch } from '../http'
import type { FacetAvailability } from './customFacets'

// ── Types (mirrors brief 09 §9) ────────────────────────────────

export type ImportResolution =
  | 'linked'
  | 'relinked'
  | 'skipped'
  | 'invited'
  | 'stub_created'
  | 'error'

export type ImportErrorCode =
  | 'invalid_email'
  | 'invalid_phone'
  | 'duplicate_in_csv'
  | 'missing_required'
  | 'conflict'
  | 'invalid_dob'

export type NewUserStrategy = 'invite' | 'stub'

export interface ConflictCandidate {
  userId: number
  matchedVia: string
  name: string
  avatarUrl: string | null
}

export interface PreviewRowError {
  code: ImportErrorCode
  message: string
  candidates?: ConflictCandidate[]
}

export interface PreviewRowWarning {
  code: string
  message: string
}

export interface PreviewRow {
  rowNumber: number
  email: string | null
  phone: string | null
  displayName: string | null
  resolution: ImportResolution
  matchedUserId: number | null
  matchedVia: 'email' | 'phone' | 'none'
  existingName: string | null
  existingAvatar: string | null
  phoneMismatch: boolean
  emailMismatch: boolean
  warnings?: PreviewRowWarning[]
  error: PreviewRowError | null
  /** Brief 148 — facet values the backend validated for this row.
   *  Scalar for single-value facets; `string[]` for multi_select /
   *  checkboxes. Omitted when the row had no facet columns mapped.
   *  Bad values + unknown slugs surface in `warnings` and are
   *  stripped from this object (the row still commits). */
  facetValues?: Record<string, string | string[]>
}

export interface PreviewSummary {
  totalRows: number
  willSkip: number
  willLink: number
  willRelink: number
  willInvite: number
  willStub: number
  errors: number
}

export interface PreviewResult {
  importId: number
  expiresInMinutes: number
  newUserStrategy: NewUserStrategy
  summary: PreviewSummary
  rows: PreviewRow[]
  /** Brief 148 — the facet schema for this club. Lets the mapper
   *  surface facets as destination options and the row list render
   *  friendly labels for mapped facet values. Omitted on older
   *  backends; FE falls back to a separate `customFacets.listFacets`
   *  call when absent. */
  facetsAvailable?: FacetAvailability[]
}

export interface CommitRowResult {
  rowNumber: number
  resolution: ImportResolution
  stubUserId?: number
  failed?: boolean
  message?: string
}

export interface CommitResult {
  importId: number
  committed: boolean
  replayed: boolean
  actualCounts: {
    linked: number
    relinked: number
    invited: number
    stubCreated: number
    skipped: number
    failed: number
  }
  notificationsFired: {
    pushSent: number
    emailsSent: number
  }
  rows: CommitRowResult[]
}

// ── Request payloads ───────────────────────────────────────────

export interface PreviewRowInput {
  rowNumber: number
  email?: string
  phone?: string
  firstName?: string
  lastName?: string
  dob?: string
  membershipType?: string
  /** Brief 148 — raw CSV cell value per facet slug the admin mapped.
   *  Scalar for single-value facets; `string[]` for multi_select /
   *  checkboxes. Bad values warn but don't error — the row still
   *  commits with the valid facet subset. Unknown slugs warn + are
   *  ignored (not a programming error if the admin's upload lags a
   *  facet rename). Omit entirely for rows with zero mapped facet
   *  columns. */
  facetValues?: Record<string, string | string[]>
}

export interface PreviewInput {
  rows: PreviewRowInput[]
  newUserStrategy?: NewUserStrategy
  originalFilename?: string
}

// ── Envelope ───────────────────────────────────────────────────

interface Envelope<T> {
  status: 'success'
  message?: string
  data: T
}

// ── Endpoints ──────────────────────────────────────────────────

/** POST /clubs/:clubId/members/import/preview — dry-run analysis. */
export async function preview(
  clubId: number,
  input: PreviewInput,
  opts: { signal?: AbortSignal } = {},
): Promise<PreviewResult> {
  const res = await authedFetch<Envelope<PreviewResult>>(
    `${CRM_BASE}/clubs/${clubId}/members/import/preview`,
    {
      method: 'POST',
      body: JSON.stringify(input),
      signal: opts.signal,
    },
  )
  return res.data
}

/** POST /clubs/:clubId/members/import/commit — apply the preview plan. */
export async function commit(
  clubId: number,
  importId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<CommitResult> {
  const res = await authedFetch<Envelope<CommitResult>>(
    `${CRM_BASE}/clubs/${clubId}/members/import/commit`,
    {
      method: 'POST',
      body: JSON.stringify({ importId }),
      signal: opts.signal,
    },
  )
  return res.data
}
