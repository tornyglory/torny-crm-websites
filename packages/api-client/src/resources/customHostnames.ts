// Custom hostnames — backend brief 99 (spec'd, not yet shipped).
//
// Four endpoints on the Venue API stack (same stack the custom-hostname
// endpoints live on per brief 99 §5): list, create, verify, delete.
// Every write-through call ultimately dispatches to Cloudflare Pages'
// Custom Domain API so the hostname registered here routes through
// `torny-crm-websites.pages.dev` with a provisioned Universal SSL cert.
//
// Until the backend lands the endpoints will 404; FE callers should
// handle ApiError.status === 404 by falling back to the local-state
// shim on the CRM's Custom Domain card (see WebsiteSettingsPanel.vue).

import { VENUE_BASE } from '../config'
import { authedFetch } from '../http'

// ── Domain types ─────────────────────────────────────────────────

/** SSL lifecycle on the Cloudflare Pages custom hostname.
 *   - `pending` — hostname accepted by Cloudflare, SSL cert being issued
 *     OR DNS not yet detected. Admin should wait or check DNS.
 *   - `active` — cert issued, hostname live. Site serves HTTPS at it.
 *   - `failed` — Cloudflare couldn't validate the hostname (e.g. CNAME
 *     mis-pointed, proxied through another CDN, blocked certificate
 *     authority). Admin needs to fix DNS and re-verify. */
export type CustomHostnameSslStatus = 'pending' | 'active' | 'failed'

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
export interface CreateCustomHostnameResponse {
  id: number
  hostname: string
  ssl_status: CustomHostnameSslStatus
  dns_instructions: CustomHostnameDnsInstructions
}

export interface CreateCustomHostnameInput {
  hostname: string
}

/** Machine-readable error codes returned by POST — brief 99 §3.2. */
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
  custom_hostnames: CustomHostname[]
}

interface VerifyResponse {
  id: number
  hostname: string
  ssl_status: CustomHostnameSslStatus
  verified_at: string | null
}

interface DeleteResponse {
  removed: true
}

// ── Endpoints ────────────────────────────────────────────────────

/** GET /clubs/:cid/custom-hostnames — list. Owner-only. */
export async function list(clubId: number): Promise<CustomHostname[]> {
  const res = await authedFetch<Envelope<ListResponse>>(
    `${VENUE_BASE}/clubs/${clubId}/custom-hostnames`,
    { method: 'GET' },
  )
  return res.data.custom_hostnames
}

/** POST /clubs/:cid/custom-hostnames — register a new hostname. Backend
 *  validates, calls Cloudflare Pages Add Custom Domain, stores the row
 *  with `ssl_status: pending`, and returns the DNS record the admin
 *  needs to add. Owner-only. */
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
export async function verify(clubId: number, id: number): Promise<VerifyResponse> {
  const res = await authedFetch<Envelope<VerifyResponse>>(
    `${VENUE_BASE}/clubs/${clubId}/custom-hostnames/${id}/verify`,
    { method: 'POST' },
  )
  return res.data
}

/** DELETE /clubs/:cid/custom-hostnames/:id — remove the hostname from
 *  the Pages project and delete the row. Idempotent (404 from
 *  Cloudflare is treated as success — the mapping is already gone).
 *  Owner-only. */
export async function remove(clubId: number, id: number): Promise<boolean> {
  const res = await authedFetch<Envelope<DeleteResponse>>(
    `${VENUE_BASE}/clubs/${clubId}/custom-hostnames/${id}`,
    { method: 'DELETE' },
  )
  return res.data.removed === true
}
