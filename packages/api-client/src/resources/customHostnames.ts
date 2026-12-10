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
import { ApiError, authedFetch } from '../http'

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

// ── Brief 163 — health + repair ──────────────────────────────────

/** Rolled-up health rating of a custom hostname. Brief 163 §2.2. */
export type CustomHostnameOverallHealth =
  | 'healthy'
  | 'degraded'
  | 'broken'
  | 'unknown'

/** Per-check status within the health payload. Each check has its own
 *  vocabulary — see the individual `CustomHostname*Check` interfaces. */
export interface CustomHostnameDbCheck {
  status: 'pass' | 'fail'
  ssl_status: CustomHostnameSslStatus | null
  cloudflare_hostname_id: string | null
}

export interface CustomHostnameSaasCheck {
  status: 'pass' | 'fail' | 'pending' | 'unknown'
  cloudflare_status: 'active' | 'pending' | 'blocked' | 'moved' | null
  cloudflare_ssl_status:
    | 'active'
    | 'pending_validation'
    | 'pending_issuance'
    | 'pending_deployment'
    | 'expired'
    | 'deleted'
    | null
  cert_expires_on: string | null
}

export interface CustomHostnamePagesCheck {
  status: 'pass' | 'fail' | 'pending' | 'unknown'
  cloudflare_status: 'active' | 'deactivated' | 'pending' | 'not_registered' | null
  validation_status: 'active' | 'error' | 'initializing' | null
  certificate_authority: 'google' | 'lets_encrypt' | null
}

export interface CustomHostnameLiveCheck {
  status: 'pass' | 'fail' | 'timeout' | 'unknown'
  http_status: number | null
  latency_ms: number | null
  error_code:
    | null
    | 'resolve_mismatch'
    | 'origin_unreachable'
    | 'network_error'
    | 'timeout'
}

export interface CustomHostnameChecks {
  db: CustomHostnameDbCheck
  saas: CustomHostnameSaasCheck
  pages: CustomHostnamePagesCheck
  live: CustomHostnameLiveCheck
}

/** Server-authoritative remediation hint. `null` when there's nothing
 *  actionable (healthy row OR unknown upstream). Brief 163 §2.1. */
export type CustomHostnameHintAction =
  | 'retry_saas'
  | 'retry_pages'
  | 'wait_for_cert'
  | 'check_dns'
  | 'delete_and_readd'

export interface CustomHostnameHint {
  message: string
  action: CustomHostnameHintAction
  /** Non-null when a one-button action is available (retry_* cases).
   *  Null when the fix needs admin intervention (check_dns / delete). */
  action_label: string | null
}

export interface CustomHostnameHealthResponse {
  id: number
  hostname: string
  overall_health: CustomHostnameOverallHealth
  checks: CustomHostnameChecks
  hint: CustomHostnameHint | null
  /** ISO timestamp — repeated calls inside the 10s server-side cache
   *  window return the same `checked_at`. */
  checked_at: string
}

/** Repair action the server chose — brief 163 §3.2. FE keys off this
 *  to pick a polling ETA (pages ~30 s, saas ~1-3 min). */
export type CustomHostnameRepairAction =
  | 'pages_reregistered'
  | 'saas_reregistered'

export interface CustomHostnameRepairResponse {
  id: number
  hostname: string
  repaired: true
  action: CustomHostnameRepairAction
  message: string
}

export type CustomHostnameRepairErrorCode =
  | 'nothing_to_repair'
  | 'rate_limited'
  | 'provision_failed'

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

/** GET /clubs/:cid/custom-hostnames/:id — brief 163 §2. End-to-end
 *  health snapshot: DB row + Cloudflare SaaS + Cloudflare Pages + a
 *  live HTTPS probe, plus a rolled-up `overall_health` + remediation
 *  `hint`. Server caches responses for 10 s per hostname, so an
 *  auto-poll can hit this as often as it likes. Owner-only. */
export async function health(
  clubId: number,
  id: number,
  opts: { signal?: AbortSignal } = {},
): Promise<CustomHostnameHealthResponse> {
  const res = await authedFetch<Envelope<CustomHostnameHealthResponse>>(
    `${VENUE_BASE}/clubs/${clubId}/custom-hostnames/${id}`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data
}

/** PATCH /clubs/:cid/custom-hostnames/:id — brief 163 §3. One-button
 *  repair for the two auto-repairable failure modes:
 *    - SaaS healthy + Pages broken → re-register the Pages Custom Domain
 *    - SaaS terminal-failed → delete + re-add the SaaS record
 *  Server inspects the current health internally; FE just calls PATCH
 *  with an empty body. Rate-limited to 1 call per hostname per 60 s —
 *  on 429 the error carries `retry_after_seconds` (see parsed below)
 *  so the FE can countdown-disable the button. */
export async function repair(
  clubId: number,
  id: number,
): Promise<CustomHostnameRepairResponse> {
  const res = await authedFetch<Envelope<CustomHostnameRepairResponse>>(
    `${VENUE_BASE}/clubs/${clubId}/custom-hostnames/${id}`,
    { method: 'PATCH', body: JSON.stringify({}) },
  )
  return res.data
}

/** Pull a `retry_after` seconds value off a brief 163 §3.4 rate-limit
 *  error. Keeps the countdown logic out of each caller. */
export function parseRetryAfter(err: unknown): number | null {
  if (!(err instanceof ApiError) || err.code !== 'rate_limited') return null
  const body = err.body as { retry_after?: unknown } | undefined
  const raw = body?.retry_after
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return Math.ceil(raw)
  return null
}
