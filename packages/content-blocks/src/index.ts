// Shared stylesheets — loaded whenever any content-blocks export is
// used, so chrome (SiteHeader/Drawer/Footer) picks up the focus-visible
// treatment even on pages that don't mount BlockRenderer.
import './styles/focus-visible.css'
// Brief 154 — per-block light/dark tone. Blocks opt in by setting
// `data-block-tone="dark"` on their root; this file remaps role tokens
// in that subtree so everything using var(--text-primary) etc. flips
// automatically. See the file for the full rationale.
import './styles/tone.css'

export { default as BlockRenderer } from './BlockRenderer.vue'
export { default as RichTextEditor } from './components/RichTextEditor.vue'
export { default as TornyDatePicker } from './components/TornyDatePicker.vue'
export { default as HeroBlock } from './blocks/HeroBlock.vue'
export { default as RichTextBlock } from './blocks/RichTextBlock.vue'
export { default as EventListBlock } from './blocks/EventListBlock.vue'
export { default as EventsCalendarBlock } from './blocks/EventsCalendarBlock.vue'
export { default as HonourBoardBlock } from './blocks/HonourBoardBlock.vue'
export { default as HonourBoardSearchBlock } from './blocks/HonourBoardSearchBlock.vue'
export { default as MembersSearchBlock } from './blocks/MembersSearchBlock.vue'
export { default as MembershipJoinFormBlock } from './blocks/MembershipJoinFormBlock.vue'
export { default as PeopleGridBlock } from './blocks/PeopleGridBlock.vue'
export { default as VenueHireHeroBlock } from './blocks/VenueHireHeroBlock.vue'
export { default as VenueSpacesBlock } from './blocks/VenueSpacesBlock.vue'
export { default as VenuePackagesBlock } from './blocks/VenuePackagesBlock.vue'
export { default as VenueBookingBlock } from './blocks/VenueBookingBlock.vue'
export { default as GalleryBlock } from './blocks/GalleryBlock.vue'
export { default as BistroMenuBlock } from './blocks/BistroMenuBlock.vue'
export { default as SponsorsBlock } from './blocks/SponsorsBlock.vue'
export { default as ContactFormBlock } from './blocks/ContactFormBlock.vue'
// Brief 137 — Leaflet + OSM pin map for the contact rail. Reads
// lat/lng from the public /site payload; lazy-loads Leaflet client-side.
export { default as ContactMap } from './blocks/ContactMap.vue'
export { default as MembershipCtaBlock } from './blocks/MembershipCtaBlock.vue'
export { default as CtaBannerBlock } from './blocks/CtaBannerBlock.vue'
export { default as MediaSplitBlock } from './blocks/MediaSplitBlock.vue'
export { default as SectionTitleBlock } from './blocks/SectionTitleBlock.vue'
export { default as PullQuoteBlock } from './blocks/PullQuoteBlock.vue'
export { default as FeatureGridBlock } from './blocks/FeatureGridBlock.vue'
export { default as FaqAccordionBlock } from './blocks/FaqAccordionBlock.vue'
export { default as FullBleedImageBlock } from './blocks/FullBleedImageBlock.vue'
export { default as FullBleedMediaBlock } from './blocks/FullBleedMediaBlock.vue'
export { default as TimelineBlock } from './blocks/TimelineBlock.vue'
export { default as TwoColumnBlock } from './blocks/TwoColumnBlock.vue'
export { default as DividerBlock } from './blocks/DividerBlock.vue'
export { default as CustomAiBlock } from './blocks/CustomAiBlock.vue'
export { default as ReviewsBlock } from './blocks/ReviewsBlock.vue'
export { default as ClubPillarsBlock } from './blocks/ClubPillarsBlock.vue'
export { default as OpeningHoursBlock } from './blocks/OpeningHoursBlock.vue'

// Site chrome — same shell on every club site, tenant data (name, logo,
// --color-accent) plumbed via props. Clubs vary content, not chrome.
export { default as SiteHeader } from './chrome/SiteHeader.vue'
export { default as SiteMobileDrawer } from './chrome/SiteMobileDrawer.vue'
export { default as SiteFooter } from './chrome/SiteFooter.vue'
// Brief 100 — GA4 + GTM loader + Consent Mode v2 defaults + minimal
// consent bar. Reads the `analytics` block from `/site`; renders nothing
// when no ids are configured.
export { default as AnalyticsHead } from './chrome/AnalyticsHead.vue'
export type { AnalyticsSettingsProp } from './chrome/AnalyticsHead.vue'

// Shared primitives.
export { default as Skeleton } from './components/Skeleton.vue'
export { default as TornyImage } from './components/TornyImage.vue'

export * from './types'

// Brief 139 — tournament entry-status helpers. Single source of truth for
// "can the user enter?" — every chip, CTA, and route guard reads from here.
export {
  entriesOpen,
  entryStatus,
  entryStatusCopy,
  ENTRY_STATUS_COPY,
} from './utils/tournamentStatus'
export type {
  TournamentStatusLike,
  TournamentLike,
  EntryStatus,
  EntryStatusTone,
  EntryStatusCopy,
} from './utils/tournamentStatus'

// Brief 141 — calendar overlap helpers. Used by the month grid to place
// multi-day + multi-month events correctly across every day they touch,
// not just their start date.
export {
  startOfDay,
  endOfDay,
  startOfMonth,
  endOfMonth,
  eventOverlapsDay,
  eventOverlapsMonth,
  eventIsOngoingFromPriorMonth,
  renderDayForMonth,
} from './utils/calendar'
export type { CalendarRange } from './utils/calendar'

// Catalog + entitlement helpers — brief 122 (paid add-on blocks). Today
// every block is `tier: 'core'`; the scaffolding is here so flipping
// one entry's tier is the whole FE change when a paid block ships.
export {
  BLOCK_CATALOG,
  isBlockEntitled,
  blocksByCategory,
  addonBlocks,
  type BlockCategory,
  type BlockTier,
  type BlockCatalogEntry,
} from './blockCatalog'
