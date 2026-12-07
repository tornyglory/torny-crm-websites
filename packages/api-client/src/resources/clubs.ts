import { CRM_BASE, VENUE_BASE } from '../config'
import { authedFetch, publicFetch } from '../http'

// ── Brand assets ─────────────────────────────────────────────────
// See brief 24. Send only the field that changed; missing keys are
// no-ops, `null` clears a URL, string sets. `image_style` (brief 79)
// doesn't accept null — it's always one of the three enum values.

export type ImageStyle = 'soft' | 'studio' | 'archive'

/** Brief 153 — a club's full theme = a preset slug + optional
 *  per-role overrides. Brief 154 extends this with `type_personality`
 *  and `structure` sub-objects + lets `preset` reference a
 *  `custom_themes[].slug` on the same club.
 *
 *  Supersedes brief 152's ClubPalette but coexists with it
 *  (ClubPalette stays for backwards compat; new UI writes ClubTheme).
 *  PageRenderer resolves the preset to concrete hex, applies
 *  overrides on top, and writes role tokens onto `.page-blocks` as
 *  CSS variables. */
export interface ClubTheme {
  /** Either a THEME_PRESETS slug in `@torny/design-tokens` OR a
   *  `custom_themes[].slug` on the same club (brief 154). FE
   *  resolves — server stores the string as-is. Null / unknown slug
   *  = fall back to the "classic" preset. */
  preset?: string | null
  /** Per-role hex overrides layered on top of the preset. Any key
   *  absent / null = use the preset's value. */
  overrides?: {
    surfacePage?:   string | null
    surfaceRaised?: string | null
    surfaceInk?:    string | null
    textPrimary?:   string | null
    textMuted?:     string | null
    border?:        string | null
    accent?:        string | null
    accentStrong?:  string | null
    accentInk?:     string | null
    [key: string]: string | null | undefined
  } | null
  /** Brief 154 — type scale + heading case. Shallow-merge semantics:
   *  absent sub-object = unchanged, null = clear whole sub-object,
   *  nested null = reset that key, nested value = overwrite. Null
   *  values stay in storage (not stripped). */
  type_personality?: {
    scale?: 'compact' | 'standard' | 'display' | null
    case?:  'sentence' | 'upper' | null
    [key: string]: string | null | undefined
  } | null
  /** Brief 154 — section density + card direction. Same shallow-merge
   *  rules as `type_personality`. */
  structure?: {
    density?:        'tight' | 'standard' | 'airy' | null
    card_direction?: 'column' | 'row' | null
    [key: string]: string | null | undefined
  } | null
}

/** Brief 154 — a saved theme bundle that appears in the admin's
 *  preset grid alongside Torny's. Slug is referenced by
 *  `ClubTheme.preset`; tokens snapshot the full theme state at save
 *  time. */
export interface CustomTheme {
  /** Kebab-case, ≤ 48 chars, matches `^[a-z0-9]+(?:-[a-z0-9]+)*$`. */
  slug: string
  /** Non-empty after trim, ≤ 60 chars. Shown in the CRM preset grid
   *  and nowhere else — safe for admin-authored text. */
  name: string
  /** Snapshot of the theme state at save time. Same validator as a
   *  live `club_theme` PATCH. */
  tokens: ClubTheme
  /** ISO 8601 UTC. Server stamps on save if absent/invalid. */
  created_at?: string
}

/** Brief 152 — full site palette. Any key absent or null = fall back
 *  to the design-tokens default at render time. Lets clubs theme the
 *  entire public site (not just the accent dots) — a club picking a
 *  navy `ink` sees every dark panel + heading flip to navy
 *  automatically via the CSS cascade in `PageRenderer`.
 *
 *  Forward compat: unknown keys are stored + echoed by the server, so
 *  future token additions don't require a backend deploy.
 *
 *  Note: superseded by `ClubTheme` in brief 153 but still honoured
 *  for pre-migration clubs. */
export interface ClubPalette {
  /** Page / card bg. Default `#FFFFFF`. */
  ground?: string | null
  /** Subtle panel / chip bg. Default `#F5F5F2`. */
  surface?: string | null
  /** Primary text + "dark panel" bg. Default `#0A0A0B`. */
  ink?: string | null
  /** Borders / hairlines. Default `#E7E7E1`. */
  hairline?: string | null
  /** Secondary text. Default `#6B6B72`. */
  fog?: string | null
  /** Forward compat — unknown token keys stored + echoed. */
  [key: string]: string | null | undefined
}

export interface BrandAssetsPatch {
  logo_url?: string | null
  favicon_url?: string | null
  image_style?: ImageStyle
  /** 6-digit hex (`#RRGGBB`). Null clears the override — public site
   *  falls back to the colour-scheme preset's token. Brief 81. */
  brand_primary?: string | null
  /** 6-digit hex (`#RRGGBB`). Null clears the override. Brief 81. */
  brand_accent?: string | null
  /** Brief 152 — site palette. Partial updates: any key absent means
   *  "leave unchanged"; explicit `null` resets that token to the
   *  design-tokens default. */
  brand_palette?: ClubPalette | null
  /** Brief 153 — the richer theme model. `preset` picks from the
   *  THEME_PRESETS palette set; `overrides` fine-tunes individual
   *  role tokens on top. Partial: absent = unchanged, null = reset.
   *  Brief 154 adds `type_personality` and `structure` sub-objects
   *  with shallow-merge semantics. */
  club_theme?: ClubTheme | null
  /** Brief 154 — named theme bundles. Full-array replace: send the
   *  whole set every save (no per-item POST/DELETE). Max 24 entries. */
  custom_themes?: CustomTheme[] | null
}

export interface BrandAssetsResponse {
  clubId: number
  logo_url: string | null
  favicon_url: string | null
  /** Default `'soft'` on the server; present once brief 79 ships. */
  image_style?: ImageStyle
  /** Hex overrides — present once brief 81 ships. Null = no override. */
  brand_primary?: string | null
  brand_accent?: string | null
  /** Brief 152 — palette echoed in full on every PATCH response. Keys
   *  with explicit null mean "no override" (fall back to design-tokens
   *  default). Absent entirely (or whole key absent) = pre-migration
   *  backend; FE treats same as all-null. */
  brand_palette?: ClubPalette | null
  /** Brief 153 — full theme echoed on PATCH. Null = no theme set
   *  (FE falls back to 'classic' preset). Brief 154 adds
   *  `type_personality` + `structure` sub-objects on the echo. */
  club_theme?: ClubTheme | null
  /** Brief 154 — full named-theme list echoed on every PATCH response.
   *  Null / absent = none saved. */
  custom_themes?: CustomTheme[] | null
}

interface Envelope<T> {
  status: 'success'
  message?: string
  data: T
}

export async function updateBrandAssets(
  clubId: number,
  patch: BrandAssetsPatch,
  opts: { signal?: AbortSignal } = {},
): Promise<BrandAssetsResponse> {
  const res = await authedFetch<Envelope<BrandAssetsResponse>>(
    `${CRM_BASE}/clubs/${clubId}/brand-assets`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
      signal: opts.signal,
    },
  )
  return res.data
}

// ── Change subdomain (brief 98) ──────────────────────────────────

export type ChangeSubdomainErrorCode =
  | 'subdomain_required'
  | 'subdomain_invalid'
  | 'subdomain_reserved'
  | 'subdomain_taken'
  | 'provision_failed'
  | 'forbidden'
  | 'not_found'

export interface ChangeSubdomainResult {
  club_id: number
  subdomain: string
  primary_host: string
  public_url: string
}

/** PATCH /clubs/{clubId}/subdomain — owner-only. Flips the Torny-hosted
 *  subdomain; backend writes the new KV entry before the DB cutover, then
 *  best-effort deletes the old one. Brief 98. */
export async function changeSubdomain(
  clubId: number,
  subdomain: string,
  opts: { signal?: AbortSignal } = {},
): Promise<ChangeSubdomainResult> {
  const res = await authedFetch<Envelope<ChangeSubdomainResult>>(
    `${CRM_BASE}/clubs/${clubId}/subdomain`,
    {
      method: 'PATCH',
      body: JSON.stringify({ subdomain }),
      signal: opts.signal,
    },
  )
  return res.data
}

// ── Club email handle (brief 100) ───────────────────────────────

export type ChangeEmailHandleErrorCode =
  | 'email_handle_required'
  | 'email_handle_invalid'
  | 'email_handle_reserved'
  | 'email_handle_taken'
  | 'forbidden'
  | 'not_found'

export interface ChangeEmailHandleResult {
  club_id: number
  email_handle: string
  /** Fully-qualified address — i.e. `<handle>@torny.pro`. */
  address: string
}

export type EmailHandleCheckResult =
  | { available: true; value: string }
  | { available: false; reason: 'taken' | 'reserved' | 'invalid' }

/** GET /email-handles/check?value=… — public availability check. Mirrors
 *  the subdomain availability shape used by the onboarding wizard + the
 *  brief 98 subdomain editor. */
export async function checkEmailHandle(
  value: string,
  opts: { signal?: AbortSignal } = {},
): Promise<EmailHandleCheckResult> {
  const url = `${VENUE_BASE}/email-handles/check?value=${encodeURIComponent(value)}`
  const res = await publicFetch<Envelope<EmailHandleCheckResult>>(url, { signal: opts.signal })
  return res.data
}

/** GET /clubs/{clubId}/email-handle — read the current handle.
 *  Routed through the Venue API (same stack as the PATCH) because
 *  the CRM-stack `GET /clubs/{id}` doesn't return `email_handle`
 *  in its payload today (see brief 121).
 *
 *  Returns null when the club hasn't picked a handle yet. The FE
 *  surfaces that as the "Pick a handle" button. */
export async function getEmailHandle(
  clubId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<string | null> {
  const res = await authedFetch<Envelope<{ email_handle: string | null }>>(
    `${VENUE_BASE}/clubs/${clubId}/email-handle`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data.email_handle ?? null
}

// ── Profile — identity + public contact (brief 136) ──────────────

/**
 * Canonical club profile — the identity + public-contact fields the
 * public `/site` payload reads. Separate from the onboarding wizard's
 * staging table (brief 11) — they write to different places.
 */
export interface ClubProfile {
  club_id: number
  name: string | null
  tagline: string | null
  short_description: string | null
  year_founded: number | null
  legal_name: string | null
  incorporation_number: string | null
  time_zone: string | null
  email: string | null
  phone: string | null
  address: string | null
  google_maps_url: string | null
  /** Brief 137 — map pin coordinates. Always numeric-or-null and
   *  always a pair: both set or both null. Server may derive them
   *  from `google_maps_url` or geocode `address` via Nominatim —
   *  treat the response as source of truth. */
  latitude: number | null
  longitude: number | null
}

/** Partial update — omit a field to leave it unchanged. `null` clears
 *  (except `name`, which rejects null — see brief 136 §2.2). */
export type ClubProfilePatch = Partial<Omit<ClubProfile, 'club_id'>>

/** Machine-readable error codes returned by PATCH /profile (brief 136 §2.2). */
export type ClubProfileErrorCode =
  | 'name_invalid'
  | 'name_too_long'
  | 'tagline_too_long'
  | 'short_description_too_long'
  | 'year_founded_out_of_range'
  | 'legal_name_too_long'
  | 'incorporation_number_too_long'
  | 'time_zone_invalid'
  | 'email_invalid'
  | 'phone_too_long'
  | 'address_too_long'
  | 'google_maps_url_invalid'
  // Brief 137 — map coordinates
  | 'latitude_invalid'
  | 'longitude_invalid'
  | 'coordinates_incomplete'
  | 'forbidden'
  | 'forbidden_permission'
  | 'not_found'
  | 'account_suspended'
  | 'bad_json'

/**
 * PATCH /clubs/{clubId}/profile — admin+ with `settings:profile`.
 *
 * Partial-patch semantics. Routed through VENUE_BASE because CrmStack
 * hit the CFN 500-resource cap. On any successful write the backend
 * fires `revalidateClubSite({ purge: 'all', reason: 'settings.profile_updated' })`
 * so the public `/site` cache picks up the change on the next render.
 */
export async function updateProfile(
  clubId: number,
  patch: ClubProfilePatch,
  opts: { signal?: AbortSignal } = {},
): Promise<ClubProfile> {
  const res = await authedFetch<Envelope<ClubProfile>>(
    `${VENUE_BASE}/clubs/${clubId}/profile`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
      signal: opts.signal,
    },
  )
  return res.data
}

// ── Analytics (brief 100) ────────────────────────────────────────

/**
 * GA4 / GTM / consent banner config. All three fields are nullable or
 * default-false — a club with zero analytics returns `{ null, null, false }`.
 */
export interface AnalyticsSettings {
  club_id: number
  /** `G-` prefix + 8–10 uppercase alphanumerics. */
  ga4_measurement_id: string | null
  /** `GTM-` prefix + 7–8 uppercase alphanumerics. */
  gtm_container_id: string | null
  /** When true, public site renders the consent bar + defers tracking
   *  until the visitor opts in (Consent Mode v2 denied-state defaults). */
  cookie_banner: boolean
}

/**
 * Partial update payload for PATCH /analytics. Omit a field to leave
 * unchanged; send `null` to clear a configured id. `cookie_banner` must
 * be an explicit boolean when provided.
 */
export interface AnalyticsPatch {
  ga4_measurement_id?: string | null
  gtm_container_id?: string | null
  cookie_banner?: boolean
}

/** Machine-readable error codes returned by PATCH /analytics (brief 100 §3). */
export type AnalyticsErrorCode =
  | 'ga4_invalid'
  | 'gtm_invalid'
  | 'cookie_banner_invalid'
  | 'forbidden'
  /** Role is high enough but `settings:integrations` isn't granted. Response
   *  body carries `{ required: 'settings:integrations' }`. */
  | 'forbidden_permission'
  | 'not_found'
  | 'account_suspended'
  | 'bad_json'

/**
 * GET /clubs/{clubId}/analytics — any member of the club can read.
 *
 * Returns `{ ga4_measurement_id: null, gtm_container_id: null,
 * cookie_banner: false }` when the club has never configured analytics —
 * never 404s on an unconfigured club.
 *
 * Routed through VENUE_BASE: CrmStack is at the CFN 500-resource cap, so
 * the new routes landed on TornyVenueStack. Same JWT works on both bases.
 */
export async function getAnalytics(
  clubId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<AnalyticsSettings> {
  const res = await authedFetch<Envelope<AnalyticsSettings>>(
    `${VENUE_BASE}/clubs/${clubId}/analytics`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data
}

/**
 * PATCH /clubs/{clubId}/analytics — admin+ with `settings:integrations`.
 *
 * Partial-patch semantics: omit a key to leave it unchanged, send `null`
 * to clear, send a value to set. Server validates regexes strictly
 * (`^G-[A-Z0-9]{8,10}$` / `^GTM-[A-Z0-9]{7,8}$`) and returns `422` with a
 * typed `AnalyticsErrorCode` on validation failure.
 *
 * On any successful write the backend fires `revalidateClubSite({
 * purge: 'all', reason: 'settings.analytics_updated' })` — the public site
 * re-renders with the new scripts immediately, no FE coordination needed.
 */
export async function patchAnalytics(
  clubId: number,
  patch: AnalyticsPatch,
  opts: { signal?: AbortSignal } = {},
): Promise<AnalyticsSettings> {
  const res = await authedFetch<Envelope<AnalyticsSettings>>(
    `${VENUE_BASE}/clubs/${clubId}/analytics`,
    {
      method: 'PATCH',
      body: JSON.stringify(patch),
      signal: opts.signal,
    },
  )
  return res.data
}

/** PATCH /clubs/{clubId}/email-handle — owner-only. Flips the mailbox
 *  the club sends from AND receives at. Brief 100 §4.2 / §10.2.
 *  Routed through the Venue API because the CRM stack hit the CFN
 *  500-resource cap (noted in brief 99 §5). */
export async function changeEmailHandle(
  clubId: number,
  emailHandle: string,
  opts: { signal?: AbortSignal } = {},
): Promise<ChangeEmailHandleResult> {
  const res = await authedFetch<Envelope<ChangeEmailHandleResult>>(
    `${VENUE_BASE}/clubs/${clubId}/email-handle`,
    {
      method: 'PATCH',
      body: JSON.stringify({ email_handle: emailHandle }),
      signal: opts.signal,
    },
  )
  return res.data
}
