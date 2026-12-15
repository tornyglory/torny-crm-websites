import { useRuntimeConfig } from '#imports'

// ── Shapes returned by the public CRM endpoints ────────────────
// See docs/backend-briefs/15-public-site-endpoints-live.md.

export interface Club {
  id: number
  /** Canonical `clubs_data.slug` — brief 110 (2026-11-21). Accepted by
   *  the Venue-stack `venue-packages` + `venue-availability` endpoints.
   *  NOT accepted by `variant` + `custom-facets` on the same stack
   *  (they still key on subdomain, pending a follow-up alignment on
   *  the backend). Use `subdomain` for those two. */
  slug: string
  /** Tenant-routing key — leftmost label on the public `.torny.pro`
   *  URL. Also the only slug `variant` + `custom-facets` accept today
   *  (see §4.1 of brief 110's addendum). Present since 2026-11-21. */
  subdomain?: string
  name: string
  primary_host: string
  custom_hosts: string[]
  brand_primary: string | null
  logo_url: string | null
  onboarded_at: string | null
}

export interface SiteFont {
  family: string
  weights: number[]
}

export interface SiteFonts {
  slug: string
  heading: SiteFont
  body: SiteFont
  mono: SiteFont
}

export interface SiteStyleRadius {
  xs: number
  sm: number
  md: number
  lg: number
  pill: number
}

export interface SiteStyleCards {
  background: 'surface' | 'ground'
  border: 'hairline' | 'none'
  shadow: 'none' | 'soft'
}

export interface SiteStyleButtons {
  radius: number
}

export interface SiteStyle {
  slug: string
  radius: SiteStyleRadius
  cards: SiteStyleCards
  buttons: SiteStyleButtons
}

export interface SiteColorSchemeTokens {
  ground: string
  surface: string
  hairline: string
  ink: string
  graphite: string
  fog: string
  mute: string
}

export interface SiteColorScheme {
  slug: string
  tokens: SiteColorSchemeTokens
}

export interface SiteNavItem {
  label: string
  href?: string
  external?: boolean
  children?: SiteNavItem[]
}

export interface SiteNavigation {
  header: SiteNavItem[]
  footer: SiteNavItem[]
  headerSticky?: boolean
  /** @deprecated Superseded by `header_display` (brief 80). Still honoured
   *  as the fallback when the enum is absent. */
  logoInHeader?: boolean
  /** Brief 80 — custom header name, falls back to `club.name` when null. */
  header_name?: string | null
  /** Brief 80 — 'logo' | 'name' | 'both'. */
  header_display?: 'logo' | 'name' | 'both'
}

export interface SiteClub {
  id: number
  slug: string
  name: string
  short_description: string | null
  tagline: string | null
  founded_year: number | null
  sport: string
  sport_id: number
  region: string | null
  country: string | null
  brand_primary: string | null
  /** Hex override that takes precedence over the colour scheme's
   *  secondary accent. Brief 81. Null falls back to the preset. */
  brand_accent?: string | null
  /** Brief 152 — per-club site palette. Any key null or absent on the
   *  wire means "no override", FE falls back to the design-tokens
   *  default. PageRenderer writes the non-null keys as `--color-*`
   *  CSS vars on the page-blocks wrapper so every block inherits. */
  brand_palette?: {
    ground?: string | null
    surface?: string | null
    ink?: string | null
    hairline?: string | null
    fog?: string | null
    [key: string]: string | null | undefined
  } | null
  /** Brief 153 — richer theme (preset + role overrides). Brief 154
   *  adds type_personality + structure sub-objects and lets `preset`
   *  reference a `custom_themes[].slug` on the same club. PageRenderer
   *  resolves + writes role-token CSS vars. */
  club_theme?: {
    preset?: string | null
    overrides?: Record<string, string | null | undefined> | null
    type_personality?: {
      scale?: 'compact' | 'standard' | 'display' | null
      case?:  'sentence' | 'upper' | null
      [key: string]: string | null | undefined
    } | null
    structure?: {
      density?:        'tight' | 'standard' | 'airy' | null
      card_direction?: 'column' | 'row' | null
      [key: string]: string | null | undefined
    } | null
  } | null
  /** Brief 154 — admin-saved theme bundles. PageRenderer uses these to
   *  resolve a custom-slug `club_theme.preset` without a round-trip. */
  custom_themes?: Array<{
    slug: string
    name: string
    tokens: {
      preset?: string | null
      overrides?: Record<string, string | null | undefined> | null
      type_personality?: { scale?: string | null; case?: string | null } | null
      structure?: { density?: string | null; card_direction?: string | null } | null
    }
    created_at?: string
  }> | null
  logo_url: string | null
  favicon_url: string | null
  /** Image treatment preset (brief 79). Added to the public hydrate
   *  payload once the backend ships; defaults to `'soft'` when absent. */
  image_style?: 'soft' | 'studio' | 'archive'
  onboarded_at: string | null
  fonts?: SiteFonts
  style?: SiteStyle
  color_scheme?: SiteColorScheme
  navigation?: SiteNavigation
  /** Brief 129 — resolved chrome variants (header + footer layouts).
   *  Always populated on the /site payload per the live brief; the
   *  Nuxt layout dispatches into the matching variant component. */
  chrome?: SiteChrome
}

/** Brief 129 variant height hint, used to pre-allocate chrome space
 *  before hydration (avoids layout shift). */
export interface SiteChromeHeight {
  desktop: number
  mobile: number
}

export interface SiteChromeHeaderCapabilities {
  shows_tagline: boolean
  shows_today_game: boolean
  sticky_safe: boolean
}

export interface SiteChromeFooterCapabilities {
  shows_hours_table: boolean
  shows_signup_form: boolean
  shows_status_chip: boolean
}

export interface SiteChrome {
  header: {
    slug: string
    height: SiteChromeHeight
    capabilities: SiteChromeHeaderCapabilities
  }
  footer: {
    slug: string
    height: SiteChromeHeight
    capabilities: SiteChromeFooterCapabilities
  }
}

export interface SiteContact {
  email: string | null
  phone: string | null
  address: string | null
  google_maps_url: string | null
}

export interface SiteHour {
  day: 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'
  is_open: boolean
  open: string | null
  close: string | null
}

export interface SiteMembershipTier {
  id: number
  type_name: string
  description: string | null
  cadence: 'annual' | 'monthly' | 'season' | null
  fee: number | null
  is_default: boolean
  /** Palette slot chosen in CRM Settings (accent / mint / tangerine / violet).
   *  Blocks fall back to a position-based rotation when omitted. */
  tone?: string | null
  sort_order?: number
}

export interface SiteEvent {
  id: number
  slug: string
  title: string
  starts_at: string
  ends_at: string | null
  location: string | null
  cover_url: string | null
  event_type: 'tournament' | 'pennant' | 'social' | 'training' | 'other' | null
  format: string | null
  capacity: number | null
  rsvp_open: boolean | null
  excerpt: string | null
}

export interface SiteHonourEntry {
  category_slug: string
  category_name: string
  year: number
  /** First player's display name — kept for backwards-compat with single-name displays. */
  member_name: string
  /** First player's user_id, if a Torny user. Null for guest / historic wins. */
  member_user_id: number | null
  notes: string | null
  /** Optional pre-computed initials for the avatar chip. */
  initials?: string
  /** Optional final score string, e.g. "21–14". */
  score?: string | null
  /** Optional ISO date the trophy was awarded. */
  awarded_at?: string | null
  /** Full player list, in team order. `players[0]` mirrors `member_name`. */
  players?: Array<{
    user_id: number | null
    display_name: string
    position: string | null
  }>
}

export interface SitePagesEnabled {
  home: boolean
  about: boolean
  membership: boolean
  events: boolean
  honour_board: boolean
  shop: boolean
}

/** The six well-known system pages from brief 16 §3. */
export type SystemPageSlug = 'home' | 'about' | 'membership' | 'events' | 'honour-board' | 'contact'
/** Any published page slug — the six system pages plus any custom slug
 *  minted by an owner via the CRM (brief 27). Kept as `string` so custom
 *  pages type-check everywhere the six-slug union used to. */
export type PageSlug = SystemPageSlug | (string & { readonly brand?: 'PageSlug' })

/** Footer config section (brief 115). `null` when the admin has never
 *  saved — the layout then falls back to its hardcoded placeholder values. */
export type SiteFooterSocialIcon =
  | 'instagram'
  | 'facebook'
  | 'twitter'
  | 'tiktok'
  | 'youtube'
  | 'linkedin'
  | 'email'

export interface SiteFooterLink {
  label: string
  href: string
}

export interface SiteFooterColumn {
  heading: string
  links: SiteFooterLink[]
}

export interface SiteFooterSocial {
  icon: SiteFooterSocialIcon
  label: string
  href: string
}

export interface SiteFooterContactOverride {
  email: string | null
  phone: string | null
  address_lines: string[] | null
  status: string | null
}

export interface SiteFooter {
  description: string | null
  columns: SiteFooterColumn[]
  socials: SiteFooterSocial[]
  legal_links: SiteFooterLink[]
  contact_override: SiteFooterContactOverride | null
}

export interface Site {
  club: SiteClub
  contact: SiteContact
  hours: SiteHour[]
  /** Brief 167 — named weekly-hours profiles (Bistro, Pro shop, Winter …)
   *  keyed by slug. Always present on live payloads (empty object when the
   *  club has no profiles); optional here so pre-brief payloads still parse. */
  hours_profiles?: Record<string, SiteHour[]>
  membership_tiers: SiteMembershipTier[]
  cadence: 'annual' | 'monthly' | 'season' | null
  first_year_discount: boolean
  events_upcoming: SiteEvent[]
  honour_board_recent: SiteHonourEntry[]
  /** Brief 150 — tournaments currently taking entries on this club,
   *  sorted by `entries_close_at ASC`, limit 5. Mirrors
   *  `PublicTournamentCard` from the api-client. Optional until every
   *  region has rolled the backend migration — PageRenderer passes
   *  `undefined` straight through so `ClubPillarsBlock` can
   *  feature-detect and fall back to its own fetch. */
  upcoming_tournaments?: unknown[]
  pages_enabled: SitePagesEnabled
  /**
   * Published block layouts per page slug — set by the CRM page-builder
   * (brief 16). Absent slugs fall back to the hardcoded page templates
   * in `apps/club-sites/pages/*`. `meta` (brief 26) is always populated
   * server-side — falls back to site defaults then club-derived values.
   */
  pages?: Record<string, {
    blocks: unknown[]
    meta?: SitePageMeta
  } | undefined>
  /** Admin-editable footer config (brief 115). Null until the admin saves
   *  anything — layout falls back to its hardcoded placeholder values. */
  footer?: SiteFooter | null
}

/** Fully-resolved per-page SEO metadata. Server picks page → site default → derived. */
export interface SitePageMeta {
  title: string
  description: string | null
}

interface Envelope<T> {
  status: 'success'
  data: T
}

// ── Tenant resolution ─────────────────────────────────────────
// Naive in-memory cache. On Cloudflare Pages this lives in the Worker's
// isolate — fine for MVP. Move to Workers KV when we want cross-isolate
// tenant lookups < 5ms warm.
const resolveMemo = new Map<string, { club: Club | null; expires: number }>()
const RESOLVE_TTL_MS = 60_000

// Pure helpers live in tornyApiHelpers.ts (testable without the Nuxt
// `#imports` graph). Call sites inside this file import them directly
// below rather than via re-export, because Nuxt's auto-import would
// otherwise see both names on tornyApi.ts and tornyApiHelpers.ts and
// warn about duplicates on every build.
import { normaliseHost, unwrapFacets } from './tornyApiHelpers'

export async function resolveClubForHost(host: string): Promise<Club | null> {
  const key = normaliseHost(host)
  const cached = resolveMemo.get(key)
  if (cached && cached.expires > Date.now()) return cached.club

  const config = useRuntimeConfig()
  try {
    const res = await $fetch<Envelope<Club>>('/clubs/resolve', {
      baseURL: config.tornyApiBaseUrl,
      params: { host: key },
    })
    const club = res.data ?? null
    resolveMemo.set(key, { club, expires: Date.now() + RESOLVE_TTL_MS })
    return club
  } catch {
    // 404 (unknown_host) or transport error — cache null briefly so a fresh
    // onboarding becomes reachable within a minute of the revalidate purge.
    resolveMemo.set(key, { club: null, expires: Date.now() + 10_000 })
    return null
  }
}

// Called from server/api/revalidate.post.ts to drop stale tenant lookups.
export function invalidateHost(host: string): void {
  resolveMemo.delete(normaliseHost(host))
}

// ── Public site payload ───────────────────────────────────────

export async function fetchSite(slug: string): Promise<Site | null> {
  const config = useRuntimeConfig()
  try {
    const res = await $fetch<Envelope<Site>>(`/public/clubs/${encodeURIComponent(slug)}/site`, {
      baseURL: config.tornyApiBaseUrl,
    })
    return res.data ?? null
  } catch {
    return null
  }
}

// ── Public variant config (brief 105) ─────────────────────────
//
// Mirrors the api-client's VariantConfig shape but kept local so SSR
// doesn't need to import the client bundle just for types.

export interface VariantTerminology {
  member_singular: string
  member_plural: string
  application_singular: string
  application_plural: string
  join_cta: string
  join_page_title: string
}

export interface VariantModules {
  members: boolean
  applications: boolean
  enquiries: boolean
  events: boolean
  teams: boolean
  team_selections: boolean
  tournaments: boolean
  honour_board: boolean
  venue_bookings: boolean
  venue_packages: boolean
  communications: boolean
}

export interface JoinFormSection {
  key: string
  label: string
}

export interface VariantConfig {
  club_id: number
  name: string
  subdomain: string
  vertical: string
  label: string
  terminology: VariantTerminology
  modules: VariantModules
  join_form_sections: JoinFormSection[]
}

export async function fetchVariant(slug: string): Promise<VariantConfig | null> {
  const config = useRuntimeConfig()
  try {
    const res = await $fetch<Envelope<VariantConfig>>(`/public/clubs/${encodeURIComponent(slug)}/variant`, {
      // Brief 105/106 endpoints live on the Venue API stack. Using
      // tornyApiBaseUrl (the SAM/CRM base) returns 404/403.
      baseURL: config.tornyVenueBaseUrl as string,
    })
    return res.data ?? null
  } catch {
    return null
  }
}

// ── Public custom facets (brief 105) ──────────────────────────
//
// Mirrors the api-client's CustomFacet shape — kept local so the
// Nuxt server bundle doesn't pull in the CRM client just for types.

// Types live in tornyApiTypes.ts so the pure helpers in
// tornyApiHelpers.ts can reference them without pulling this file's
// Nuxt `#imports` graph. Not re-exported here — that would trip Nuxt's
// auto-import "duplicated imports" warning on every build, and anyone
// needing the types imports them from tornyApiTypes directly.
import type { CustomFacet } from './tornyApiTypes'

export async function fetchCustomFacets(slug: string): Promise<CustomFacet[]> {
  const config = useRuntimeConfig()
  try {
    const res = await $fetch<Envelope<CustomFacet[] | { facets: CustomFacet[] }>>(
      `/public/clubs/${encodeURIComponent(slug)}/custom-facets`,
      // Brief 105 endpoint lives on the Venue API stack.
      { baseURL: config.tornyVenueBaseUrl as string },
    )
    return unwrapFacets(res.data)
  } catch {
    return []
  }
}

/** Minimal venue-package shape the public blocks need for image +
 *  name matching. The real `/venue-packages` response is richer but
 *  blocks that just want an image fallback only care about these. */
export interface PublicVenuePackageSummary {
  id: number
  slug: string
  name: string
  hero_image_url: string | null
  hero_image_alt?: string | null
}

export async function fetchVenuePackages(
  slug: string,
): Promise<PublicVenuePackageSummary[]> {
  const config = useRuntimeConfig()
  try {
    const res = await $fetch<Envelope<{ packages: PublicVenuePackageSummary[] }>>(
      `/public/clubs/${encodeURIComponent(slug)}/venue-packages`,
      // Venue-stack endpoint — keys on the canonical slug (brief 110).
      { baseURL: config.tornyVenueBaseUrl as string },
    )
    const packages = res?.data?.packages
    return Array.isArray(packages) ? packages : []
  } catch {
    return []
  }
}

// Generic passthrough for anything else on the public surface.
//
// Nitro's `$fetch<T>()` overloads treat known internal paths as
// typed internal responses (`TypedInternalResponse<..., T, 'get'>`),
// which isn't what this helper proxies — callers hand us an external
// Torny API path and expect the raw `T` back. The explicit cast
// collapses the overload to the shape we actually return.
export function tornyFetch<T>(path: string, opts?: Parameters<typeof $fetch>[1]): Promise<T> {
  const config = useRuntimeConfig()
  return $fetch<T>(path, { baseURL: config.tornyApiBaseUrl, ...opts }) as Promise<T>
}
