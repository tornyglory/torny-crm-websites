// Chrome variants — curated header + footer layout pickers.
// See docs/backend-briefs/129-chrome-variants-live.md (shipped 2026-12-01).
//
// Structural twin of resources/stylePresets.ts, but writes live on
// VENUE_BASE rather than CRM_BASE because CrmStack hit the 500-resource
// CFN cap. Same stack-split pattern brief 128 used for honour-board
// format writes.

import { VENUE_BASE } from '../config'
import { authedFetch, publicFetch } from '../http'

// ── Types ─────────────────────────────────────────────────────────

/** Approximate rendered pixel heights, used by the Nuxt layout to
 *  pre-allocate chrome space before hydration (avoids CLS). Not binding
 *  at render time — the component measures itself. */
export interface ChromeVariantHeight {
  desktop: number
  mobile: number
}

/** Header capability flags. `shows_today_game` means the component
 *  expects the `nextGame` prop; `sticky_safe: false` tells the Nuxt
 *  sticky-header mixin to no-op for this variant. */
export interface ChromeHeaderCapabilities {
  shows_tagline: boolean
  shows_today_game: boolean
  sticky_safe: boolean
}

/** Footer capability flags. `shows_hours_table` means the component
 *  renders the clubhouse hours block; `shows_status_chip` means the
 *  "Green open now" chip is part of the layout. */
export interface ChromeFooterCapabilities {
  shows_hours_table: boolean
  shows_signup_form: boolean
  shows_status_chip: boolean
}

/** Single header variant as returned by `GET /chrome-variants`. */
export interface ChromeHeaderVariant {
  slug: string
  name: string
  description: string
  height: ChromeVariantHeight
  capabilities: ChromeHeaderCapabilities
  /** CDN URL to a preview image. Null until P1 ships; the CRM renders
   *  a JS-drawn fallback in the meantime. */
  preview_image_url: string | null
  /** Only present on the default variant. */
  is_default?: boolean
}

/** Single footer variant as returned by `GET /chrome-variants`. */
export interface ChromeFooterVariant {
  slug: string
  name: string
  description: string
  height: ChromeVariantHeight
  capabilities: ChromeFooterCapabilities
  preview_image_url: string | null
  is_default?: boolean
}

export interface ChromeVariantsResponse {
  default_header_slug: string
  default_footer_slug: string
  headers: ChromeHeaderVariant[]
  footers: ChromeFooterVariant[]
}

/** Resolved header variant — stripped-down shape emitted by payload
 *  responses (`/site`, `/clubs/:id`, PATCH response). Doesn't carry
 *  `name` / `description` / `preview_image_url` because consumers
 *  already have the curated list from `GET /chrome-variants`. */
export interface ChromeHeaderResolved {
  slug: string
  height: ChromeVariantHeight
  capabilities: ChromeHeaderCapabilities
}

export interface ChromeFooterResolved {
  slug: string
  height: ChromeVariantHeight
  capabilities: ChromeFooterCapabilities
}

/** The `club.chrome` block embedded in `/site` + `/clubs/:id`. Always
 *  populated — resolved defaults when the club has stored nulls. */
export interface ClubChrome {
  header: ChromeHeaderResolved
  footer: ChromeFooterResolved
}

/** PATCH body. Omit a key to leave it unchanged; pass `null` to reset
 *  to the platform default. Sending an empty object returns
 *  `400 empty_patch`. */
export interface ChromeVariantsPatchInput {
  header_variant?: string | null
  footer_variant?: string | null
}

export interface ChromeVariantsPatchResult {
  clubId: number
  /** Stored slug on the club — may be null when reset to default. */
  header_variant: string | null
  footer_variant: string | null
  /** What actually renders — always populated. */
  header_variant_resolved: ChromeHeaderResolved
  footer_variant_resolved: ChromeFooterResolved
}

/** Brief 129 §3 error codes the CRM switches on. */
export type ChromeVariantsErrorCode =
  | 'bad_json'
  | 'empty_patch'
  | 'unknown_header_variant'
  | 'unknown_footer_variant'

interface Envelope<T> {
  status: 'success'
  message?: string
  data: T
}

// ── Endpoints ─────────────────────────────────────────────────────

/** GET /chrome-variants — public, cacheable. Returns the curated list
 *  of 4 header + 4 footer variants with their heights and capability
 *  flags. Lives on VENUE_BASE per brief 129 §1. */
export async function list(
  opts: { signal?: AbortSignal } = {},
): Promise<ChromeVariantsResponse> {
  const res = await publicFetch<Envelope<ChromeVariantsResponse>>(
    `${VENUE_BASE}/chrome-variants`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data
}

/** PATCH /clubs/:clubId/chrome-variants — owner/admin picks the club's
 *  header and/or footer variant. Partial bodies allowed; pass `null` on
 *  either field to reset it to the platform default. Fires the Nuxt
 *  revalidate webhook server-side so the public site rebuilds. */
export async function updateForClub(
  clubId: number,
  input: ChromeVariantsPatchInput,
  opts: { signal?: AbortSignal } = {},
): Promise<ChromeVariantsPatchResult> {
  const res = await authedFetch<Envelope<ChromeVariantsPatchResult>>(
    `${VENUE_BASE}/clubs/${clubId}/chrome-variants`,
    {
      method: 'PATCH',
      body: JSON.stringify(input),
      signal: opts.signal,
    },
  )
  return res.data
}
