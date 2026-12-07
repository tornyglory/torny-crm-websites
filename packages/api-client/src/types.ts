export type ID = string

/**
 * A single font entry within a curated pair — a Google Fonts family plus
 * the weights the CRM asks for. Backend guarantees these are always Google
 * Fonts families, always latin-subset compatible.
 */
export interface ClubFont {
  family: string
  weights: number[]
}

/**
 * Resolved fonts for a club, always populated. `slug` falls back to the
 * global default when the club hasn't picked one. See brief 22.
 */
export interface ClubFonts {
  slug: string
  heading: ClubFont
  body: ClubFont
  mono: ClubFont
}

export type StyleCardBackground = 'surface' | 'ground'
export type StyleCardBorder = 'hairline' | 'none'
export type StyleCardShadow = 'none' | 'soft'

export interface StyleRadiusScale {
  xs: number
  sm: number
  md: number
  lg: number
  pill: number
}

export interface StyleCardTreatment {
  background: StyleCardBackground
  border: StyleCardBorder
  shadow: StyleCardShadow
}

export interface StyleButtonTreatment {
  radius: number
}

/**
 * A single style preset returned from `GET /style-presets`. See brief 23.
 */
export interface StylePreset {
  slug: string
  name: string
  description: string
  radius: StyleRadiusScale
  cards: StyleCardTreatment
  buttons: StyleButtonTreatment
  is_default?: boolean
}

/**
 * Resolved style for a club, always populated. `slug` falls back to the
 * platform default (`editorial`) when the club hasn't picked one.
 */
export interface ClubStyle {
  slug: string
  radius: StyleRadiusScale
  cards: StyleCardTreatment
  buttons: StyleButtonTreatment
}

/**
 * The seven surface + type tokens a curated palette drives. See brief 37.
 * Values are hex strings — the theme layer writes them straight onto
 * `:root` as `--color-ground`, `--color-surface`, and so on.
 */
export interface ColorSchemeTokens {
  ground: string
  surface: string
  hairline: string
  ink: string
  graphite: string
  fog: string
  mute: string
}

/** A single curated palette returned from `GET /color-schemes`. */
export interface ColorScheme {
  slug: string
  name: string
  description: string
  tokens: ColorSchemeTokens
}

/**
 * Resolved colour scheme for a club, always populated. `slug` falls back
 * to the platform default (`clean-white`) when the club hasn't picked one.
 */
export interface ClubColorScheme {
  slug: string
  tokens: ColorSchemeTokens
}

/**
 * A single navigation entry. Leaves must have `href`; parents may omit
 * `href` if they exist only to group `children`. One level of nesting.
 */
export interface NavItem {
  label: string
  href?: string
  external?: boolean
  children?: NavItem[]
}

/**
 * Resolved header + footer navigation for a club — always populated on
 * `/site` payloads. Falls back to the platform defaults when the club
 * hasn't customised.
 */
export interface ClubNavigation {
  header: NavItem[]
  footer: NavItem[]
  /** When true, the public site header stays pinned to the viewport on scroll. */
  headerSticky?: boolean
  /** @deprecated Superseded by `headerDisplay` (brief 80). Still populated
   *  for backward-compat with older backends; derive new UI from
   *  `headerDisplay` and fall back to this when the enum is absent. */
  logoInHeader?: boolean
  /** Custom text shown in the public site header. Null falls back to
   *  `club.name`. Brief 80. */
  headerName?: string | null
  /** How the club's identity renders in the header. Brief 80. Defaults
   *  to 'name' server-side. When absent (older backend), FE derives it
   *  from `logoInHeader`. */
  headerDisplay?: 'logo' | 'name' | 'both'
}

/**
 * Footer config (brief 115). Clubs with no saved config get `footer: null`
 * on the public /site payload and the FE falls back to its hardcoded
 * placeholder values. Written via `resources/footer.ts` against VENUE_BASE
 * (admin endpoints moved off the CFN-capped CRM stack).
 */
export type FooterSocialIcon =
  | 'instagram'
  | 'facebook'
  | 'twitter'
  | 'tiktok'
  | 'youtube'
  | 'linkedin'
  | 'email'

export interface FooterLink {
  label: string
  href: string
}

export interface FooterColumn {
  heading: string
  links: FooterLink[]
}

export interface FooterSocial {
  icon: FooterSocialIcon
  label: string
  href: string
}

export interface FooterContactOverride {
  email: string | null
  phone: string | null
  address_lines: string[] | null
  status: string | null
}

export interface FooterConfig {
  description: string | null
  columns: FooterColumn[]
  socials: FooterSocial[]
  legal_links: FooterLink[]
  contact_override: FooterContactOverride | null
}

/**
 * Full club record. `id` is a number (matches backend integer PKs; see brief
 * 08 §Timezones + IDs). Other fields are optional so we can hydrate a stub
 * from a `UserClub` in the auth response before a full /clubs/:id load.
 */
export interface Club {
  id: number
  name: string
  /** Canonical `clubs_data.slug` — the key used for every Venue-stack
   *  public endpoint (`/public/clubs/:slug/*`). Brief 110 (2026-11-21)
   *  fixed a resolve-handler mislabel so this now returns the real
   *  slug rather than the subdomain. Prefer `subdomain` for
   *  tenant-routing URLs. */
  slug?: string | null
  /** Tenant routing key — the leftmost label on the public site's
   *  `<subdomain>.torny.pro` URL. For most clubs this equals `slug`;
   *  for the ~2 clubs where the two differ (brief 110), this is the
   *  value to build preview URLs against. Absent on older response
   *  shapes that predate brief 110. */
  subdomain?: string | null
  domain?: string | null
  /** The local part of the club's receive-and-send mailbox (brief 100).
   *  Full address is `<email_handle>@torny.pro`. Null when the backend
   *  hasn't provisioned one (older clubs pre-migration 155). */
  emailHandle?: string | null
  brandPrimary?: string | null
  /** Optional accent-colour override. When null, public site falls
   *  back to the colour-scheme preset. Brief 81. */
  brandAccent?: string | null
  /** Brief 152 — per-club site palette (ground / surface / ink /
   *  hairline / fog). Any key null or absent = fall back to the
   *  design-tokens default at render time. Lets the club theme the
   *  entire site (not just accent dots) because `PageRenderer` writes
   *  these onto the page-blocks wrapper as `--color-*` overrides, and
   *  every block already consumes design tokens so the cascade does
   *  the themeing for free. */
  brandPalette?: import('./resources/clubs').ClubPalette | null
  /** Brief 153 — richer theme model (preset + role overrides).
   *  Brief 154 adds type_personality + structure sub-objects and lets
   *  `preset` reference a `customThemes[].slug` on the same club.
   *  Supersedes brandPalette but coexists. */
  clubTheme?: import('./resources/clubs').ClubTheme | null
  /** Brief 154 — admin-saved theme bundles that appear in the preset
   *  grid alongside Torny's. Null / absent = none saved. */
  customThemes?: import('./resources/clubs').CustomTheme[] | null
  logoUrl?: string | null
  faviconUrl?: string | null
  /** Image treatment preset for the public site (brief 79). One of
   *  `'soft'` | `'studio'` | `'archive'`. Server defaults to `'soft'`
   *  when the admin hasn't picked. Absent until the backend ships the
   *  public hydrate field — FE defaults to `'soft'` then. */
  imageStyle?: 'soft' | 'studio' | 'archive'
  /** Present on `/site` payloads and any full club load; absent on stubs. */
  fonts?: ClubFonts
  /** Present on `/site` payloads and any full club load; absent on stubs. */
  style?: ClubStyle
  /** Present on `/site` payloads and any full club load; absent on stubs. */
  colorScheme?: ClubColorScheme
  /** Present on `/site` payloads; header + footer link trees. */
  navigation?: ClubNavigation
  /** Resolved chrome variants per brief 129 — always populated on
   *  `/site` and `/clubs/:id`, falls back to platform defaults
   *  (`classic` / `columns`) when the club has stored nulls. */
  chrome?: import('./resources/chromeVariants').ClubChrome
}

export interface Member {
  id: ID
  clubId: ID
  firstName: string
  lastName: string
  email: string
  phone: string | null
  status: 'active' | 'pending' | 'lapsed' | 'life'
  role: 'player' | 'member' | 'admin' | 'owner'
  membershipTypeId: ID | null
  joinedAt: string
}

/** Backend event-type whitelist per brief 33. */
export type EventType = 'tournament' | 'pennant' | 'social' | 'training' | 'other'

export type BowlsFormat = 'singles' | 'pairs' | 'triples' | 'fours' | 'other'

/** Short RSVP preview entry attached to public event responses. */
export interface EventRsvpPreview {
  initials: string
  avatar_url: string | null
}

/**
 * Public event shape — returned by GET /public/clubs/:slug/events and
 * present on /site.events_upcoming[]. Matches brief 33 §1 exactly.
 */
/** Whether a calendar row originated from a `club_events` record or a
 *  first-class tournament. Both sources travel through the same
 *  `/public/clubs/{slug}/events` endpoint under one merged array. */
export type CalendarSource = 'event' | 'tournament'

export interface PublicEvent {
  /** Where this row came from — `event` for club_events, `tournament`
   *  when the backend merged in a real tournament (with details on
   *  the nested `tournament` block below). */
  source: CalendarSource
  id: number
  slug: string
  title: string
  excerpt: string | null
  event_type: EventType
  format: BowlsFormat | null
  starts_at: string
  ends_at: string | null
  location: string | null
  cover_url: string | null
  host_name: string | null
  host_avatar_url: string | null
  capacity: number | null
  is_ticketed: boolean
  rsvp_open: boolean
  rsvp_going_count: number
  rsvp_maybe_count: number
  rsvp_going_preview: EventRsvpPreview[]
  /** Present only when `source === 'tournament'`. Carries the tournament-
   *  specific extras that a plain event doesn't have. */
  tournament?: PublicCalendarTournament
}

export interface PublicCalendarTournament {
  status: 'published' | 'entries_closed' | 'in_progress' | 'complete'
  category: 'open' | 'restricted' | 'championship' | 'junior' | 'veterans' | 'social'
  gender_scope: 'mens' | 'womens' | 'mixed' | null
  entry_fee_cents: number
  currency: string
  prize_pool_cents: number | null
  entries_open_at: string | null
  entries_close_at: string | null
  confirmed_count: number
  spots_remaining: number
}

/**
 * Authed / CRM-facing event shape. Matches the CRUD endpoint response
 * (primary CDK stack, migration 058 + 099). Different field names +
 * boolean-as-int from PublicEvent — the two live on different backends
 * and have divergent conventions.
 */
export interface Event {
  event_id: number
  club_id: number
  title: string
  slug: string | null
  excerpt: string | null
  event_type: EventType
  format: BowlsFormat | null
  description_html: string | null
  start_datetime: string
  end_datetime: string | null
  all_day: 0 | 1
  location: string | null
  cover_image_url: string | null
  link_url: string | null
  capacity: number | null
  host_user_id: number | null
  host_name: string | null
  is_ticketed: 0 | 1
  rsvp_open: 0 | 1
  is_published: 0 | 1
  created_by: number
  created_at: string
  updated_at: string
}

export interface TeamSelection {
  id: ID
  eventId: ID
  clubId: ID
  publishedAt: string | null
  notes: string | null
  teams: Team[]
}

export interface Team {
  id: ID
  name: string
  positions: TeamPosition[]
}

export interface TeamPosition {
  role: 'lead' | 'second' | 'third' | 'skip' | 'reserve'
  memberId: ID | null
  status: 'confirmed' | 'guest' | 'pending'
}

export interface Device {
  id: ID
  userId: ID
  platform: 'ios' | 'android' | 'web'
  token: string
  appVersion: string | null
  lastSeenAt: string
}

export type CommunicationChannel = 'push' | 'email' | 'in_app' | 'sms'

export interface CommunicationDraft {
  audienceFilter: Record<string, unknown>
  channels: CommunicationChannel[]
  subject: string
  body: string
  scheduleAt: string | null
}
