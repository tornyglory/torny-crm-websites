// Custom hostnames — backend brief 99 / 160 (live 2026-12-09).
//
// Four endpoints on the Venue API stack (CFN resource-cap workaround;
// see brief 99 §5): list, create, verify, delete. Every write-through
// call dispatches to Cloudflare Pages' Custom Domain API so the
// hostname registered here routes through `torny-crm-websites.pages.dev`
// with a provisioned Universal SSL cert. The add + delete paths also
// update `clubs_data.custom_hosts` in the same DB transaction so the
// tenant middleware can resolve `Host` → `clubId` without a join.

import { VENUE_BASE } from '../config'
import { authedFetch } from '../http'

// ── Domain types ─────────────────────────────────────────────────

/** SSL lifecycle on the Cloudflare Pages custom hostname.
 *   - `pending` — hostname accepted by Cloudflare, SSL cert being issued
 *     OR DNS not yet detected. Admin should wait or check DNS.
 *   - `issued` — cert live. Site serves HTTPS at the hostname.
 *   - `failed` — Cloudflare couldn't validate the hostname (e.g. CNAME
 *     mis-pointed, proxied through another CDN, blocked certificate
 *     authority). Admin needs to fix DNS and re-verify. */
export type CustomHostnameSslStatus = 'pending' | 'issued' | 'failed'

export interface CustomHostname {
  id: number
  hostname: string
  ssl_status: CustomHostnameSslStatus
  added_at: string
  verified_at: string | null
}

/** DNS record the admin needs to add at their registrar. Returned on
 *  create so the FE renders *backend-authoritative* instructions rather
 *  than guessing the target itself. */
export interface CustomHostnameDnsInstructions {
  type: 'CNAME'
  name: string
  target: string
  /** Cloudflare DNS note: the admin MUST NOT orange-cloud this record
   *  (proxying a CNAME to pages.dev loops). Non-Cloudflare registrars
   *  can ignore the field. */
  proxied: false
}

/** POST /custom-hostnames response — the row + the DNS record the admin
 *  needs to add. */
export interface CreateCustomHostnameResponse extends CustomHostname {
  dns_instructions: CustomHostnameDnsInstructions
}

/** Verify response — fresh row state after re-polling Cloudflare.
 *  `dns_instructions` is null once `ssl_status === 'issued'` (nothing
 *  more for the admin to do). While `pending` or `failed` it carries
 *  the same CNAME block as create so the FE can re-render the
 *  instructions without a second GET.
 *  `cloudflare_status` is the raw upstream value — debug-only; the FE
 *  should key off `ssl_status`. */
export interface VerifyCustomHostnameResponse extends CustomHostname {
  dns_instructions: CustomHostnameDnsInstructions | null
  cloudflare_status?: string
}

export interface CreateCustomHostnameInput {
  hostname: string
}

/** Machine-readable error codes returned by POST — brief 99 §3.2 /
 *  brief 160 §2.2. */
export type CustomHostnameErrorCode =
  | 'hostname_required'
  | 'hostname_invalid'
  | 'hostname_reserved'
  | 'hostname_taken'
  | 'provision_failed'
  | 'forbidden'
  | 'not_found'

// ── Response envelopes ───────────────────────────────────────────

interface Envelope<T> {
  status: 'success'
  data: T
}

interface ListResponse {
  hostnames: CustomHostname[]
}

interface DeleteResponse {
  removed: true
  id: number
  hostname: string
}

// ── Endpoints ────────────────────────────────────────────────────

/** GET /clubs/:cid/custom-hostnames — list, newest first. Owner-only.
 *  Returns an empty array (not null, not 404) when the club has no
 *  custom hostnames. */
export async function list(clubId: number): Promise<CustomHostname[]> {
  const res = await authedFetch<Envelope<ListResponse>>(
    `${VENUE_BASE}/clubs/${clubId}/custom-hostnames`,
    { method: 'GET' },
  )
  return res.data.hostnames
}

/** POST /clubs/:cid/custom-hostnames — register a new hostname. Backend
 *  validates, calls Cloudflare Pages Add Custom Domain, inserts the row
 *  with `ssl_status: 'pending'`, appends to `clubs_data.custom_hosts`,
 *  and returns the DNS record the admin needs to add. Owner-only. */
export async function create(
  clubId: number,
  input: CreateCustomHostnameInput,
): Promise<CreateCustomHostnameResponse> {
  const res = await authedFetch<Envelope<CreateCustomHostnameResponse>>(
    `${VENUE_BASE}/clubs/${clubId}/custom-hostnames`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  )
  return res.data
}

/** POST /clubs/:cid/custom-hostnames/:id/verify — re-poll Cloudflare for
 *  the current SSL status. Called behind the admin's "Check DNS" button.
 *  Owner-only. */
export async function verify(clubId: number, id: number): Promise<VerifyCustomHostnameResponse> {
  const res = await authedFetch<Envelope<VerifyCustomHostnameResponse>>(
    `${VENUE_BASE}/clubs/${clubId}/custom-hostnames/${id}/verify`,
    { method: 'POST' },
  )
  return res.data
}

/** DELETE /clubs/:cid/custom-hostnames/:id — remove the hostname from
 *  the Pages project, delete the row, and drop it from
 *  `clubs_data.custom_hosts`. Idempotent (404 from Cloudflare is
 *  treated as success; the mapping is already gone). Owner-only. */
export async function remove(clubId: number, id: number): Promise<DeleteResponse> {
  const res = await authedFetch<Envelope<DeleteResponse>>(
    `${VENUE_BASE}/clubs/${clubId}/custom-hostnames/${id}`,
    { method: 'DELETE' },
  )
  return res.data
}
