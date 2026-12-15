// Two base URLs — see docs/backend-briefs/08-backend-response-m1-m3-m4-live.md.
// SAM = auth + mobile-shared endpoints. CRM = /me, claims, admin queue.
// Both accept the same JWT (Authorization: Bearer <torny.token>).
//
// Vite reads VITE_SAM_BASE_URL / VITE_CRM_BASE_URL from the app's .env at
// build time. The fallbacks point at prod so a fresh clone works without
// env-var setup.

const SAM_FALLBACK = 'https://ieg3lhlyy0.execute-api.ap-southeast-2.amazonaws.com/Prod'
const CRM_FALLBACK = 'https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod'
// Media / image uploader — lives on the primary CDK stack, distinct from
// SAM (auth) and CRM. Same JWT is accepted across all three.
const MEDIA_FALLBACK = 'https://s3vagc0pma.execute-api.ap-southeast-2.amazonaws.com/Prod'
// Bulk email migrated to the CRM API host ahead of the rest of the media
// stack — needs its own base until events, honour-board, and media uploads
// move too.
const BULK_EMAIL_FALLBACK = 'https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod'
// Venue hire — fourth CDK stack. Scaffolded for brief 73 (packages +
// settings) with brief 62 (bookings) and brief 72 (Stripe Connect) to
// grow into the same stack. CRM + SAM were both at the CFN 500-resource
// cap so a dedicated stack avoided the juggle.
const VENUE_FALLBACK = 'https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod'
// Draws — fifth CDK stack. Brief 168 tournament draws lives here; brief
// 167 hours-profiles was parked here too because VenueStack had hit the
// CFN 500-resource cap when brief 167 shipped. Same JWT contract.
const DRAWS_FALLBACK = 'https://vmj4we38sh.execute-api.ap-southeast-2.amazonaws.com/Prod'

function readEnv(key: string): string | undefined {
  // Vite exposes env via import.meta.env; use a defensive lookup so this
  // module works in non-Vite environments (tests, SSR) too.
  const env = (import.meta as { env?: Record<string, string | undefined> }).env
  return env?.[key]
}

export const SAM_BASE: string = readEnv('VITE_SAM_BASE_URL') ?? SAM_FALLBACK
export const CRM_BASE: string = readEnv('VITE_CRM_BASE_URL') ?? CRM_FALLBACK
export const MEDIA_BASE: string = readEnv('VITE_MEDIA_BASE_URL') ?? MEDIA_FALLBACK
export const BULK_EMAIL_BASE: string = readEnv('VITE_BULK_EMAIL_BASE_URL') ?? BULK_EMAIL_FALLBACK
export const VENUE_BASE: string = readEnv('VITE_VENUE_BASE_URL') ?? VENUE_FALLBACK
export const DRAWS_BASE: string = readEnv('VITE_DRAWS_BASE_URL') ?? DRAWS_FALLBACK
