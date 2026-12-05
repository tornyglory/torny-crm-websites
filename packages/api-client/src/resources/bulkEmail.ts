// Bulk email — SES migration (backend brief follow-up to §45 email templates).
//
// POST /clubs/{club_id}/members/bulk-email
//
// Composed in the CRM as raw `body_html` + `subject`; the server wraps every
// message in the club's saved header/footer from the email-template resource
// and substitutes {{tokens}} per recipient.
//
// URL host: bulk-email migrated to the CRM API host ahead of the rest of
// the media stack, so it rides on its own base (BULK_EMAIL_BASE). Same JWT.

import { BULK_EMAIL_BASE } from '../config'
import { authedFetch } from '../http'

// ── Recipient selection ───────────────────────────────────────────

/** Send to an explicit list of user IDs. */
export interface BulkEmailRecipientsIds {
  mode: 'ids'
  user_ids: number[]
}

/** Send to everyone matching a roster filter. Same shape as
 *  `ListRosterParams` on the members resource — server resolves the
 *  filter to a concrete recipient list at send time.
 *
 *  Brief 149 §5 confirms the backend accepts the same filter JSON that
 *  segments persist, so the shape here mirrors `SegmentFilters`: tier +
 *  season + facets + lead + exclude-revoked, not just status/role/search. */
export interface BulkEmailRecipientsFilter {
  mode: 'filter'
  filter: {
    /** Brief 145 collapses `prospect | visitor` into `lead` server-side;
     *  legacy aliases retained in the union so a segment stored
     *  pre-migration still typechecks when applied as recipients. */
    status?: 'all' | 'active' | 'pending' | 'lapsed' | 'lead' | 'prospect' | 'visitor'
    role?: 'owner' | 'admin' | 'member' | 'player'
    search?: string
    membership_type_slug?: string | string[]
    season_id?: number
    exclude_revoked?: boolean
    facets?: Record<string, string[]>
  }
}

export type BulkEmailRecipients = BulkEmailRecipientsIds | BulkEmailRecipientsFilter

// ── Request / response ────────────────────────────────────────────

/** Brief 131 — controls whether the server wraps `body_html` in the
 *  club's saved header + footer (`"branded"`, the default) or skips the
 *  chrome and sends `body_html` + personal signature as a Gmail-style
 *  one-to-one (`"plain"`). Omit the field to inherit the branded
 *  default without noising up request logs with `template_mode:
 *  undefined`. */
export type BulkEmailTemplateMode = 'branded' | 'plain'

export interface BulkEmailInput {
  /** Subject line — `{{tokens}}` substituted per-recipient. */
  subject: string
  /** HTML body — `{{tokens}}` substituted per-recipient. Server wraps
   *  in the club's saved header + footer when `template_mode` is
   *  `"branded"` (default) or omitted; sent as-is in `"plain"` mode. */
  body_html: string
  recipients: BulkEmailRecipients
  /** Brief 131 — omit for the branded default. Only the member-record
   *  quick-reply flow passes `"plain"`; bulk broadcasts stay branded. */
  template_mode?: BulkEmailTemplateMode
}

export interface BulkEmailFailedRecipient {
  user_id: number
  email: string
  reason: string
}

export interface BulkEmailResult {
  batch_id: number
  /** How many members matched the recipient selection. */
  matched: number
  /** How many SES accepted for delivery. */
  sent_count: number
  /** How many SES rejected (unverified sender during setup, throttling, etc). */
  failed_count: number
  failed: BulkEmailFailedRecipient[]
}

export type BulkEmailErrorCode =
  | 'missing_subject'
  | 'missing_body'
  | 'no_recipients'
  /** Brief 131 — `template_mode` wasn't `"branded"` or `"plain"`. */
  | 'bad_template_mode'

interface Envelope<T> {
  status: 'success'
  message?: string
  data: T
}

// ── Endpoint ──────────────────────────────────────────────────────

/**
 * POST /clubs/{clubId}/members/bulk-email
 *
 * Sends immediately — no draft, no schedule. Admin+ role required.
 */
export async function send(
  clubId: number,
  input: BulkEmailInput,
  opts: { signal?: AbortSignal } = {},
): Promise<BulkEmailResult> {
  const res = await authedFetch<Envelope<BulkEmailResult>>(
    `${BULK_EMAIL_BASE}/clubs/${clubId}/members/bulk-email`,
    { method: 'POST', body: JSON.stringify(input), signal: opts.signal },
  )
  return res.data
}
