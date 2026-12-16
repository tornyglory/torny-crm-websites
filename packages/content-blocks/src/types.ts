import type { ClubPalette, ClubTheme, CustomTheme, PublicTournamentCard } from '@torny/api-client'

export type { ClubPalette, ClubTheme, CustomTheme }

export type BlockType =
  | 'hero'
  | 'richText'
  | 'eventList'
  | 'eventsCalendar'
  | 'honourBoard'
  | 'honourBoardSearch'
  | 'tournamentSearch'
  | 'upcomingTournamentsList'
  | 'upcomingTournamentHero'
  | 'membersSearch'
  | 'membershipJoinForm'
  | 'peopleGrid'
  | 'venueHireHero'
  | 'venueSpaces'
  | 'venuePackages'
  | 'venueBooking'
  | 'gallery'
  | 'bistroMenu'
  | 'sponsors'
  | 'contactForm'
  | 'membershipCta'
  | 'ctaBanner'
  | 'mediaSplit'
  | 'sectionTitle'
  | 'pullQuote'
  | 'featureGrid'
  | 'faqAccordion'
  | 'fullBleedImage'
  | 'fullBleedMedia'
  | 'timeline'
  | 'twoColumn'
  | 'divider'
  | 'customAi'
  | 'reviews'
  | 'clubPillars'
  | 'openingHours'

export interface BlockBase<T extends BlockType, P> {
  id: string
  type: T
  props: P
}

export interface HeroStat {
  value: string
  label: string
}

/** Shared heading-size scale used by every hero block (HeroBlock,
 *  FullBleedMediaBlock, FullBleedImageBlock, VenueHireHeroBlock,
 *  UpcomingTournamentHeroBlock). Each block renders at a sensible default
 *  so existing published layouts don't shift — admins override per block
 *  in the editor when they want to tune the statement weight.
 *
 *  Steps (desktop → mobile):
 *    sm — 48 / 44 / 40 / 32
 *    md — 72 / 64 / 56 / 40
 *    lg — 88 / 80 / 64 / 44
 *    xl — 112 / 96 / 72 / 48 */
export type HeroHeadingSize = 'sm' | 'md' | 'lg' | 'xl'

/** Shared section-heading scale used by every non-hero block that renders
 *  a title. Deliberately identical values to HeroHeadingSize so "Medium"
 *  on a section block and "Medium" on a hero block render at the same
 *  pixel size — no more same-label-different-size surprises. Each block
 *  keeps its own baseline when the admin hasn't picked a size yet. */
export type SectionHeadingSize = HeroHeadingSize

export interface HeroProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  heading: string
  /** Hero heading scale — see HeroHeadingSize. Defaults to `'md'` so
   *  existing published layouts keep rendering at 72px. */
  headingSize?: HeroHeadingSize
  subheading?: string
  eyebrow?: string
  description?: string
  imageUrl?: string
  /** Row id from the block-images API — needed for later DELETE/PATCH. */
  imageId?: number | null
  /** Dark-blur eyebrow pill floated top-left of the media card. Same as the
   *  venue-hire hero card eyebrow — brand-accent dot + mono uppercase text. */
  mediaCaption?: string
  primaryCta?: { label: string; href: string }
  secondaryCta?: { label: string; href: string }
  stats?: HeroStat[]
  /** Bright white pill floated top-right of the media card — e.g. `"NEW · SPRING SEASON"`. */
  cardBadge?: string
  /** Gradient tone used when no `imageUrl` is supplied. Defaults to `sky`. */
  cardTone?: 'accent' | 'ink' | 'mint' | 'tangerine' | 'violet' | 'sky'
  /** Optional overlay quote card in the bottom-right of the media card. */
  testimonial?: {
    quote: string
    authorName: string
    authorRole?: string
    authorInitials?: string
    authorAvatarUrl?: string
  }
}

export interface RichTextProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  html: string
}

export interface EventListProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  /** Small mono label above the heading. Auto = "This month · September 2026". */
  eyebrow?: string
  heading?: string
  /** Section-level title scale — see SectionHeadingSize. */
  headingSize?: SectionHeadingSize
  description?: string
  limit?: number
  upcomingOnly?: boolean
  /** Show the filter chips row (All / event types). Default true. */
  showTypeChips?: boolean
  /** "See the full calendar" style CTA in the top-right of the header. */
  ctaLabel?: string
  ctaHref?: string
}

/** Full-page events calendar block — month grid + highlights + stats.
 *  Reads from brief 33's public per-month endpoint (with a /site fallback). */
export interface EventsCalendarProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  description?: string
  /** Highlights to show in the right column. Defaults to the next 4 events. */
  highlightsCount?: number
  /** Whether to render the "Add to my calendar" iCal button. */
  showIcalExport?: boolean
}

export interface HonourBoardProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  description?: string
  /** Which honour-board category to feature. Defaults to Champion of Champions. */
  categorySlug?: string
  /** How many recent winners to show in the strip below the champion feature card. */
  yearsToShow?: number
  ctaLabel?: string
  ctaHref?: string
}

/** Searchable full-page honour board block — reads from brief 31's public
 *  endpoints. Owner-configurable copy at the top; everything below is data. */
export interface HonourBoardSearchProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  description?: string
  /** Rows per page fetch. Defaults to 50 on server-side. */
  pageSize?: number
}

/** Searchable tournaments block — reads from brief 47's public discovery
 *  endpoints. Two scopes:
 *   - `club`   → filter to this site's own tournaments (uses BlockContext.clubSlug)
 *   - `network` → everything on Torny, no host filter
 *  The block renders a left filter rail (format / category / gender chips
 *  + "only open" toggle) alongside an editorial main column with a
 *  dark-ink featured card and a list of tournament rows. Falls back to a
 *  friendly placeholder in the CRM preview where no clubSlug is injected. */
export interface TournamentSearchProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  description?: string
  /** `club` (default) restricts to the current club. `network` shows every
   *  public tournament across Torny. */
  scope?: 'club' | 'network'
  /** Rows per page fetch. Defaults to 12. */
  pageSize?: number
  /** Show the format / status filter chip row. Default true. */
  showFilterChips?: boolean
  /** Show the search input. Default true. */
  showSearch?: boolean
  /** Only surface tournaments where entries are currently open. Default false. */
  openOnly?: boolean
  /** Optional CTA in the top-right — links out to the full torny.co finder. */
  ctaLabel?: string
  ctaHref?: string
}

/** Compact upcoming-tournaments strip for a club homepage — three-row
 *  list with big date tile, description, and progress bar / CTA per row. */
export interface UpcomingTournamentsListProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  description?: string
  /** How many tournaments to show. Defaults to 3. */
  limit?: number
  /** "View all →" pill in the top-right. */
  ctaLabel?: string
  ctaHref?: string
  /** `club` (default) filters to the current club. `network` shows all. */
  scope?: 'club' | 'network'
}

/** Cross-category wayfinder — one featured item from each of Events,
 *  Tournaments, and Honour Board in a single 3-column strip. For the
 *  homepage, lets a visitor see what's happening across the whole club
 *  at a glance. See Paper · "Club Pillars · One-per-category showcase".
 *
 *  Each slot auto-picks a featured item from its data source (next
 *  upcoming event, nearest open tournament, most recent honour entry)
 *  unless the author pins a specific id. */
export type ClubPillarCategory = 'events' | 'tournaments' | 'honourBoard'

export interface ClubPillarSlotProps {
  category: ClubPillarCategory
  /** Pin a specific item by id. Omit = auto-pick. Events use
   *  numeric/string event ids; tournaments use the tournament slug;
   *  honour-board slots use `${category_slug}:${year}`. */
  pinned?: string | number
  /** Per-slot hero image URL. When set, replaces the auto-gradient on
   *  the card's hero tile. Combined with `titleOverride` + `descriptionOverride`
   *  this lets the author fully control a slot even when the data
   *  source returns nothing (e.g. featuring an upcoming tournament
   *  that isn't open for entries yet). */
  imageUrl?: string
  /** Block-images row id for the slot's hero. Mirrors the pattern used
   *  by Hero / FullBleedImage / MediaSplit so later PATCH/DELETE on
   *  the block-images API cleans up correctly. */
  imageId?: number | null
  /** Replace the auto-picked title. Useful when the author wants
   *  category-sensible framing ("This year's champion") rather than
   *  the raw record name. */
  titleOverride?: string
  /** Replace the auto-picked description. */
  descriptionOverride?: string
  /** Per-card primary action. Falls back to a category-sensible default
   *  ("Book in" / "Enter" / "Read story"). */
  primaryCta?: { label: string; href: string }
  /** Footer "see all" link. Defaults to the category index page
   *  (`/events`, `/tournaments`, `/honour-board`). */
  secondaryCta?: { label: string; href: string }
  /** Right-aligned mono label on the category tag row. "14 upcoming",
   *  "6 open now", "Since 1962". Defaults to a count derived from the
   *  context data. */
  countLabel?: string
}

export interface ClubPillarsProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  description?: string
  /** Light panel (default) vs ink-anchored hero panel. */
  variant?: 'default' | 'dark'
  /** Exactly three slots. Duplicates throw a dev warning and the second
   *  occurrence renders a "swap me" placeholder. Omitting slots entirely
   *  falls back to `['events', 'tournaments', 'honourBoard']`. */
  slots?: [ClubPillarSlotProps, ClubPillarSlotProps, ClubPillarSlotProps]
}

/** Full-bleed statement block for one featured tournament — cover image,
 *  big display type, glassmorphic details card with countdown + progress. */
export interface UpcomingTournamentHeroProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  /** Force a specific tournament by its slug. Leave blank to auto-pick
   *  the next tournament closing entries. */
  tournamentSlug?: string
  /** Override the intro sub-paragraph — otherwise falls back to the
   *  tournament's own subtitle / description. */
  description?: string
  primaryLabel?: string
  secondaryLabel?: string
  /** Hero heading scale — defaults to `'lg'` to preserve the current
   *  statement weight. */
  headingSize?: HeroHeadingSize
}

/** Position group used by the public members directory (brief 35).
 *  Brief 146 widened the set to match the CRM's full list so public-
 *  directory blocks can surface Coach / Junior / Life / Captain /
 *  Volunteer buckets too. `'staff'` stays as a legacy alias for
 *  backwards compat with existing rows. */
export type MemberPositionGroup =
  | 'board'
  | 'committee'
  | 'coach'
  | 'captain'
  | 'junior'
  | 'volunteer'
  | 'life'
  | 'player'
  | 'member'
  | 'staff' // legacy

/** "Meet the club" block — reads from brief 35's public members endpoint.
 *  Doubles as a curated staff / board block when `positions` is set. */
export interface MembersSearchProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  description?: string
  /** Restrict to a subset of position groups. Empty/undefined = all. */
  positions?: MemberPositionGroup[]
  /** Preselect a chip within the allowed positions. Defaults to `all`. */
  defaultPosition?: 'all' | MemberPositionGroup
  showFilterChips?: boolean
  showSearch?: boolean
  /** Rows per fetch page. Defaults to 24. */
  pageSize?: number
}

export type PeopleGridTone = 'accent' | 'ink' | 'mint' | 'tangerine' | 'violet' | 'sky'

export interface PeopleGridPerson {
  /** Full name — big display type on the card. */
  name: string
  /** Small mono line under the name — role, title, or committee post. */
  role?: string
  /** Body paragraph describing the person. Two–three sentences fits best. */
  body?: string
  /** Optional email rendered muted at the card foot. */
  email?: string
  /** Fallback initials shown when there's no avatar image. Auto-derived from name if omitted. */
  initials?: string
  /** Optional avatar image URL — takes precedence over initials. */
  avatarUrl?: string
  /** Circle avatar tint from the site palette. */
  tone?: PeopleGridTone
}

export interface PeopleGridProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  /** Right-aligned intro copy on the header row. */
  subheading?: string
  people: PeopleGridPerson[]
  /** Cards per row on desktop. Default 4. */
  columns?: 2 | 3 | 4
}

/** Reusable palette slot for venue blocks — shared with PeopleGrid. */
export type VenueTone = PeopleGridTone

export interface VenueStat {
  value: string
  label: string
}

export interface VenueTestimonial {
  quote: string
  authorName: string
  authorRole?: string
  authorInitials?: string
  authorAvatarUrl?: string
}

export interface VenueHireHeroProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading: string
  /** Hero heading scale — defaults to `'md'`. */
  headingSize?: HeroHeadingSize
  description?: string
  /** Three stat pills under the description. */
  stats?: VenueStat[]
  primaryCta?: { label: string; href: string }
  secondaryCta?: { label: string; href: string }
  /** Right-side feature card. */
  cardEyebrow?: string
  /** Bright badge floated over the card — e.g. "3 FRIDAYS FREE IN OCT". */
  cardBadge?: string
  /** Colour treatment for the right card. Defaults to `tangerine`. */
  cardTone?: VenueTone
  /** Background photo URL for the card. Falls back to the tone gradient. */
  cardImageUrl?: string
  /** Row id from the block-images API — needed for later DELETE / PATCH
   *  via the ImagePicker component. */
  cardImageId?: number | null
  /** Overlay quote card. Positioned bottom-right of the feature card. */
  testimonial?: VenueTestimonial
  /** Which side the feature card sits on at desktop widths. Defaults to
   *  `'right'` (copy left, card right). `'left'` swaps them. On mobile
   *  the grid collapses to a single column — the card always drops below
   *  the copy regardless. */
  mediaSide?: 'left' | 'right'
}

export interface VenueSpaceItem {
  name: string
  /** Small mono line above the name — e.g. "MOST BOOKED". */
  badge?: string
  /** Coloured card treatment on the top half of the card. */
  tone?: VenueTone
  /** Optional photo behind the tone. */
  imageUrl?: string
  /** Short blurb rendered under the name. */
  description?: string
  /** Detail rows on the card. */
  capacity?: string
  availability?: string
  included?: string
  price?: string
  priceUnit?: string
  ctaLabel?: string
  ctaHref?: string
}

export interface VenueSpacesProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  /** Right-aligned CTA link on the header row. */
  ctaLabel?: string
  ctaHref?: string
  spaces: VenueSpaceItem[]
}

export interface VenuePackageItem {
  /** Big display name — e.g. "Team afternoon". */
  name: string
  /** Small mono eyebrow — e.g. "HALF DAY". */
  eyebrow?: string
  /** Highlighted badge — e.g. "MOST POPULAR". */
  badge?: string
  price?: string
  /** Line under the price — e.g. "up to 20 people". */
  priceSuffix?: string
  /** Ticked list of what's included. */
  includes?: string[]
  /** Small print at the bottom of the includes list. */
  smallPrint?: string
  ctaLabel?: string
  ctaHref?: string
  /** Turns the card black with white type (for the "hero" tier). */
  featured?: boolean
}

export interface VenuePackagesFooter {
  eyebrow?: string
  text?: string
  ctaLabel?: string
  ctaHref?: string
  contactName?: string
  contactRole?: string
  contactInitials?: string
  contactAvatarUrl?: string
}

export interface VenuePackagesProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  description?: string
  packages: VenuePackageItem[]
  footer?: VenuePackagesFooter
}

// ── Venue booking wizard ──────────────────────────────────────
// 3-step public booking flow matching Paper's "Booking · Step N" and
// "Booking · Confirmation" artboards. Owner configures a package list;
// each package carries its own time slots + add-ons so the wizard can
// price the booking without any backend call. Submit sinks into the
// Enquiries inbox with a structured JSON payload in the message (brief
// 62 proposes graduating this to a proper `venue_bookings` resource
// once deposit payments are needed).

export interface VenueBookingSlot {
  /** Server-assigned id — populated in fetch mode (brief 73). Required
   *  on the submit payload (brief 62 §1). Null in props-mode fallback. */
  id?: number
  /** Short label — "Afternoon · 2pm – 6pm". */
  label: string
  /** Mono eyebrow under the label — e.g. "4 hours · $720 · Most booked". */
  sub?: string
  /** Brief 109 §2.1 — owner-managed marketing badge (max 40 char).
   *  Rendered as a pill above the card title when present. Never
   *  fabricated — null/undefined means "no badge". */
  badge?: string | null
  /** Base price for this slot. Added to the running total. */
  price: number
  /** Brief 109 §3.4 — slot duration in hours (e.g. `4` for "9am – 1pm").
   *  Combined with `defaultStartTime` to compute the slot's start
   *  instant for lead-time gating. */
  durationHours?: number | null
  /** Brief 109 §3.4 — slot start as `HH:MM:SS` in the club's tz. Used
   *  with the picked date to compute the start instant (vs
   *  `lead_blocked_until`). */
  defaultStartTime?: string | null
  /** Brief 85 §5 — simultaneous bookings the slot can hold. Almost
   *  always 1 for exclusive venue slots. */
  maxBookings?: number
  /** Hidden from the picker when true (sold out / dark hours). */
  disabled?: boolean
  /** Pre-selects this slot when the wizard mounts. */
  defaultSelected?: boolean
}

export interface VenueBookingAddon {
  /** Server-assigned id — populated in fetch mode. Required on the
   *  submit payload. */
  id?: number
  /** "Grazing platters". */
  name: string
  /** One-line description under the name. */
  description?: string
  /** Per-unit price. */
  price: number
  /** Suffix shown next to the price — "/ platter", "/ session", "/ hour". */
  priceSuffix?: string
  /** When present, renders a counter instead of a checkbox. */
  countable?: boolean
  /** Starting quantity when countable (defaults to 1 on first tick). */
  defaultQuantity?: number
  /** Starts checked / counted. */
  defaultSelected?: boolean
  /** Brief 109 §2.1 — optional slot-scope filter. `null`/undefined =
   *  applies to every slot. `number[]` = only render when the chosen
   *  slot's id is in the array. */
  appliesToSlotIds?: number[] | null
}

export interface VenueBookingPackage {
  /** Server-assigned id — populated in fetch mode. Required on the
   *  submit payload. Null in props-mode fallback (demo data only). */
  id?: number
  /** Matches `?package=` on the URL. Admins mirror the slug used in the
   *  VenuePackages block's `ctaHref`. */
  slug: string
  /** Human name — "The clubhouse". */
  name: string
  /** Short line under the name on the booking summary. */
  sub?: string
  slots: VenueBookingSlot[]
  addons?: VenueBookingAddon[]
  /** Fixed add-on charged every booking (refundable bond, cleaning fee).
   *  Shown as a separate line in the summary. */
  bondAmount?: number
  bondLabel?: string
}

export interface VenueBookingOccasion {
  /** "Birthday", "Wedding", … */
  label: string
  /** Pre-selected when the wizard opens. */
  defaultSelected?: boolean
}

/** Public-site venue booking wizard — Paper artboards CQV-0 / CVC-0 / CZU-0. */
export interface VenueBookingProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  description?: string
  /** The packages this wizard can book. The URL `?package=slug` picks one;
   *  without a match it falls back to the first package. When
   *  `fetchPackages` is true, these act as a fallback — fetched packages
   *  take precedence. */
  packages: VenueBookingPackage[]
  /** Opt into brief 73's package resource. When true, the block calls
   *  `publicVenuePackages.list(clubSlug)` on mount and uses the fetched
   *  packages (+ fetched deposit %) instead of the `packages` prop. The
   *  prop is kept as a graceful fallback if the fetch fails or returns
   *  empty. Default false so existing published blocks don't change
   *  behaviour until an admin flips the toggle. */
  fetchPackages?: boolean
  /** Occasion chips on Step 2 (Birthday / Wedding / Corporate day / …). */
  occasions?: VenueBookingOccasion[]
  /** Dropdown options for the "setup style" field. */
  setupStyles?: string[]
  /** Deposit as a percentage of the total (0–100). Default 25. */
  depositPercent?: number
  /** The person the enquiry lands on. Shown on the confirmation card. */
  hostName?: string
  hostRole?: string
  hostInitials?: string
  hostPhone?: string
  /** Minimum lead time in days — dates before `today + N` are greyed out
   *  on the calendar. Default 14. */
  leadTimeDays?: number
  /** Primary CTA label on the final step. */
  submitLabel?: string
  /** Copy under the confirmation hero. `{host}` is substituted for the
   *  configured hostName. */
  confirmationSubtitle?: string
  /** Per-block pause switch — when true, the wizard renders the
   *  "bookings paused" card instead of the 3-step flow. OR'd with the
   *  server-side `venue_packages_settings.is_active` flag (Venue
   *  packages → Settings), so turning off either one pauses this
   *  block. Lets admins pause one page (e.g. a function-hire page
   *  during renovation) without affecting the rest of the site.
   *  Default false. */
  bookingsPaused?: boolean
  /** Title shown on the paused card. Defaults to "Taking bookings". */
  pausedTitle?: string
  /** Body copy on the paused card. Defaults to a friendly "We're taking
   *  bookings — to organise or discuss, call the club on {phone} or
   *  email {email}" that degrades gracefully when phone/email are
   *  missing. `{phone}` and `{email}` tokens get substituted. */
  pausedMessage?: string
}

export interface GalleryImage {
  url: string
  alt?: string
  /** Small mono pill label rendered bottom-left of the tile. */
  caption?: string
  /** Colour swatch shown while the image loads / when no url is set — matches the Paper "coloured tile" preview. */
  tone?: PeopleGridTone
  /** Tile spans two grid columns. Use sparingly for feature shots. */
  wide?: boolean
  /** Tile spans two grid rows (taller aspect). */
  tall?: boolean
}

export interface GalleryProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  /** Right-aligned link on the header row — e.g. "Open full gallery →". */
  ctaLabel?: string
  ctaHref?: string
  images: GalleryImage[]
}

/** A single PDF menu row in BistroMenuBlock. All text fields are
 *  admin-editable copy — no server-side file introspection, admins
 *  pass the page count / file size pill by hand so clubs can match the
 *  "2 pages · 320 KB" rhythm without us round-tripping the PDF. */
export interface BistroMenuItem {
  /** e.g. "Lunch menu". */
  title: string
  /** Short descriptor under the title, e.g. "Sandwiches, salads, sides.
   *  Served 12 – 2:30, Wed through Sun." */
  description?: string
  /** Direct URL to the PDF — opens in a new tab. */
  pdfUrl: string
  /** Row id from the block-pdfs API (brief 118). Kept on the block
   *  layout so replacing a PDF can DELETE the previous row. Null until
   *  the admin uploads via PdfPicker; legacy layouts with just a pasted
   *  URL keep rendering fine. */
  pdfId?: number | null
  /** Mono pill meta on desktop and the bottom metadata row on mobile.
   *  Admin-authored — e.g. "2 pages · 320 KB" or "1 page". Both halves
   *  are optional; renders only what's present. */
  pageCountLabel?: string
  fileSizeLabel?: string
  /** Tangerine-accented "· Updated …" stamp next to the row title. */
  updatedLabel?: string
}

/** Sponsor tile in SponsorsBlock. Logo is required; a tier pill +
 *  descriptor line are both optional. */
export interface SponsorItem {
  /** Business name. Also used as the fallback text inside the logo tile
   *  when no logoUrl is supplied, and as the link's aria-label. */
  name: string
  /** URL for the sponsor's logo. Rendered via object-fit: contain so
   *  landscape / square / portrait all sit tidily. */
  logoUrl?: string
  /** Optional caption under the sponsor name — "Est. 2011", "Wellington",
   *  "Law since 1962". Rendered in mono small-caps. */
  caption?: string
  /** Optional tier pill shown top-left of the tile. Free-text so clubs
   *  can run "Platinum" / "Gold" / "Silver" / "Bronze" or their own
   *  naming ("Clubhouse partner", etc.). Omit to hide the pill. */
  tier?: string
  /** Opens the sponsor's site in a new tab. Omit to render as a
   *  non-interactive tile. */
  href?: string
}

export interface SponsorsProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  description?: string
  /** "Become a sponsor" style link on the right edge of the header row.
   *  Both label + href must be set to render the link. */
  ctaLabel?: string
  ctaHref?: string
  sponsors: SponsorItem[]
}

/** Shape of a single review. Rendered as a card in `full` variant, as a
 *  mini tile in `compact`. All content is admin-authored today — future
 *  briefs may fold in external sources (Google Business, Facebook). */
export interface ReviewItem {
  /** Reviewer display name. Required. */
  author: string
  /** Optional context under the name — "New member", "Visiting club",
   *  "Member since 2008". Rendered one line. */
  authorRole?: string
  /** Optional avatar image URL. When absent the renderer derives
   *  initials from `author` and paints them on a coloured chip. */
  authorAvatarUrl?: string
  /** Optional explicit initials — used when the auto-derived letters
   *  don't match the admin's intent (e.g. "José María" → "JM"). */
  authorInitials?: string
  /** Avatar background colour when no image is set. Any valid CSS
   *  colour; falls back to ink when omitted. */
  authorAvatarColor?: string
  /** Short bolded lead-in rendered in the display face. Carries the
   *  review's "hook" — e.g. "The best introduction to bowls I could
   *  have asked for." */
  pullQuote?: string
  /** Body paragraph of the review. */
  body: string
  /** 1..5 integer or half-step (3.5, 4.5). Omit to hide stars for
   *  this item. Display clamps to [0, 5]. */
  rating?: number
  /** Human-readable date — admins type what they like ("3 weeks ago",
   *  "Member since 2008", "October 2026"). No parsing. */
  dateLabel?: string
  /** Pill badge on the right of the author row — "Google", "Facebook",
   *  "Torny". Free-text so clubs can label it however they want. */
  source?: string
}

export interface ReviewsProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  /** Two layouts share the data shape:
   *   - `full`: editorial header + 3-card grid + CTA row (Paper "Reviews · Desktop")
   *   - `compact`: header strip + inverted score panel + 2 mini cards (Paper "Reviews · Compact")
   *  Admins pick in the editor; both render identically well. */
  variant?: 'full' | 'compact'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  description?: string
  /** Aggregate score shown large at the top of the block. Admins can
   *  override it (own curated reviews) or let the block compute it
   *  from `reviews` when omitted. Rendered to one decimal. */
  averageRating?: number
  /** Count beside the stars ("Based on 127 reviews"). Same override
   *  rule as `averageRating` — admins override or the block falls
   *  back to `reviews.length`. */
  reviewCount?: number
  /** Comma-separated attribution line — "Google · Facebook · Torny".
   *  Omit to hide. */
  sources?: string
  /** Secondary link in the editorial header / `full` CTA row. Both
   *  label + href must be set to render. */
  seeAllLabel?: string
  seeAllHref?: string
  /** Primary "share your experience" CTA. Both label + href required. */
  leaveReviewLabel?: string
  leaveReviewHref?: string
  /** Short copy next to the CTA pair in `full` variant. */
  ctaCopy?: string
  reviews: ReviewItem[]
}

export interface BistroMenuProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  description?: string
  /** "Book a table" style CTA under the description. Omit either side to
   *  hide the button. */
  bookingLabel?: string
  bookingHref?: string
  /** The list of downloadable PDFs. Empty array renders an empty state. */
  menus: BistroMenuItem[]
}

/**
 * Full-page membership join form. Reads the club's membership tiers from
 * BlockContext (no separate fetch) and POSTs the completed form to the
 * public applications endpoint (see backend brief 38).
 */
export interface MembershipJoinFormProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  description?: string
  /** Slug the applicant navigates to on submit. Defaults to `/join/thanks`. */
  successHref?: string
  /** Optional inline confirmation copy — used if `successHref` is empty. */
  successHeadline?: string
  /** URL of the terms document. Empty = link disabled. */
  termsHref?: string
  /** URL of the privacy document. Empty = link disabled. */
  privacyHref?: string
}

export interface ContactFormProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  description?: string
  /** Rail-column copy above the "Send us a note" card. Falls back to a generic reassurance. */
  formHeading?: string
  formHint?: string
  submitLabel?: string
  successMessage?: string
  /** Show the Reach us / Find us / Hours rail. Off = full-width form only. */
  showContactRail?: boolean
  /** Show the seven-day hours card. */
  showHours?: boolean
  /** Override the topic chip labels. Empty array = no chip picker. Default: 5 topics. */
  topics?: string[]
  /** Message textarea max length — 0 = no counter shown. Default 500. */
  messageMaxLength?: number
  /** URL of the privacy document. Empty = no link rendered next to the consent copy. */
  privacyHref?: string
}

/** A single day row admins can override. Omitted days fall back to
 *  `BlockContext.hours`. Shape mirrors `/site.hours` 1:1 so the merge
 *  is trivial (non-null override row wins, else club row). `open` /
 *  `close` are `HH:MM` strings; `"00:00"` on `close` normalises to
 *  end-of-day (midnight rollover) in the renderer. */
export interface OpeningHoursOverrideRow {
  day: 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'
  is_open: boolean
  open: string | null
  close: string | null
}

/** Opening-hours + contact editorial block — paired display of the club's
 *  trading hours and street address. Reads `ctx.contact` and `ctx.hours`
 *  by default (no backend work required — brief 41 contact + brief 44 hours
 *  already expose them). Admin overrides are additive: every content string
 *  is independently overrideable so a club can brand the CTA ("Call the
 *  pro shop") without rewriting every row. See Paper · "Trading Hours +
 *  Contact · Desktop" for the layout. */
export interface OpeningHoursProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  /** Which light-mode surface token the block paints on. Orthogonal to
   *  tone — tone flips light↔dark; background picks page white vs. raised
   *  off-white. */
  background?: 'ground' | 'surface'
  /** Shared section-heading scale. */
  headingSize?: SectionHeadingSize
  eyebrow?: string
  heading?: string
  description?: string
  /** Label for the primary CTA — defaults to formatted ctx.contact.phone. */
  phoneLabel?: string
  /** CTA href — defaults to `tel:` of ctx.contact.phone. Admin can
   *  override to a bookings URL. */
  phoneHref?: string
  /** Hour-of-day format for the hours table + "open now" copy. Default
   *  `'12h'` (e.g. "10 PM", "5:30 PM"); `'24h'` renders "22:00". */
  hourFormat?: '12h' | '24h'
  /** Hide the "Open now / Closed" live chip even when hours data is
   *  available. Default false. */
  hideStatus?: boolean
  /** Hide the Email contact card. Default false. */
  hideEmail?: boolean
  /** Hide the Find us address card. Default false. */
  hideAddress?: boolean
  /** Brief 167 — named profile slug sourced from `ctx.hoursProfiles`.
   *  When set and the slug resolves, the 7-day table reads the profile's
   *  rows instead of clubwide `ctx.hours`. Null / absent / unknown slug
   *  = fall back to clubwide. `hoursOverride` below still layers on top
   *  per-day regardless of which base set wins. */
  hoursProfile?: string | null
  /** Admin-provided overrides for the 7-day rows. Omit a day = fall
   *  back to the resolved base set (profile or clubwide). Shape mirrors
   *  `/site.hours` 1:1. */
  hoursOverride?: OpeningHoursOverrideRow[]
  /** Admin override for the find-us address card. Omit = fall back to
   *  ctx.contact.address (split by \n). */
  addressLines?: string[]
  /** Admin override for the email card. Defaults to ctx.contact.email. */
  emailLabel?: string
  emailHref?: string
  /** Small line under the email — e.g. "Replies within one business day." */
  emailFootnote?: string
}

export interface MembershipCtaProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  heading: string
  headingSize?: SectionHeadingSize
  body?: string
  ctaLabel?: string
  ctaHref?: string
}

export interface CtaBannerProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel.
   *  (Separate from `background` below — background picks the visual
   *  treatment, tone flips the surrounding surface palette.) */
  tone?: 'light' | 'dark'
  heading: string
  headingSize?: SectionHeadingSize
  body?: string
  ctaLabel?: string
  ctaHref?: string
  /** Legacy — pre-brief-154 this was called `tone` and chose between the
   *  banner's three built-in visual treatments. Renamed to `background`
   *  so the new standardised `tone: 'light' | 'dark'` prop doesn't
   *  clash. */
  background?: 'accent' | 'ink' | 'surface'
}

// ── Editorial blocks (Paper "Editorial blocks" sets) ─────────────

export interface MediaSplitBadge {
  label: string
  tone?: 'green' | 'blue' | 'amber' | 'ink'
}
export interface MediaSplitProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading: string
  headingSize?: SectionHeadingSize
  bodyParagraphs?: string[]
  checklist?: string[]
  primaryCta?: { label: string; href: string }
  /** Rendered as a plain text (with an underline) after the primary CTA. */
  secondaryText?: string
  secondaryCta?: { label: string; href: string }
  imageUrl?: string
  mediaCaption?: string
  topBadge?: MediaSplitBadge
  mediaSide?: 'left' | 'right'
  background?: 'ground' | 'surface'
}

export interface SectionTitleProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading: string
  headingSize?: SectionHeadingSize
  body?: string
  align?: 'center' | 'left'
}

export interface PullQuoteProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  quote: string
  authorName?: string
  authorRole?: string
  authorInitials?: string
  authorAvatarUrl?: string
}

export interface FeatureGridItem {
  icon?: 'target' | 'people' | 'star' | 'calendar' | 'trophy' | 'sparkle' | 'coffee' | 'bolt'
  iconTone?: 'accent' | 'mint' | 'tangerine' | 'violet' | 'sky' | 'amber'
  title: string
  body?: string
  linkLabel?: string
  linkHref?: string
}
export interface FeatureGridProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  columns?: 2 | 3 | 4
  items: FeatureGridItem[]
}

export interface FaqItem {
  question: string
  answer: string
}
export interface FaqAccordionProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  supportText?: string
  cta?: { label: string; href: string }
  items: FaqItem[]
}

export interface FullBleedImageProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  imageUrl?: string
  overlayOpacity?: number
  eyebrow?: string
  heading: string
  /** Hero heading scale — defaults to `'lg'`. */
  headingSize?: HeroHeadingSize
  subheading?: string
  cta?: { label: string; href: string }
  topBadge?: { label: string; tone?: 'green' | 'blue' | 'amber' }
  bottomCaption?: string
}

/** Cinematic hero: full-bleed autoplaying video (or still image) with
 *  overlaid eyebrow + headline + body + two CTAs. Content can sit centred
 *  (dramatic default) or bottom-left (editorial / event-focused). */
export interface FullBleedMediaProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  /** `video` plays a muted autoplay loop with the usual mobile-safe
   *  attributes. `image` renders a still (same imageUrl field). */
  mediaType?: 'video' | 'image'
  /** MP4 (or any browser-native source) URL. Required when
   *  mediaType === 'video'. */
  videoUrl?: string
  /** Poster frame shown while video loads + fallback when the browser
   *  can't play it. Also used when mediaType === 'image'. */
  imageUrl?: string
  /** Where the content sits over the media. Defaults to `centre`. */
  contentPosition?: 'centre' | 'bottom-left'
  /** Scrim darkness over the media so copy stays readable. 0 = none,
   *  1 = opaque. Defaults to 0.55 (centre) / 0.6 (bottom-left). */
  overlayOpacity?: number
  /** Small pill above the headline — brand accent dot + uppercase mono. */
  eyebrow?: string
  heading: string
  /** Hero heading scale — defaults to `'xl'` (112px → 48px) to keep the
   *  current statement weight on existing published layouts. */
  headingSize?: HeroHeadingSize
  /** One short paragraph under the headline. */
  body?: string
  primaryCta?: { label: string; href: string }
  secondaryCta?: { label: string; href: string }
  /** Short caption rendered beside a hairline tick at the bottom-left
   *  (only visible on the centred layout). */
  bottomCaption?: string
  /** When true, hides the "tap for sound" chip. Useful if the video is
   *  intentionally silent. */
  hideUnmuteChip?: boolean
}

export interface TimelineEntry {
  year: string
  yearLabel?: string
  yearTone?: 'default' | 'danger' | 'accent'
  title: string
  body?: string
  tag?: string
  highlighted?: boolean
  avatarInitials?: string
}
export interface TimelineProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  entries: TimelineEntry[]
}

export interface TwoColumnItem {
  eyebrow?: string
  eyebrowTone?: 'accent' | 'amber' | 'mint' | 'violet' | 'danger'
  heading?: string
  bodyParagraphs?: string[]
}
export interface TwoColumnProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  background?: 'ground' | 'surface'
  columns: [TwoColumnItem, TwoColumnItem]
}

export interface DividerProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  variant?: 'hairline' | 'label' | 'dots' | 'spacer'
  label?: string
  height?: number
}

/** AI-generated custom block (brief TBD). Owner-authored HTML/CSS/JS,
 *  typically seeded by the Gemini proxy endpoint. Rendered inside a
 *  scoped wrapper so inline CSS can't leak onto the rest of the page.
 *  JS is opt-in via `allowJs` — off by default because it's the
 *  biggest surface for site breakage. */
export interface CustomAiPromptEntry {
  /** ISO 8601 timestamp of the generation. */
  at: string
  prompt: string
  /** Model used — e.g. `gemini-2.5-flash`. */
  model?: string
}

export interface CustomAiProps {
  /** Brief 154 — per-block light/dark mode. 'dark' flips the block's
   *  surface tokens so the whole subtree renders on an ink panel. */
  tone?: 'light' | 'dark'
  html: string
  css: string
  /** Null or empty string = no custom JS. Honoured only when
   *  `allowJs: true`; the renderer refuses to execute JS otherwise. */
  js?: string | null
  /** Explicit opt-in so admins can't accidentally ship custom JS. */
  allowJs?: boolean
  /** Short description the model returned alongside the code — shown in
   *  the CRM inspector so admins can re-read what they asked for. */
  aiNotes?: string | null
  /** Last-N prompts kept for "regenerate with tweaks". The renderer
   *  ignores this; the CRM inspector surfaces it. */
  promptHistory?: CustomAiPromptEntry[]
}

export type Block =
  | BlockBase<'hero', HeroProps>
  | BlockBase<'richText', RichTextProps>
  | BlockBase<'eventList', EventListProps>
  | BlockBase<'eventsCalendar', EventsCalendarProps>
  | BlockBase<'honourBoard', HonourBoardProps>
  | BlockBase<'honourBoardSearch', HonourBoardSearchProps>
  | BlockBase<'tournamentSearch', TournamentSearchProps>
  | BlockBase<'upcomingTournamentsList', UpcomingTournamentsListProps>
  | BlockBase<'upcomingTournamentHero', UpcomingTournamentHeroProps>
  | BlockBase<'membersSearch', MembersSearchProps>
  | BlockBase<'membershipJoinForm', MembershipJoinFormProps>
  | BlockBase<'peopleGrid', PeopleGridProps>
  | BlockBase<'venueHireHero', VenueHireHeroProps>
  | BlockBase<'venueSpaces', VenueSpacesProps>
  | BlockBase<'venuePackages', VenuePackagesProps>
  | BlockBase<'venueBooking', VenueBookingProps>
  | BlockBase<'gallery', GalleryProps>
  | BlockBase<'bistroMenu', BistroMenuProps>
  | BlockBase<'sponsors', SponsorsProps>
  | BlockBase<'contactForm', ContactFormProps>
  | BlockBase<'membershipCta', MembershipCtaProps>
  | BlockBase<'ctaBanner', CtaBannerProps>
  | BlockBase<'mediaSplit', MediaSplitProps>
  | BlockBase<'sectionTitle', SectionTitleProps>
  | BlockBase<'pullQuote', PullQuoteProps>
  | BlockBase<'featureGrid', FeatureGridProps>
  | BlockBase<'faqAccordion', FaqAccordionProps>
  | BlockBase<'fullBleedImage', FullBleedImageProps>
  | BlockBase<'fullBleedMedia', FullBleedMediaProps>
  | BlockBase<'timeline', TimelineProps>
  | BlockBase<'twoColumn', TwoColumnProps>
  | BlockBase<'divider', DividerProps>
  | BlockBase<'customAi', CustomAiProps>
  | BlockBase<'reviews', ReviewsProps>
  | BlockBase<'clubPillars', ClubPillarsProps>
  | BlockBase<'openingHours', OpeningHoursProps>

/**
 * Shape data-hydrated blocks (eventList, honourBoard) inject at render time.
 * The parent page provides this via Vue's `provide()` so blocks stay
 * data-source-agnostic and work in both the CRM preview and Nuxt sites.
 */
export interface BlockContext {
  brandPrimary?: string | null
  /** Brief 152 — per-club site palette. When present, the host
   *  (`apps/club-sites/components/PageRenderer.vue` on the public site,
   *  the CRM editor preview canvas on the admin side) writes these as
   *  `--color-*` overrides on the page-blocks wrapper so every block
   *  inherits the theme via the CSS cascade. Blocks themselves don't
   *  need to read this — they already consume design tokens via
   *  `var(--color-ink)`, `var(--color-ground)`, etc. */
  palette?: ClubPalette | null
  /** Brief 153 — richer theme model: preset slug + per-role overrides.
   *  Brief 154 extends with `type_personality` + `structure` sub-objects
   *  and lets `preset` reference a `customThemes[].slug` on the same
   *  club. Same host-emits-CSS-vars pattern as `palette` — blocks don't
   *  read this directly, they just consume role tokens (`--surface-page`,
   *  `--text-primary`, `--accent`, etc.) which `PageRenderer` resolves
   *  and writes at the page-blocks root. */
  theme?: ClubTheme | null
  /** Brief 154 — admin-saved theme bundles. Used by `PageRenderer` to
   *  resolve a custom-slug `theme.preset` without an extra round-trip:
   *  if the preset slug doesn't match a THEME_PRESETS entry, look it
   *  up here and render from `tokens`. */
  customThemes?: CustomTheme[] | null
  /** Tenant club id. Prefer this over slug/subdomain when filtering
   *  response data by club — it survives brief-110 slug drift and
   *  is stable across every endpoint that returns a `club` object. */
  clubId?: number | null
  /** Canonical `clubs_data.slug` — the key the Venue-stack
   *  `venue-packages` / `venue-availability` endpoints accept
   *  (brief 109). Pre-brief-110 this matched the subdomain for
   *  every club, but post-fix the two can differ (~2 drift clubs).
   *  Prefer `clubSubdomain` for SAM-side endpoints (events, site,
   *  variant, custom-facets) which still key on subdomain. */
  clubSlug?: string | null
  /** Tenant-routing subdomain. Brief 110 — accepted by the SAM
   *  endpoints (`site`, `events`, `tournaments`) and the Venue-stack
   *  `variant` + `custom-facets`. The majority of public endpoints
   *  key on this; only venue-packages / venue-availability key on
   *  `clubSlug`. Falls back to `clubSlug` when the host hasn't
   *  wired brief 110 yet. */
  clubSubdomain?: string | null
  events?: Array<{
    id: number | string
    title: string
    starts_at: string
    ends_at?: string | null
    location?: string | null
    excerpt?: string | null
    slug?: string
    /** Event type from brief 20 (tournament / social / meeting / …). */
    event_type?: string | null
    format?: string | null
    host_name?: string | null
    capacity?: number | null
    rsvp_going_count?: number
    rsvp_maybe_count?: number
    rsvp_going_preview?: Array<{ initials: string; avatar_url?: string | null }>
  }>
  membershipTiers?: Array<{
    id: number
    type_name: string
    description?: string | null
    cadence?: 'annual' | 'monthly' | 'season' | null
    fee?: number | null
    is_default: boolean
    /** Optional palette rotation slot — matches CRM Settings tier tone. */
    tone?: string | null
    /** Row order set in CRM. Falls back to array position when absent. */
    sort_order?: number
  }>
  /** Club-level billing cadence — used by the join-form price suffix. */
  cadence?: 'annual' | 'monthly' | 'season' | null
  /** First-year discount flag from the tiers settings. Drives the "20% off first year" chip. */
  firstYearDiscount?: boolean
  /** Club contact block — reads from /site.contact so the ContactFormBlock rail renders real details. */
  contact?: {
    email?: string | null
    phone?: string | null
    address?: string | null
    google_maps_url?: string | null
    /** Brief 137 — map pin coordinates. Both-or-neither; either both
     *  numeric or both null. ContactFormBlock reads these to render
     *  the Leaflet + OSM tile map when both are set, falling back to
     *  the decorative SVG placeholder when they're null. */
    latitude?: number | null
    longitude?: number | null
  }
  /** Weekly opening hours — one row per day, keeps day order. */
  hours?: Array<{
    day: 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'
    is_open: boolean
    open: string | null
    close: string | null
  }>
  /** Brief 167 — named weekly-hours profiles (Bistro, Pro shop, Winter …).
   *  Keyed by slug. Each row carries a `windows` array (0–3 pairs) so a
   *  bistro can model lunch + dinner on one day. `windows: []` when
   *  closed; sorted ascending by `open`; `close: "00:00"` (midnight
   *  rollover) must be the last window when present. Always present on
   *  live `/site` payloads (empty object when a club has no profiles);
   *  may be null in CRM-preview contexts. `OpeningHoursBlock` reads this
   *  when its `hoursProfile` prop resolves to a known slug. */
  hoursProfiles?: Record<string, Array<{
    day: 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'
    is_open: boolean
    windows: Array<{ open: string; close: string }>
  }>> | null
  /** Brief 155 §3 — club wall-clock timezone (IANA identifier, e.g.
   *  `"Pacific/Auckland"`). Always a string on live sites; may be null
   *  in CRM-preview contexts. Blocks that need wall-clock awareness
   *  (OpeningHoursBlock's live chip) pass this to
   *  `Intl.DateTimeFormat` with a try/catch fallback to local tz. */
  timezone?: string | null
  honourEntries?: Array<{
    category_slug: string
    category_name: string
    year: number
    /** First player's display name — kept for single-name block layouts. */
    member_name: string
    /** First player's user_id, if they're a Torny user. Null for guests. */
    member_user_id?: number | null
    /** Optional short initials for the avatar chip (fallback derived from name). */
    initials?: string
    /** Optional final score, e.g. "21–14". */
    score?: string | null
    /** Optional ISO date the trophy was awarded. */
    awarded_at?: string | null
    notes?: string | null
    /**
     * Full player list — populated for multi-player entries (pairs / triples /
     * fours). `players[0]` mirrors `member_name` for single-player layouts.
     * `user_id` null means a guest / historic non-member.
     */
    players?: Array<{
      user_id: number | null
      display_name: string
      position: string | null
    }>
  }>
  /** Brief 150 — tournaments currently taking entries on this club,
   *  sorted by `entries_close_at ASC`, limit 5. Populated from
   *  `/site.upcoming_tournaments`. `ClubPillarsBlock` feature-detects
   *  this key; when the host hasn't been migrated (undefined), the
   *  block falls back to its own `tournaments.publicList` fetch. Empty
   *  array = no open tournaments right now (legitimate state — don't
   *  confuse with "server is still pre-migration"). */
  upcomingTournaments?: PublicTournamentCard[]
  /** Brief 106 — merged join-form sections (variant defaults plus any
   *  per-club overrides). Public MembershipJoinFormBlock reads this to
   *  decide which hardcoded sections to render; sections with
   *  `visible: false` are hidden end-to-end. Omitted = render every
   *  section unconditionally (backward compat for hosts that haven't
   *  wired brief 106 yet). */
  joinFormSections?: Array<{
    key: string
    label: string
    visible?: boolean
  }>
  /** Brief 105 — owner-configured custom join-form facets (active only,
   *  in display order). The MembershipJoinFormBlock groups them by
   *  `section_key` and renders the matching input per `input_type`. */
  customFacets?: Array<{
    facet_id: number
    slug: string
    label: string
    helper_text: string | null
    input_type:
      | 'select'
      | 'multi_select'
      | 'radio'
      | 'checkboxes'
      | 'text'
      | 'long_text'
      | 'number'
      | 'date'
      | 'boolean'
    options: Array<{ value: string; label: string }>
    required: boolean
    searchable: boolean
    section_key: string
    display_order: number
    is_active: boolean
  }>
  /** Public venue packages with their hero image URLs. Populated from
   *  `GET /public/clubs/:slug/venue-packages` on the host side. Blocks
   *  that display spaces / packages visually (VenueSpacesBlock) can
   *  match by slug or name and fall back to the package's
   *  `hero_image_url` when their own `imageUrl` isn't populated —
   *  so admins don't have to re-upload images they've already
   *  attached in the Venue Packages page. */
  venuePackages?: Array<{
    id: number
    slug: string
    name: string
    hero_image_url: string | null
    hero_image_alt?: string | null
  }>
}

/** Injection key. Use `Symbol.for` so multiple package versions share the same key. */
export const BLOCK_CONTEXT_KEY = Symbol.for('torny.block-context')

/**
 * Chrome (nav + footer) shared props. Site layouts pass these in — the
 * components render the same in the club-sites Nuxt app and in the CRM's
 * Website editor preview.
 */

export interface SiteChromeClub {
  name: string
  logoUrl?: string | null
  /** Fallback avatar characters when no logo — usually 2–3 uppercase letters. */
  initials?: string
  /** Small mono strapline under the club name (e.g. "Est. 1953 · Hutt Valley"). */
  strapline?: string
}

export interface NavLink {
  label: string
  /** Required for leaves. Optional on a parent that only exists to group its `children`. */
  href?: string
  /** Optional right-side badge, e.g. "4 THIS WEEK". */
  badge?: string
  /** When present, renders `target="_blank" rel="noopener"`. Auto-detected from `href` otherwise. */
  external?: boolean
  /** Sub-links shown in a dropdown (desktop) or inline expandable list (mobile). One level only. */
  children?: NavLink[]
}

export interface SiteHeaderProps {
  club: SiteChromeClub
  navLinks: NavLink[]
  /** Path of the current route — used to compute the active link. */
  currentPath?: string
  /** Secondary members link ("Members sign in"). Hidden if not provided. */
  signInHref?: string
  /** Primary CTA, right-most action ("Join the club"). Hidden if not provided. */
  primaryCta?: { label: string; href: string }
  /** When true, the mobile hamburger button appears pressed / drawer is open. */
  drawerOpen?: boolean
  /** When true, the header stays pinned to the top of the viewport on scroll. */
  sticky?: boolean
  /** @deprecated Superseded by `headerDisplay` (brief 80). Still honoured
   *  when `headerDisplay` is undefined: `logoOnly=true → 'logo'`,
   *  else `'name'` (or `'both'` when `club.logoUrl` is present and the
   *  consumer wants both — but that requires the new prop). */
  logoOnly?: boolean
  /** Brief 80 — 'logo' | 'name' | 'both'. When set, takes precedence
   *  over `logoOnly`. Falls back to the standard name-only layout when
   *  the chosen mode isn't possible (e.g. `'logo'` without `logoUrl`). */
  headerDisplay?: 'logo' | 'name' | 'both'
  /** Override text shown in the header. Falls back to `club.name` when
   *  null / undefined. Brief 80. */
  headerName?: string | null
}

export interface SocialLink {
  /** Display label (used for aria-label). */
  label: string
  href: string
  /** Icon key — the component ships SVGs for this whitelist. Matches the
   *  server-side allowed set shipped with brief 115. */
  icon:
    | 'instagram'
    | 'facebook'
    | 'twitter'
    | 'tiktok'
    | 'youtube'
    | 'linkedin'
    | 'email'
}

export interface FooterNavColumn {
  /** Uppercase mono header (e.g. "Explore"). */
  heading: string
  links: NavLink[]
}

export interface FooterContact {
  addressLines?: string[]
  email?: string
  phone?: string
  /** Live status pill (e.g. "Green open now"). Green dot indicator + label. */
  status?: string
  /** Google Maps / Apple Maps directions URL. Populated by the footer
   *  config (brief 115) when the admin provides a map link; rendered by
   *  the AddressFooter variant as the "Get directions →" link. */
  directionsUrl?: string
  /** Clubhouse hours as a list of label/time rows. Rendered by the
   *  AddressFooter variant's hours card. Empty / absent → card hides. */
  hours?: Array<{ label: string; time: string }>
}

export interface SiteFooterProps {
  club: SiteChromeClub
  /** Short description under the brand column. */
  description?: string
  socials?: SocialLink[]
  columns?: FooterNavColumn[]
  contact?: FooterContact
  /** Legal links in the bottom bar (Privacy / Terms / Cookies). */
  legalLinks?: NavLink[]
  /** Show the "Powered by Torny" mark. Defaults to true. */
  poweredBy?: boolean
  /** Admin-picked display name — same value the header uses. Falls back
   *  to `club.name` when null/undefined. Keeps the footer in sync with
   *  whatever the admin set in Settings → Brand → Display name. */
  headerName?: string | null
  /** Club's plan tier — renders as the tag next to the "Powered by Torny"
   *  wordmark ("Starter" or "Pro"). When omitted the badge falls back to
   *  the generic "OS" tag. Brief 93 — plan hydrates on the public site
   *  payload the same way it does on `/me`. */
  plan?: 'starter' | 'pro'
}
