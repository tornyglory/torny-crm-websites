<script setup lang="ts">
/**
 * Website page editor.
 *
 * Vertical-list block editor. Same shell for all 6 public pages (home,
 * about, membership, events, honour-board, contact) — the active page
 * comes from the route param `pageSlug`. Each page has its own curated
 * palette + seed layout, and its own row in the backend's
 * `public_site_pages` table.
 *
 * Persistence (brief 17):
 * - On mount / page-switch / club-switch → `GET /clubs/:id/pages/:slug`
 *   fills the state. Backend returns a seeded default layout if the
 *   owner has never touched the page, so nothing looks blank.
 * - Every edit debounces 500ms → `PATCH .../pages/:slug` with
 *   `{ layout_draft: { blocks } }`. Full replacement.
 * - Publish → `POST .../pages/:slug/publish`. Returns `public_url` for
 *   the "View live" link.
 * - LocalStorage still writes on every autosave as an offline fallback
 *   in case the network drops mid-session.
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useToast } from '@/composables/useToast'
import { sitePreviewUrl } from '@/composables/sitePreviewUrl'
import { useClubStore } from '@/stores/club'
import { useClubPlan } from '@/composables/useClubPlan'
import { useOnboardingStore } from '@/stores/onboarding'
import ImagePicker from '@/components/ImagePicker.vue'
import PdfPicker from '@/components/PdfPicker.vue'
import VideoPicker from '@/components/VideoPicker.vue'
import CrmSpinner from '@/components/CrmSpinner.vue'
import Skeleton from '@/components/Skeleton.vue'
import BlockPaletteDialog from '@/components/BlockPaletteDialog.vue'
import PreviewPane from '@/components/website/PreviewPane.vue'
import { useCompactShellWhile } from '@/composables/useCrmShellCompact'
import WebsiteSettingsPanel, { type WebsiteSettingsSection } from '@/components/WebsiteSettingsPanel.vue'
import JoinFormEditorModal from '@/components/modals/JoinFormEditorModal.vue'
import CustomAiBlockModal from '@/components/modals/CustomAiBlockModal.vue'
import CrmModal from '@/components/modals/CrmModal.vue'
import type { AiNearbyBlock } from '@torny/api-client'
import { ApiError, pages, blockImages, venuePackages as venuePackagesApi, clubHoursProfiles, isValidPageSlug, RESERVED_PAGE_SLUGS, slugifyTitle, type PageBlock, type HoursProfile } from '@torny/api-client'
import { usePagesStore } from '@/stores/pages'
import type {
  Block,
  BlockType,
  HeroProps,
  RichTextProps,
  EventListProps,
  EventsCalendarProps,
  HonourBoardProps,
  HonourBoardSearchProps,
  TournamentSearchProps,
  UpcomingTournamentsListProps,
  UpcomingTournamentHeroProps,
  MembersSearchProps,
  MembershipJoinFormProps,
  GalleryProps,
  BistroMenuProps,
  BistroMenuItem,
  SponsorsProps,
  SponsorItem,
  ReviewsProps,
  ReviewItem,
  PeopleGridProps,
  PeopleGridPerson,
  VenueHireHeroProps,
  VenueSpacesProps,
  VenueSpaceItem,
  VenuePackagesProps,
  VenuePackageItem,
  VenueBookingProps,
  VenueBookingPackage,
  VenueBookingSlot,
  VenueBookingAddon,
  VenueStat,
  ContactFormProps,
  MembershipCtaProps,
  CtaBannerProps,
  MediaSplitProps,
  SectionTitleProps,
  PullQuoteProps,
  FeatureGridProps,
  FeatureGridItem,
  FaqAccordionProps,
  FaqItem,
  FullBleedImageProps,
  FullBleedMediaProps,
  TimelineProps,
  TimelineEntry,
  TwoColumnProps,
  DividerProps,
  CustomAiProps,
  ClubPillarsProps,
  OpeningHoursProps,
} from '@torny/content-blocks'

const route = useRoute()
const router = useRouter()
const toast = useToast()
const clubStore = useClubStore()
const onboarding = useOnboardingStore()

// ── Global venue-bookings toggle ──────────────────────────────
/** Mirrors `venue_packages_settings.is_active` so the inspector toggle on
 *  the VenueBookingBlock can pause bookings site-wide (every booking
 *  surface reads this flag — the dedicated /venue-hire/book page and
 *  any embedded wizard block). Separate from the per-block
 *  `props.bookingsPaused` which only mutes that one block. Lazy-loads
 *  when the first venueBooking block is selected (not on mount) because
 *  the vast majority of edit sessions never touch booking blocks. */
const venueBookingsOpen = ref<boolean | null>(null)
const venueBookingsSaving = ref(false)
async function loadVenueBookingsFlag(): Promise<void> {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number' || venueBookingsOpen.value !== null) return
  try {
    const res = await venuePackagesApi.getSettings(cid)
    venueBookingsOpen.value = res.is_active
  } catch {
    venueBookingsOpen.value = true // Safe default — don't flip the chip to OFF on a hiccup.
  }
}
async function toggleVenueBookingsOpen(): Promise<void> {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number' || venueBookingsOpen.value === null || venueBookingsSaving.value) return
  const next = !venueBookingsOpen.value
  venueBookingsSaving.value = true
  venueBookingsOpen.value = next // Optimistic.
  try {
    await venuePackagesApi.updateSettings(cid, { is_active: next })
    toast.success(next ? 'Accepting new venue bookings.' : 'Venue bookings paused.')
  } catch (err) {
    venueBookingsOpen.value = !next // Rollback.
    toast.error(err instanceof ApiError ? err.message : 'Could not update venue bookings.')
  } finally {
    venueBookingsSaving.value = false
  }
}

// ── Sections (pages + settings) ──────────────────────────────
/** Now widened to any kebab-case slug — clubs mint custom pages via the
 *  sidebar. The six seed slugs still have their own curated palettes /
 *  seed blocks / labels; custom pages use the generic fallbacks. */
type PageSlug = string
type SystemPageSlug = 'home' | 'about' | 'membership' | 'events' | 'honour-board' | 'contact'
const SYSTEM_PAGE_SLUGS: SystemPageSlug[] = ['home', 'about', 'membership', 'events', 'honour-board', 'contact']
// Brief 166 — `forms` removed. The /crm/website/forms route now
// redirects to Settings → Enquiries, which is where per-form recipient
// overrides actually live.
const SETTINGS_SLUGS: WebsiteSettingsSection[] = ['navigation', 'brand', 'themes', 'domain', 'analytics']
type Section = PageSlug | WebsiteSettingsSection

const pagesStore = usePagesStore()

const SYSTEM_PAGE_LABELS: Record<SystemPageSlug, string> = {
  home: 'Home',
  about: 'About',
  membership: 'Membership',
  events: 'Events',
  'honour-board': 'Honour board',
  contact: 'Contact',
}
const SYSTEM_PAGE_SUBTITLES: Record<SystemPageSlug, string> = {
  home: 'The front door — hero, upcoming events, a nudge to join.',
  about: 'Who you are and what makes the club feel like home.',
  membership: 'Show your tiers and why someone would join.',
  events: 'What\'s coming up. Auto-pulled from the events calendar.',
  'honour-board': 'A century of results, category by category.',
  contact: 'How people reach the club — address, hours, contact form.',
}
/** Human title for any slug. System pages use their curated label; custom
 *  pages look up their `title` on the store row (falls back to slug). */
function pageLabel(slug: PageSlug): string {
  if ((SYSTEM_PAGE_SLUGS as readonly string[]).includes(slug)) {
    return SYSTEM_PAGE_LABELS[slug as SystemPageSlug]
  }
  return pagesStore.findBySlug(slug)?.title ?? slug
}
function pageSubtitle(slug: PageSlug): string {
  if ((SYSTEM_PAGE_SLUGS as readonly string[]).includes(slug)) {
    return SYSTEM_PAGE_SUBTITLES[slug as SystemPageSlug]
  }
  return 'Custom page — drop in blocks to tell its story.'
}
const SETTINGS_LABELS: Record<WebsiteSettingsSection, string> = {
  navigation: 'Navigation',
  brand: 'Brand',
  themes: 'Themes',
  domain: 'Domain',
  analytics: 'Analytics',
}
const SETTINGS_SUBTITLES: Record<WebsiteSettingsSection, string> = {
  navigation: 'Header + footer layout and links. Same on every page.',
  brand: 'Logo, favicon, and header display — your club identity.',
  themes: 'Colours, typography, layout personality — the look of your site.',
  domain: 'Custom domain, DNS records, fallback subdomain.',
  analytics: 'Google Analytics, Plausible, cookie banner.',
}

function isSettingsSlug(s: string): s is WebsiteSettingsSection {
  return (SETTINGS_SLUGS as readonly string[]).includes(s)
}
/** Anything not a settings section (and slug-shaped) counts as a page. */
function isPageSlug(s: string): s is PageSlug {
  return !isSettingsSlug(s) && isValidPageSlug(s)
}

const currentSection = computed<Section>(() => {
  const s = (route.params.pageSlug ?? route.params.section) as string | undefined
  if (s && (isPageSlug(s) || isSettingsSlug(s))) return s
  return 'home'
})
const currentPage = computed<PageSlug>(() => {
  const s = currentSection.value
  return isPageSlug(s) ? s : 'home'
})
const isSettingsView = computed(() => isSettingsSlug(currentSection.value))
const currentSettings = computed<WebsiteSettingsSection | null>(() => {
  const s = currentSection.value
  return isSettingsSlug(s) ? s : null
})

function switchSection(slug: Section): void {
  if (slug === currentSection.value) return
  router.push({ name: 'website', params: { pageSlug: slug } })
}

// ── Types + block palettes ────────────────────────────────
interface PaletteItem {
  type: BlockType
  label: string
  hint: string
  icon: string  // simple text icon for MVP
  defaults: () => Block['props']
}

const clubName = (): string => clubStore.current?.name ?? 'Your club'

interface HeroDefaultExtras {
  eyebrow?: string
  description?: string
  mediaCaption?: string
  stats?: Array<{ value: string; label: string }>
  cardBadge?: string
  cardTone?: HeroProps['cardTone']
  testimonial?: HeroProps['testimonial']
}
const heroDefault = (
  heading: string,
  sub: string,
  cta1: [string, string],
  cta2?: [string, string],
  extras: HeroDefaultExtras = {},
): HeroProps => ({
  heading,
  subheading: sub,
  eyebrow: extras.eyebrow,
  description: extras.description,
  mediaCaption: extras.mediaCaption,
  stats: extras.stats,
  primaryCta: { label: cta1[0], href: cta1[1] },
  ...(cta2 ? { secondaryCta: { label: cta2[0], href: cta2[1] } } : {}),
  cardBadge: extras.cardBadge,
  cardTone: extras.cardTone,
  testimonial: extras.testimonial,
})

const homeHeroExtras: HeroDefaultExtras = {
  eyebrow: 'Est. 1953 · Hutt Valley',
  description: 'Naenae Bowling Club has been playing on the same green in the Hutt Valley since 1953. Mixed-membership, open twilights every Friday from October to March, and bowls until you find a set you like.',
  mediaCaption: 'GREEN A · FRIDAY TWILIGHT',
  stats: [
    { value: '142', label: 'Members' },
    { value: '4', label: 'Events this week' },
    { value: '3', label: 'Greens on site' },
  ],
  cardBadge: 'NEW · SPRING SEASON',
  cardTone: 'sky',
  testimonial: {
    quote: 'First roll-up in ten years. Waved through the front door, sets in my hand within five minutes. Fantastic.',
    authorName: 'Marcus T.',
    authorRole: 'MEMBER · JOINED MAY 2026',
  },
}

// ── Editorial-block default builders ─────────────────────────
const mediaSplitDefault = (mediaSide: 'left' | 'right' = 'left'): MediaSplitProps => ({
  mediaSide,
  background: mediaSide === 'right' ? 'surface' : 'ground',
  eyebrow: 'Our story · Chapter one',
  heading: 'Three greens, seventy-three summers, one very stubborn hedge.',
  bodyParagraphs: [
    'We opened on land the council forgot about. A few returned servicemen laid the first green by hand — twelve months of level checks, borrowed rollers, and one memorable delivery of the wrong topsoil.',
    'Seventy-three years later, we\'re still here. Still on the same block. Still watching the same weathervane spin.',
  ],
  primaryCta: { label: 'Read the full history', href: '/about' },
  secondaryCta: { label: 'See the timeline', href: '/about#timeline' },
  mediaCaption: 'Green A · 1972',
})

const sectionTitleDefault = (): SectionTitleProps => ({
  eyebrow: 'About the club',
  heading: 'A community of people who like each other and love the game.',
  body: 'One hundred and forty-two members, from beginners on their first lesson to skips who\'ve played every Saturday for thirty years. Everyone gets the same welcome.',
})

const pullQuoteDefault = (): PullQuoteProps => ({
  quote: 'Rangi taught me the weight of a wounded jack in one Thursday morning. Thirty years later I\'m still working on the line.',
  authorName: 'Grace Whittaker',
  authorRole: 'Club President · Member since 1996',
  authorInitials: 'GW',
})

const featureGridDefault = (): FeatureGridProps => ({
  eyebrow: 'What you get',
  heading: 'More than a bowling club.',
  columns: 4,
  items: [
    { icon: 'target', iconTone: 'accent', title: 'Three greens, one keeper', body: 'Our greenkeeper has looked after our surfaces for years. They roll consistent, they run true.', linkLabel: 'Meet the greenkeeper', linkHref: '/about' } satisfies FeatureGridItem,
    { icon: 'people', iconTone: 'mint', title: '142 members, all sorts', body: 'Retired teachers, tradies, students. Bring who you are.', linkLabel: 'Meet the club', linkHref: '/about' } satisfies FeatureGridItem,
    { icon: 'star', iconTone: 'amber', title: 'A wall full of names', body: '73 seasons of Champion of Champions, 41 unique winners on the honour board.', linkLabel: 'Honour board', linkHref: '/honour-board' } satisfies FeatureGridItem,
    { icon: 'calendar', iconTone: 'violet', title: 'Something on every week', body: 'Twilights, pennant, coaching, function nights. Even the quiet weeks have coffee at 10.', linkLabel: 'See calendar', linkHref: '/events' } satisfies FeatureGridItem,
  ],
})

const faqAccordionDefault = (): FaqAccordionProps => ({
  eyebrow: 'First-timer questions',
  heading: 'Whatever you\'re wondering, someone else asked first.',
  supportText: 'Still stuck? Drop us a note — we usually reply within a day.',
  cta: { label: 'Ask us anything', href: '/contact' },
  items: [
    { question: 'Do I need any gear to come along?', answer: 'Not a thing. We\'ve got bowls in every weight and enough flat-soled shoes to fit most feet. Wear something comfortable — long trousers and a collared top are fine for socials.' } satisfies FaqItem,
    { question: 'What\'s the age range at the club?', answer: 'Our youngest member is 14 and our oldest is 89. Most of the club sits between 40 and 70, but everyone plays together — no separate groups.' } satisfies FaqItem,
    { question: 'Is there parking on-site?', answer: 'Yes, free parking behind the clubhouse. Overflow street parking on match days.' } satisfies FaqItem,
    { question: 'Can I hire the clubhouse for a private event?', answer: 'Absolutely. The clubhouse holds up to 80 seated or 120 standing. Contact us for pricing and dates.' } satisfies FaqItem,
    { question: 'How do I join a pennant team?', answer: 'Speak to Sarah — our selectors watch every Friday twilight to see how the summer bowls are running. Teams are picked in September.' } satisfies FaqItem,
  ],
})

const fullBleedImageDefault = (): FullBleedImageProps => ({
  eyebrow: 'One night a year',
  heading: 'The whole club under one roof.',
  cta: { label: 'Book Champions night', href: '/events' },
  topBadge: { label: 'Champions night · Mar 2026', tone: 'amber' },
  bottomCaption: '142 members going',
  overlayOpacity: 0.35,
})

const fullBleedMediaDefault = (): FullBleedMediaProps => ({
  mediaType: 'video',
  videoUrl: '',
  imageUrl: '',
  contentPosition: 'centre',
  overlayOpacity: 0.55,
  eyebrow: 'Est. 1953 · Hutt Valley',
  heading: 'Where the green meets the evening.',
  body: 'Mixed-membership twilights every Friday from October to March. Grab a mat, meet the neighbours, bowls until the lights go out.',
  primaryCta: { label: 'Join the club', href: '/membership' },
  secondaryCta: { label: 'Watch the roll-up', href: '#video' },
  bottomCaption: 'Film · Opening night 2026',
})

const timelineDefault = (): TimelineProps => ({
  eyebrow: 'Milestones · 1953 – 2026',
  heading: 'Seventy-three years, in short.',
  entries: [
    { year: '1953', yearLabel: 'Year one', title: 'Green A opened by hand', body: 'A dozen returned servicemen level the first surface over twelve months. First game played on Boxing Day.', tag: 'Founding' } satisfies TimelineEntry,
    { year: '1968', title: 'Green B and the clubhouse extension', body: 'Membership passes 60. Second green laid on the neighbouring section, clubhouse doubled in size.' } satisfies TimelineEntry,
    { year: '1984', yearLabel: 'First title', title: 'First Champion of Champions', body: 'Alfie Whakatane wins the inaugural club singles championship, 21–19. The honour board starts, and it hasn\'t stopped.', highlighted: true, avatarInitials: 'AW' } satisfies TimelineEntry,
    { year: '2004', title: 'Tāne takes over the greens', body: 'Head greenkeeper Tāne Rahupene joins. Consistent surfaces for twenty-two seasons and counting.' } satisfies TimelineEntry,
    { year: '2020', yearLabel: 'Interrupted', yearTone: 'danger', title: 'No Champion of Champions', body: 'The first year the championship wasn\'t held. Members still turned up on Fridays anyway.' } satisfies TimelineEntry,
    { year: '2026', yearLabel: 'This year', yearTone: 'accent', title: '142 members, three greens, new website', body: 'You\'re looking at the result.' } satisfies TimelineEntry,
  ],
})

const twoColumnDefault = (): TwoColumnProps => ({
  eyebrow: 'The way we play',
  heading: 'Two houses, one game.',
  background: 'surface',
  columns: [
    { eyebrow: 'Friday twilight', eyebrowTone: 'accent', heading: 'Social, whites optional', bodyParagraphs: [
      'Named after the sun on the greens at 6pm. This is where most of our members started — no team required, no ranking, no expectations. Bring a plate for the shared table, bring a friend if you\'ve got one.',
      'Coaching help is on the sidelines every Friday. Ask for a walk-through of stance and delivery.',
    ] },
    { eyebrow: 'Saturday pennant', eyebrowTone: 'amber', heading: 'Whites, teams, results', bodyParagraphs: [
      'Saturday pennant runs October to March. We enter three teams across two grades.',
      'Whites are required. Ties optional. Selectors watch every Friday twilight to see how the summer bowls are running.',
    ] },
  ],
})

const dividerDefault = (variant: DividerProps['variant'] = 'hairline'): DividerProps => ({
  variant,
  label: variant === 'label' ? 'Section break' : undefined,
  height: variant === 'spacer' ? 64 : undefined,
})

/** Default props for a freshly-added Custom AI block — blank by design so
 *  the admin lands on the Prompt tab and generates something immediately. */
const customAiDefault = (): CustomAiProps => ({
  html: '',
  css: '',
  js: null,
  allowJs: false,
  aiNotes: null,
  promptHistory: [],
})

// Palette entries reused across multiple pages.
const EDITORIAL_PALETTE = [
  { type: 'customAi' as const, label: 'Custom · AI', hint: 'Generate a custom block with AI — HTML / CSS / optional JS', icon: '✦',
    defaults: () => customAiDefault() },
  { type: 'mediaSplit' as const, label: 'Media + text', hint: 'Image on one side, story on the other', icon: '◨',
    defaults: () => mediaSplitDefault('left') },
  { type: 'sectionTitle' as const, label: 'Section title', hint: 'A centered display heading', icon: '¶',
    defaults: () => sectionTitleDefault() },
  { type: 'pullQuote' as const, label: 'Pull quote', hint: 'A big centered testimonial', icon: '"',
    defaults: () => pullQuoteDefault() },
  { type: 'featureGrid' as const, label: 'Feature grid', hint: '4 columns of icon + copy', icon: '▤',
    defaults: () => featureGridDefault() },
  { type: 'faqAccordion' as const, label: 'FAQ', hint: 'Expandable question rows', icon: '?',
    defaults: () => faqAccordionDefault() },
  { type: 'openingHours' as const, label: 'Opening hours + contact', hint: 'Trading hours table, address, email, phone CTA — reads live hours + contact', icon: '◷',
    defaults: (): OpeningHoursProps => ({
      eyebrow: 'VISIT THE CLUB',
      heading: "We're open — come on down.",
      description:
        "Trading hours below, address next door, and a phone that a human actually answers. Whatever you need — a visit, a booking, a question — this is where to start.",
      hourFormat: '12h',
      hideStatus: false,
      hideEmail: false,
      hideAddress: false,
      emailFootnote: 'Replies within one business day.',
    }) },
  { type: 'bistroMenu' as const, label: 'Bistro menu', hint: 'Downloadable PDFs with booking CTA', icon: '◫',
    defaults: (): BistroMenuProps => ({
      eyebrow: 'BISTRO · OPEN WED–SUN',
      heading: 'From the kitchen.',
      description: "Share platters, pub classics, and a rotating chef's board. Menus are updated weekly — grab the PDF for the latest.",
      bookingLabel: 'Book a table',
      bookingHref: '/contact',
      menus: [],
    }) },
  { type: 'sponsors' as const, label: 'Sponsors', hint: 'Logo wall of local businesses supporting the club', icon: '▣',
    defaults: (): SponsorsProps => ({
      eyebrow: 'SUPPORTERS · 2026',
      heading: 'Thanks to our sponsors.',
      description: 'Local businesses who keep the greens open, the lights on, and the bistro running. Please support them in return.',
      ctaLabel: 'Become a sponsor',
      ctaHref: '/contact',
      sponsors: [],
    }) },
  { type: 'reviews' as const, label: 'Reviews', hint: 'Member & visitor testimonials with a star rating summary', icon: '★',
    defaults: (): ReviewsProps => ({
      variant: 'full',
      eyebrow: 'MEMBER REVIEWS · 2026',
      heading: 'A warm welcome. A good game. A club you want to come back to.',
      description: "Hundreds of members, visitors and tournament players have shared what makes the club worth the drive. Here's what they've said this season.",
      averageRating: 4.8,
      reviewCount: 127,
      sources: 'Google · Facebook · Torny',
      seeAllLabel: 'See all 127 reviews',
      seeAllHref: '/reviews',
      leaveReviewLabel: 'Leave a review',
      leaveReviewHref: '/reviews/new',
      ctaCopy: 'Played here? Share a few words. Takes under a minute.',
      reviews: [
        {
          author: 'Elena M.',
          authorRole: 'New member',
          dateLabel: '3 weeks ago',
          rating: 5,
          pullQuote: 'The best introduction to bowls I could have asked for.',
          body: "Rocked up to the open day not knowing a soul. By the end of the morning I'd been coached by three different members and signed up for the summer competition. Honestly, the warmest sports club I've joined.",
          source: 'Google',
        },
        {
          author: 'Terry R.',
          authorRole: 'Member since 2008',
          dateLabel: 'last month',
          rating: 5,
          pullQuote: 'Thursday pennants have been the highlight of my week for 18 years.',
          body: "I joined after a stint in the local footy club and never looked back. The greenkeepers are world-class, the clubrooms are kept beautifully, and the committee actually listens when members speak up. Can't fault it.",
          source: 'Facebook',
          authorAvatarColor: 'var(--color-graphite)',
        },
        {
          author: 'Priya S.',
          authorRole: 'Visiting club',
          dateLabel: '2 weeks ago',
          rating: 5,
          pullQuote: "We'll be back for the championship next year — count on it.",
          body: 'Travelled four hours with the rink team for the regional championships. The hospitality was next level — tea on arrival, sandwiches at lunch, and a tidy little trophy presentation to finish. Felt looked after, not just processed.',
          source: 'Torny',
          authorAvatarColor: 'var(--color-feature-tangerine)',
        },
      ],
    }) },
  { type: 'fullBleedImage' as const, label: 'Full-bleed image', hint: 'A big picture with a CTA', icon: '◪',
    defaults: () => fullBleedImageDefault() },
  { type: 'fullBleedMedia' as const, label: 'Full-bleed video / image', hint: 'Cinematic hero — video or still, headline on top', icon: '▶',
    defaults: () => fullBleedMediaDefault() },
  { type: 'timeline' as const, label: 'Timeline', hint: 'Milestones by year', icon: '⌘',
    defaults: () => timelineDefault() },
  { type: 'twoColumn' as const, label: 'Two-column text', hint: 'Side-by-side text columns', icon: '║',
    defaults: () => twoColumnDefault() },
  { type: 'divider' as const, label: 'Divider', hint: 'Section break line, label, or spacer', icon: '—',
    defaults: () => dividerDefault('hairline') },
  { type: 'membersSearch' as const, label: 'Members', hint: 'Grid of members — filter to Board, Staff, Committee, or all', icon: '☺',
    defaults: (): MembersSearchProps => ({
      heading: 'Meet the club',
      description: '',
      positions: [],
      defaultPosition: 'all',
      showFilterChips: true,
      showSearch: true,
      pageSize: 24,
    }) },
  { type: 'membershipJoinForm' as const, label: 'Join form', hint: 'Full-page membership application form with tier picker', icon: '✎',
    defaults: (): MembershipJoinFormProps => ({
      heading: 'Join the club.',
      description: "Fill in a few details and we'll be in touch within a week. Membership runs March to March. All new members get free coaching for their first season.",
      eyebrow: 'MEMBERSHIP · 2026 SEASON',
      successHref: '',
      successHeadline: 'Application received.',
      termsHref: '',
      privacyHref: '',
    }) },
  { type: 'clubPillars' as const, label: 'Club pillars', hint: 'One featured item from each of Events, Tournaments, and Honour Board', icon: '▥',
    defaults: (): ClubPillarsProps => ({
      eyebrow: "WHAT'S HAPPENING",
      heading: 'One thing from each corner of the club.',
      description: 'Next event, open tournament, newest name on the honour board. Three doors — pick one.',
      variant: 'default',
    }) },
]

const PALETTES: Record<SystemPageSlug, PaletteItem[]> = {
  home: [
    { type: 'hero', label: 'Hero', hint: 'Big heading, tagline, two CTAs', icon: '☰',
      defaults: (): HeroProps => heroDefault("Roll up whenever the sun's out.", 'A friendly bowls club. New members always welcome.', ['Join the club', '/membership'], ['See what\'s on this month', '/events'], homeHeroExtras) },
    { type: 'richText', label: 'Rich text', hint: 'A block of writing', icon: '¶',
      defaults: (): RichTextProps => ({ html: '<p>Tell your visitors about the club — history, atmosphere, what makes you different.</p>' }) },
    { type: 'eventList', label: "What's on", hint: 'Compact card strip of upcoming events with filter chips', icon: '◧',
      defaults: (): EventListProps => ({
        heading: "What's on the greens.",
        description: '',
        limit: 4,
        upcomingOnly: true,
        showTypeChips: true,
        ctaLabel: 'See the full calendar',
        ctaHref: '/events',
      }) },
    { type: 'upcomingTournamentHero', label: 'Tournament · Hero', hint: 'Full-bleed feature of your next comp — cover, countdown, entry CTA', icon: '★',
      defaults: (): UpcomingTournamentHeroProps => ({
        primaryLabel: 'Enter a team',
        secondaryLabel: 'Full details',
      }) },
    { type: 'upcomingTournamentsList', label: 'Upcoming tournaments', hint: 'Three-row strip of next comps with progress bars + Enter CTAs', icon: '☰',
      defaults: (): UpcomingTournamentsListProps => ({
        heading: 'Grab your spot.',
        description: 'Open comps taking entries this season.',
        limit: 3,
        ctaLabel: 'View all tournaments',
        ctaHref: '/tournaments',
        scope: 'club',
      }) },
    { type: 'tournamentSearch', label: 'Tournaments · Search', hint: 'Full searchable finder — filter rail, featured card, list rows', icon: '⌕',
      defaults: (): TournamentSearchProps => ({
        heading: 'Find your next comp.',
        description: 'Every open tournament we\'re running — filter, search, enter in a click.',
        scope: 'club',
        showFilterChips: true,
        showSearch: true,
        openOnly: false,
      }) },
    { type: 'gallery', label: 'Gallery', hint: 'Editorial photo grid with mono caption pills', icon: '▨',
      defaults: (): GalleryProps => ({
        eyebrow: 'AROUND THE GREENS · THIS SEASON',
        heading: 'Some Fridays we photograph.',
        ctaLabel: 'Open full gallery',
        ctaHref: '',
        images: [],
      }) },
    { type: 'peopleGrid', label: 'People grid', hint: 'Committee / staff cards with initials + role + email', icon: '☺',
      defaults: (): PeopleGridProps => ({
        eyebrow: 'THE COMMITTEE · 2026',
        heading: 'The people to know.',
        subheading: "Volunteers, all of them. Pull one aside next time you're at the club.",
        people: [],
        columns: 4,
      }) },
    { type: 'venueHireHero', label: 'Venue-hire hero', hint: 'Split hero with stats + testimonial card', icon: '◨',
      defaults: (): VenueHireHeroProps => ({
        eyebrow: 'VENUE HIRE · 2026',
        heading: 'Have your next thing at our place.',
        description: 'A clubhouse for eighty, three greens for the game, and a licensed bar that has poured Speight\'s since 1874. Birthdays, wakes, work days, wedding warm-ups.',
        stats: [
          { value: '80',  label: 'Seated capacity' },
          { value: '140', label: 'Standing' },
          { value: '$40', label: 'Per hour' },
        ] satisfies VenueStat[],
        primaryCta: { label: 'Check availability', href: '/venue-hire/book' },
        secondaryCta: { label: 'Talk to Grace', href: '/contact' },
        cardEyebrow: 'THE CLUBHOUSE · OCEAN LIGHT',
        cardBadge: '3 FRIDAYS FREE IN OCT',
        cardTone: 'tangerine',
        cardImageUrl: '',
        testimonial: {
          quote: "Best 60th we've thrown. The green at dusk, the fire in the clubhouse, the bar going late.",
          authorName: 'Ruth W.',
          authorRole: 'HIRE · JUNE 2026',
        },
      }) },
    { type: 'venueSpaces', label: 'Venue spaces', hint: 'Grid of hire-able spaces with capacity + price', icon: '▦',
      defaults: (): VenueSpacesProps => ({
        eyebrow: 'THREE SPACES · HIRE ONE OR ALL',
        heading: 'Pick your patch.',
        ctaLabel: 'All spaces are OK',
        ctaHref: '/venue-hire',
        spaces: [
          {
            name: 'The clubhouse',
            badge: 'MOST BOOKED',
            tone: 'tangerine',
            description: 'Timber-lined main room, licensed bar, kitchen, and a fireplace that pulls its weight.',
            capacity: 'Seated 80 · Standing 140',
            availability: 'Any evening, plus weekends',
            included: 'Bar staff · sound · cleanup',
            price: '$180',
            priceUnit: '/ half day',
            ctaLabel: 'Book now',
            ctaHref: '/venue-hire/book?space=clubhouse',
          },
          {
            name: 'Green + BBQ',
            badge: 'AVAILABLE',
            tone: 'mint',
            description: 'Green A plus the covered BBQ area. Perfect for a corporate day or a team-building afternoon.',
            capacity: '40 · outdoors',
            availability: 'Weekend mornings',
            included: 'Bowls · coach · gear',
            price: '$220',
            priceUnit: '/ half day',
            ctaLabel: 'Book now',
            ctaHref: '/venue-hire/book?space=green-bbq',
          },
          {
            name: 'Whole shebang',
            badge: 'UP TO 150',
            tone: 'ink',
            description: 'Exclusive-use all-day: three greens, clubhouse, catering, and Grace on hand to run the game.',
            capacity: 'Up to 150',
            availability: 'One Saturday a month',
            included: 'Full team, all in',
            price: '$1,600',
            priceUnit: '/ full day',
            ctaLabel: 'Request a quote',
            ctaHref: '/venue-hire/book?space=whole',
          },
        ] satisfies VenueSpaceItem[],
      }) },
    { type: 'venuePackages', label: 'Venue packages', hint: 'Corporate hire tiers — three pricing cards', icon: '☰',
      defaults: (): VenuePackagesProps => ({
        eyebrow: 'CORPORATE HIRE · 2026',
        heading: 'Bowls for your team, delivered.',
        description: 'Three packages tuned for corporate days, team building, and full-facility takeover. All catered, all coached, all sorted.',
        packages: [
          {
            name: 'Team afternoon',
            eyebrow: 'HALF DAY',
            price: '$680',
            priceSuffix: 'up to 20 people',
            includes: [
              '4 hours on the green with coaching',
              'Refreshments, and a handshake at the end',
              'Tea, coffee, and afternoon snacks',
              'Weather backup — inside if wet',
            ],
            smallPrint: 'Mon–Thu after 4pm',
            ctaLabel: 'Book afternoon',
            ctaHref: '/venue-hire/book?package=team-afternoon',
          },
          {
            name: 'Corporate day',
            eyebrow: 'FULL DAY',
            badge: 'MOST POPULAR',
            featured: true,
            price: '$1,850',
            priceSuffix: 'up to 40 people',
            includes: [
              '10 hours · Green A + Clubhouse',
              'Full lunch spread from Naenae Cafe',
              'Bar open · staff + register included',
              'Bowls kit for the whole team',
              'Champion trophy for the winning team',
            ],
            smallPrint: '',
            ctaLabel: 'Book a full day',
            ctaHref: '/venue-hire/book?package=corporate-day',
          },
          {
            name: 'Full takeover',
            eyebrow: 'EXCLUSIVE',
            price: '$3,400',
            priceSuffix: 'up to 150 people',
            includes: [
              'Everything in Corporate day',
              'Exclusive-use · 8am – 11pm',
              'Full bar packages incl. keg reserve',
              'Photographer for the day, all in',
              'Named in the sponsors\' wall for a year',
            ],
            smallPrint: '',
            ctaLabel: 'Request a quote',
            ctaHref: '/venue-hire/book?package=full-takeover',
          },
        ] satisfies VenuePackageItem[],
        footer: {
          eyebrow: 'SOMETHING ELSE IN MIND?',
          text: 'We can be bespoke. Get in touch with Grace.',
          ctaLabel: 'Start a conversation',
          ctaHref: '/contact',
          contactName: 'Grace',
          contactRole: 'EXT 143',
        },
      }) },
    { type: 'venueBooking', label: 'Venue booking wizard', hint: '3-step: pick date → details → confirm. Drop on /venue-hire/book', icon: '📅',
      defaults: (): VenueBookingProps => ({
        eyebrow: 'VENUE HIRE',
        heading: 'Book the venue',
        description: '',
        depositPercent: 25,
        leadTimeDays: 14,
        hostName: 'Grace Whittaker',
        hostRole: 'YOUR HOST · CLUB PRESIDENT',
        hostInitials: 'GW',
        hostPhone: '027 341 2020',
        submitLabel: 'Confirm booking',
        confirmationSubtitle:
          "Deposit charged. We've emailed confirmation and a calendar invite. {host} will call to confirm the finer details.",
        packages: [
          {
            slug: 'the-clubhouse',
            name: 'The clubhouse',
            sub: 'Timber-lined main room · seated 80 · standing 140',
            slots: [
              { label: 'Morning · 9am – 1pm', sub: '4 hours · $720', price: 720 },
              { label: 'Afternoon · 2pm – 6pm', sub: '4 hours · $720 · Most booked', price: 720, defaultSelected: true },
              { label: 'Evening · 6pm – 11pm', sub: '5 hours · $900 · Bar staff incl.', price: 900 },
              { label: 'Full day · 9am – 11pm', sub: '14 hours · $2,340 · Save 15%', price: 2340 },
            ],
            addons: [
              { name: 'Grazing platters', description: 'Locally sourced, catered by Naenae Cafe · Serves 8 per platter', price: 85, priceSuffix: '/ platter', countable: true, defaultQuantity: 6, defaultSelected: true },
              { name: 'Bowls on the green', description: 'Coach + all equipment · 90 min session · Ideal for corporate', price: 180, priceSuffix: '/ session' },
              { name: 'Bar tab · Prepaid', description: 'Set an amount for the bar. Anything unused refunded.', price: 400, defaultSelected: true },
            ],
            bondAmount: 300,
            bondLabel: 'Refundable bond',
          },
          {
            slug: 'green-bbq',
            name: 'Green + BBQ',
            sub: 'Green A plus the covered BBQ area',
            slots: [
              { label: 'Weekend morning · 9am – 1pm', sub: '4 hours · $220', price: 220, defaultSelected: true },
              { label: 'Weekend afternoon · 2pm – 6pm', sub: '4 hours · $220', price: 220 },
              { label: 'Full day · 9am – 6pm', sub: '9 hours · $400', price: 400 },
            ],
            addons: [
              { name: 'BBQ pack', description: 'Fire-up kit + gas + utensils', price: 60, defaultSelected: true },
              { name: 'Coach for the hour', description: 'A friendly intro to lawn bowls for your group', price: 90, priceSuffix: '/ hour' },
            ],
            bondAmount: 150,
            bondLabel: 'Refundable bond',
          },
          {
            slug: 'whole-shebang',
            name: 'Whole shebang',
            sub: 'Exclusive-use all day · three greens, clubhouse, catering, host',
            slots: [
              { label: 'One Saturday a month', sub: 'Full day · $1,600 · Host included', price: 1600, defaultSelected: true },
            ],
            addons: [
              { name: 'Full catering', description: 'Lunch + dinner + bar for up to 150', price: 2800 },
              { name: 'Photographer for the day', description: '8 hours, final edit within 10 days', price: 950 },
            ],
            bondAmount: 500,
            bondLabel: 'Refundable bond',
          },
        ] satisfies VenueBookingPackage[],
      }) },
    { type: 'membershipCta', label: 'Membership CTA', hint: 'Push people to /membership', icon: '★',
      defaults: (): MembershipCtaProps => ({ heading: 'Play with us this season', body: 'Whether you\'re a first-time bowler or a seasoned skip, there\'s a spot for you.', ctaLabel: 'See tiers', ctaHref: '/membership' }) },
    { type: 'ctaBanner', label: 'CTA banner', hint: 'A slim strip with one link', icon: '▬',
      defaults: (): CtaBannerProps => ({ heading: 'Have questions? Get in touch.', ctaLabel: 'Contact us', ctaHref: '/contact', background: 'accent' }) },
    ...EDITORIAL_PALETTE,
  ],
  about: [
    { type: 'hero', label: 'Hero', hint: 'Page opener', icon: '☰',
      defaults: (): HeroProps => heroDefault('About the club', 'Our story, in short.', ['See membership', '/membership']) },
    { type: 'richText', label: 'Rich text', hint: 'History, atmosphere, values', icon: '¶',
      defaults: (): RichTextProps => ({ html: '<p>Founded in <strong>[year]</strong>, we\'re a community club welcoming all levels of bowler…</p>' }) },
    { type: 'gallery', label: 'Gallery', hint: 'Photos of the greens, the pavilion, the people', icon: '▨',
      defaults: (): GalleryProps => ({ heading: 'The club', images: [] }) },
    { type: 'ctaBanner', label: 'CTA banner', hint: 'A slim strip with one link', icon: '▬',
      defaults: (): CtaBannerProps => ({ heading: 'Come down for a roll-up.', ctaLabel: 'Contact us', ctaHref: '/contact', background: 'ink' }) },
    ...EDITORIAL_PALETTE,
  ],
  membership: [
    { type: 'hero', label: 'Hero', hint: 'Page opener', icon: '☰',
      defaults: (): HeroProps => heroDefault('Membership', 'Choose the tier that fits how you play.', ['Contact us', '/contact']) },
    { type: 'richText', label: 'Rich text', hint: 'Benefits, discounts, joining process', icon: '¶',
      defaults: (): RichTextProps => ({ html: '<p>Every level has full clubhouse access. Discounted first year for new joiners.</p>' }) },
    { type: 'membershipJoinForm', label: 'Join form', hint: 'Full-page application form with tier picker', icon: '✎',
      defaults: (): MembershipJoinFormProps => ({
        heading: 'Join the club.',
        description: "Fill in a few details and we'll be in touch within a week. Membership runs March to March. All new members get free coaching for their first season.",
        eyebrow: 'MEMBERSHIP · 2026 SEASON',
        successHref: '',
        successHeadline: 'Application received.',
        termsHref: '',
        privacyHref: '',
      }) },
    { type: 'membershipCta', label: 'Membership CTA', hint: 'A join-us block with a button', icon: '★',
      defaults: (): MembershipCtaProps => ({ heading: 'Ready to join?', body: 'Send us a note and we\'ll get you sorted.', ctaLabel: 'Get in touch', ctaHref: '/contact' }) },
    { type: 'ctaBanner', label: 'CTA banner', hint: 'A slim strip with one link', icon: '▬',
      defaults: (): CtaBannerProps => ({ heading: 'Questions about a tier?', ctaLabel: 'Ask us', ctaHref: '/contact', background: 'surface' }) },
    ...EDITORIAL_PALETTE,
  ],
  events: [
    { type: 'hero', label: 'Hero', hint: 'Page opener', icon: '☰',
      defaults: (): HeroProps => heroDefault("What's on", 'Tournaments, roll-ups, training nights.', ['Contact us', '/contact']) },
    { type: 'richText', label: 'Rich text', hint: 'Intro / booking notes', icon: '¶',
      defaults: (): RichTextProps => ({ html: '<p>Everything coming up at the club. Members can RSVP directly.</p>' }) },
    { type: 'eventList', label: "What's on", hint: 'Compact card strip of upcoming events with filter chips', icon: '◧',
      defaults: (): EventListProps => ({
        heading: "What's on the greens.",
        description: '',
        limit: 8,
        upcomingOnly: true,
        showTypeChips: true,
        ctaLabel: 'See the full calendar',
        ctaHref: '/events',
      }) },
    { type: 'eventsCalendar', label: 'Events · Calendar', hint: 'Month grid, filter chips, highlights + stats', icon: '▤',
      defaults: (): EventsCalendarProps => ({
        heading: "What's on the greens.",
        description: '',
        highlightsCount: 4,
        showIcalExport: true,
      }) },
    { type: 'upcomingTournamentHero', label: 'Tournament · Hero', hint: 'Full-bleed feature of your next comp — cover, countdown, entry CTA', icon: '★',
      defaults: (): UpcomingTournamentHeroProps => ({
        primaryLabel: 'Enter a team',
        secondaryLabel: 'Full details',
      }) },
    { type: 'upcomingTournamentsList', label: 'Upcoming tournaments', hint: 'Three-row strip of next comps with progress bars + Enter CTAs', icon: '☰',
      defaults: (): UpcomingTournamentsListProps => ({
        heading: 'Grab your spot.',
        description: 'Open comps taking entries this season.',
        limit: 3,
        ctaLabel: 'View all tournaments',
        ctaHref: '/tournaments',
        scope: 'club',
      }) },
    { type: 'tournamentSearch', label: 'Tournaments · Search', hint: 'Full searchable finder — filter rail, featured card, list rows', icon: '⌕',
      defaults: (): TournamentSearchProps => ({
        heading: 'Find your next comp.',
        description: 'Every open tournament we\'re running — filter, search, enter in a click.',
        scope: 'club',
        showFilterChips: true,
        showSearch: true,
        openOnly: false,
      }) },
    { type: 'ctaBanner', label: 'CTA banner', hint: 'A slim strip with one link', icon: '▬',
      defaults: (): CtaBannerProps => ({ heading: 'Want to run an event?', ctaLabel: 'Tell us more', ctaHref: '/contact', background: 'accent' }) },
  ],
  'honour-board': [
    { type: 'hero', label: 'Hero', hint: 'Page opener', icon: '☰',
      defaults: (): HeroProps => heroDefault('Honour board', 'A century of results.', ['Back to the club', '/']) },
    { type: 'richText', label: 'Rich text', hint: 'Preamble', icon: '¶',
      defaults: (): RichTextProps => ({ html: '<p>Winners of every competition, year by year.</p>' }) },
    { type: 'honourBoardSearch', label: 'Honour board · Search', hint: 'Full searchable wall of names — every category, every year', icon: '⌕',
      defaults: (): HonourBoardSearchProps => ({
        heading: 'The honour board.',
        description: 'Every winner of every event since we opened. Names on the wall, names on this page.',
      }) },
    { type: 'honourBoard', label: 'Honour board · Feature', hint: 'Reigning champion + recent winners', icon: '♛',
      defaults: (): HonourBoardProps => ({
        eyebrow: 'Honour board · Since 1953',
        heading: 'Champions.',
        description: 'Seventy-three seasons of Champion of Champions. Forty-one unique winners on the plaque above the bar.',
        categorySlug: 'champion-of-champions',
        yearsToShow: 5,
        ctaLabel: 'See the whole honour board',
        ctaHref: '/honour-board',
      }) },
    { type: 'ctaBanner', label: 'CTA banner', hint: 'A slim strip with one link', icon: '▬',
      defaults: (): CtaBannerProps => ({ heading: 'Notice something missing?', ctaLabel: 'Let us know', ctaHref: '/contact', background: 'surface' }) },
  ],
  contact: [
    { type: 'hero', label: 'Hero', hint: 'Page opener', icon: '☰',
      defaults: (): HeroProps => heroDefault('Contact', 'Say hello. We\'ll get back to you.', ['Directions', '#directions']) },
    { type: 'richText', label: 'Rich text', hint: 'Address, hours, notes', icon: '¶',
      defaults: (): RichTextProps => ({ html: '<p>You\'ll find us at the club most afternoons. Drop a note below or email direct.</p>' }) },
    { type: 'contactForm', label: 'Contact form', hint: 'Full-page contact block with rail + form', icon: '✉',
      defaults: (): ContactFormProps => ({
        eyebrow: 'CONTACT',
        heading: 'Say hi.',
        description: 'The clubhouse is on the green Tuesdays & Fridays — otherwise a note here reaches the committee within a day or two.',
        formHeading: 'Send us a note.',
        formHint: 'Usually back within a day. Never share your details.',
        submitLabel: 'Send message',
        successMessage: "Thanks — we'll be in touch shortly.",
        showContactRail: true,
        showHours: true,
        topics: ['Membership', 'Events & roll-ups', 'Facilities hire', 'General enquiry', 'Media'],
        messageMaxLength: 500,
        privacyHref: '',
      }) },
    { type: 'ctaBanner', label: 'CTA banner', hint: 'A slim strip with one link', icon: '▬',
      defaults: (): CtaBannerProps => ({ heading: 'Prefer to call?', ctaLabel: 'Give us a ring', ctaHref: 'tel:+', background: 'ink' }) },
  ],
}

const BLOCK_LABEL: Record<BlockType, string> = {
  hero: 'Hero',
  richText: 'Rich text',
  eventList: 'Events',
  eventsCalendar: 'Events · Calendar',
  honourBoard: 'Honour board',
  honourBoardSearch: 'Honour board · Search',
  tournamentSearch: 'Tournaments · Search',
  upcomingTournamentsList: 'Upcoming tournaments',
  upcomingTournamentHero: 'Tournament · Hero',
  membersSearch: 'Members',
  membershipJoinForm: 'Join form',
  peopleGrid: 'People grid',
  venueHireHero: 'Venue-hire hero',
  venueSpaces: 'Venue spaces',
  venuePackages: 'Venue packages',
  venueBooking: 'Venue booking wizard',
  gallery: 'Gallery',
  bistroMenu: 'Bistro menu',
  sponsors: 'Sponsors',
  contactForm: 'Contact form',
  membershipCta: 'Membership CTA',
  ctaBanner: 'CTA banner',
  mediaSplit: 'Media + text',
  sectionTitle: 'Section title',
  pullQuote: 'Pull quote',
  featureGrid: 'Feature grid',
  faqAccordion: 'FAQ',
  fullBleedImage: 'Full-bleed image',
  fullBleedMedia: 'Full-bleed video / image',
  timeline: 'Timeline',
  twoColumn: 'Two-column text',
  divider: 'Divider',
  customAi: 'Custom · AI',
  reviews: 'Reviews',
  clubPillars: 'Club pillars',
  openingHours: 'Opening hours + contact',
}

// ── Seed layouts (per page) ───────────────────────────────
function newBlockId(): string {
  return `blk_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

function seed(...blocks: Array<{ type: BlockType; props: Block['props'] }>): Block[] {
  return blocks.map((b) => ({ id: newBlockId(), type: b.type, props: b.props }) as Block)
}

const SEEDS: Record<SystemPageSlug, () => Block[]> = {
  home: () => seed(
    { type: 'hero', props: heroDefault("Roll up whenever the sun's out.", 'A friendly bowls club. New members always welcome.', ['Join the club', '/membership'], ['See what\'s on this month', '/events'], homeHeroExtras) },
    { type: 'eventList', props: { heading: "What's on the greens.", limit: 4, upcomingOnly: true, showTypeChips: true, ctaLabel: 'See the full calendar', ctaHref: '/events' } satisfies EventListProps },
    { type: 'membershipCta', props: { heading: 'Play with us this season', body: 'Whether you\'re a first-time bowler or a seasoned skip, there\'s a spot for you.', ctaLabel: 'See tiers', ctaHref: '/membership' } satisfies MembershipCtaProps },
  ),
  about: () => seed(
    { type: 'hero', props: heroDefault('About the club', 'Our story, in short.', ['See membership', '/membership']) },
    { type: 'richText', props: { html: `<p>Founded in <strong>[year]</strong>, ${clubName()} has been a friendly place to bowl ever since. New members and visitors are always welcome — come down for a roll-up.</p>` } satisfies RichTextProps },
    { type: 'gallery', props: { heading: 'Around the club', images: [] } satisfies GalleryProps },
  ),
  membership: () => seed(
    { type: 'hero', props: heroDefault('Membership', 'Choose the tier that fits how you play.', ['Contact us', '/contact']) },
    { type: 'richText', props: { html: '<p>Every level has full clubhouse access. Discounted first year for new joiners.</p>' } satisfies RichTextProps },
    { type: 'membershipCta', props: { heading: 'Ready to join?', body: 'Send us a note and we\'ll get you sorted.', ctaLabel: 'Get in touch', ctaHref: '/contact' } satisfies MembershipCtaProps },
  ),
  events: () => seed(
    { type: 'hero', props: heroDefault("What's on", 'Tournaments, roll-ups, training nights.', ['Contact us', '/contact']) },
    { type: 'eventList', props: { heading: 'Upcoming', limit: 20, upcomingOnly: true } satisfies EventListProps },
  ),
  // `/honour-board` renders a purpose-built searchable full-page experience
  // via the Nuxt fallback slot (see apps/club-sites/pages/honour-board/index.vue).
  // Ship an empty seed so new clubs get that search page by default; owners
  // can still publish a custom layout of blocks in the CRM if they'd rather.
  'honour-board': () => seed(),
  contact: () => seed(
    { type: 'hero', props: heroDefault('Contact', 'Say hello. We\'ll get back to you.', ['Directions', '#directions']) },
    { type: 'contactForm', props: {
      eyebrow: 'CONTACT',
      heading: 'Say hi.',
      description: 'The clubhouse is on the green Tuesdays & Fridays — otherwise a note here reaches the committee within a day or two.',
      formHeading: 'Send us a note.',
      formHint: 'Usually back within a day. Never share your details.',
      submitLabel: 'Send message',
      successMessage: "Thanks — we'll be in touch shortly.",
      showContactRail: true,
      showHours: true,
      topics: ['Membership', 'Events & roll-ups', 'Facilities hire', 'General enquiry', 'Media'],
      messageMaxLength: 500,
      privacyHref: '',
    } satisfies ContactFormProps },
  ),
}

// ── State ─────────────────────────────────────────────────
interface PageMetaState {
  title: string
  description: string
}
interface EditorState {
  blocks: Block[]
  meta: PageMetaState
  publishedBlocks: Block[] | null
  draftUpdatedAt: string | null
  publishedAt: string | null
  hasUnpublishedChanges: boolean
}

const state = reactive<EditorState>({
  blocks: [],
  meta: { title: '', description: '' },
  publishedBlocks: null,
  draftUpdatedAt: null,
  publishedAt: null,
  hasUnpublishedChanges: false,
})

// Char limits per brief 26.
const META_TITLE_MAX = 70
const META_DESC_MAX = 180
const metaTitleRemaining = computed(() => META_TITLE_MAX - state.meta.title.length)
const metaDescRemaining = computed(() => META_DESC_MAX - state.meta.description.length)
const selectedId = ref<string | null>(null)
const paletteOpen = ref<null | { after: string | null }>(null)
/** Live-preview toggle — swaps the middle column from the block-list
 *  editor to the iframe preview. Mirrors Shopify's Theme Editor "list
 *  of sections vs preview" paradigm. Admins toggle freely; inspector
 *  stays on the right either way so edits always have a visible target.
 *  Preference persists to localStorage so the choice survives reloads. */
const PREVIEW_PREF_KEY = 'torny.crm.website-editor.live-preview'
const livePreviewOn = ref<boolean>((() => {
  if (typeof localStorage === 'undefined') return false
  return localStorage.getItem(PREVIEW_PREF_KEY) === '1'
})())
watch(livePreviewOn, (v) => {
  try { localStorage.setItem(PREVIEW_PREF_KEY, v ? '1' : '0') } catch { /* ignore */ }
})

/** While live preview is on, ask the CrmShell to collapse the left
 *  sidebar to icons. Frees ~180px of horizontal space for the preview
 *  frame. Automatically resets on unmount. */
useCompactShellWhile(livePreviewOn)

/** Simple dropdown state for the compact page selector that appears
 *  in the topbar when live preview is on. */
const pageDropdownOpen = ref(false)
const pagePickerRef = ref<HTMLElement | null>(null)
function togglePageDropdown() { pageDropdownOpen.value = !pageDropdownOpen.value }
function pickPage(slug: string) {
  pageDropdownOpen.value = false
  switchSection(slug)
}
/** Close the dropdown on any click outside its own root. The template's
 *  @click.stop keeps clicks inside the picker from bubbling here. */
function onDocumentClickForPagePicker(event: MouseEvent) {
  if (!pageDropdownOpen.value) return
  const root = pagePickerRef.value
  if (root && event.target instanceof Node && root.contains(event.target)) return
  pageDropdownOpen.value = false
}
onMounted(() => { document.addEventListener('click', onDocumentClickForPagePicker) })
onBeforeUnmount(() => { document.removeEventListener('click', onDocumentClickForPagePicker) })
const loading = ref(true)
const saving = ref(false)
const publishing = ref(false)
const saveError = ref<string | null>(null)
const lastPublicUrl = ref<string | null>(null)

// LocalStorage is now an offline fallback only. On load, we hit the API
// first; on autosave, we PATCH the API and also write here so a network
// blip doesn't lose the owner's work.
function storageKey(slug: PageSlug): string | null {
  const cid = clubStore.current?.id
  return cid ? `torny.website.${cid}.${slug}` : null
}
function readOffline(slug: PageSlug): Block[] | null {
  const key = storageKey(slug)
  if (!key) return null
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { blocks?: Block[] }
    return parsed.blocks ?? null
  } catch {
    return null
  }
}
function writeOffline(slug: PageSlug, blocks: Block[]): void {
  const key = storageKey(slug)
  if (!key) return
  try {
    localStorage.setItem(key, JSON.stringify({ blocks, savedAt: new Date().toISOString() }))
  } catch { /* full — non-fatal */ }
}

// Suppress autosave while `load()` is applying server state — otherwise
// the assignment fires the deep-watcher and PATCHes back the same blocks.
let suppressAutosave = false

async function load(slug: PageSlug): Promise<void> {
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') return
  loading.value = true
  saveError.value = null
  try {
    const server = await pages.get(clubId, slug)
    suppressAutosave = true
    state.blocks = (server.layout_draft?.blocks ?? []) as unknown as Block[]
    state.meta = {
      title: server.layout_draft?.meta?.title ?? '',
      description: server.layout_draft?.meta?.description ?? '',
    }
    state.publishedBlocks = (server.layout_published?.blocks ?? null) as unknown as Block[] | null
    state.draftUpdatedAt = server.draft_updated_at
    state.publishedAt = server.published_at
    state.hasUnpublishedChanges = server.has_unpublished_changes
    selectedId.value = state.blocks[0]?.id ?? null
    paletteOpen.value = null
    // Overwrite the offline cache with the server's authoritative draft.
    writeOffline(slug, state.blocks)
  } catch (err) {
    // Network / auth error — fall back to whatever's in localStorage.
    const offline = readOffline(slug)
    if (offline && offline.length > 0) {
      suppressAutosave = true
      state.blocks = offline
      state.publishedBlocks = null
      state.draftUpdatedAt = null
      state.publishedAt = null
      state.hasUnpublishedChanges = true
      selectedId.value = state.blocks[0]?.id ?? null
      toast.info('Offline — showing your last saved draft.')
    } else {
      // Nothing on server, nothing offline — start with the local seed.
      suppressAutosave = true
      state.blocks = seedFor(slug)()
      state.publishedBlocks = null
      state.draftUpdatedAt = null
      state.publishedAt = null
      state.hasUnpublishedChanges = true
      selectedId.value = state.blocks[0]?.id ?? null
    }
    if (err instanceof ApiError && err.status === 403) {
      saveError.value = "You don't have permission to edit this club's pages."
      toast.error(saveError.value)
    }
  } finally {
    loading.value = false
    // Allow autosave watcher to catch subsequent edits (next microtask
    // so the assignment above doesn't fire it).
    await Promise.resolve()
    suppressAutosave = false
  }
}

// Brief 122 — plan tier + add-on entitlements feed into the block
// picker so Pro / add-on blocks render greyed out for Starter clubs.
const { plan: currentPlan, addons: currentAddons, ensure: ensurePlan } = useClubPlan()

/** Clicked a locked block in the picker. For Pro blocks we route to
 *  Settings → Billing where the plan upgrade CTA lives; for add-on
 *  blocks (once we ship the first paid add-on, brief 122 §6) the
 *  upsell modal gets wired in here. */
function onBlockUpsell(_type: BlockType) {
  paletteOpen.value = null
  void router.push({ name: 'settings', params: { section: 'billing' } })
}

// Brief 167 — named opening-hours profiles. Populates the picker on
// the OpeningHours inspector so admins can point a block at "Bistro"
// instead of filling out 7 override rows. Empty array = no profiles yet
// (the picker hides); null = pre-fetch (picker treats as empty).
const hoursProfilesList = ref<HoursProfile[]>([])
async function loadHoursProfiles(): Promise<void> {
  const cid = clubStore.current?.id
  if (!cid) { hoursProfilesList.value = []; return }
  try {
    hoursProfilesList.value = await clubHoursProfiles.list(cid)
  } catch {
    hoursProfilesList.value = []
  }
}

onMounted(() => {
  void pagesStore.load()
  void ensurePlan()
  void loadHoursProfiles()
  if (!isSettingsView.value) void load(currentPage.value)
})
watch([() => clubStore.current?.id, currentPage, isSettingsView], ([, slug, settingsActive]) => {
  if (settingsActive) return
  void load(slug)
})
watch(() => clubStore.current?.id, () => { void pagesStore.load(); void loadHoursProfiles() })

// ── Sidebar page list, custom-page modals ────────────────
/**
 * Ordered list for the sidebar. Uses the store when it's loaded for the
 * active club, falling back to the six seed slugs before the first fetch
 * so the sidebar is never empty on first paint.
 */
const sidebarPages = computed(() => {
  if (pagesStore.byPosition.length > 0) return pagesStore.byPosition
  return SYSTEM_PAGE_SLUGS.map((slug, i) => ({
    id: -1 - i,
    slug,
    title: SYSTEM_PAGE_LABELS[slug],
    is_system: true,
    is_published: true,
    position: i,
    draft_updated_at: null,
    published_at: null,
    has_unpublished_changes: false,
  }))
})

const openMenuSlug = ref<string | null>(null)
function closeMenu(): void {
  openMenuSlug.value = null
}
if (typeof window !== 'undefined') {
  window.addEventListener('click', closeMenu)
}

// New-page modal
const newPageOpen = ref(false)
const newPageSubmitting = ref(false)
const newPageError = ref<string | null>(null)
const newPageForm = reactive({ title: '', slug: '', slugTouched: false })
function openNewPage(): void {
  newPageForm.title = ''
  newPageForm.slug = ''
  newPageForm.slugTouched = false
  newPageError.value = null
  newPageOpen.value = true
  closeMenu()
}

/** Auto-open the "New page" modal when the shell's +New menu routes here
 *  with `?new=1`. Strips the query after so a reload doesn't re-open. */
watch(
  () => route.query.new,
  (v) => {
    if (v === '1' && !newPageOpen.value) {
      openNewPage()
      const { new: _drop, ...rest } = route.query
      router.replace({ query: rest })
    }
  },
  { immediate: true },
)
function onNewPageTitleInput(e: Event): void {
  const v = (e.target as HTMLInputElement).value
  newPageForm.title = v
  if (!newPageForm.slugTouched) newPageForm.slug = slugifyTitle(v)
}
function onNewPageSlugInput(e: Event): void {
  const v = (e.target as HTMLInputElement).value
  newPageForm.slug = v
  newPageForm.slugTouched = true
}
const newPageSlugStatus = computed<'ok' | 'reserved' | 'invalid' | 'conflict' | 'empty'>(() => {
  const s = newPageForm.slug.trim()
  if (!s) return 'empty'
  if (RESERVED_PAGE_SLUGS.includes(s)) return 'reserved'
  if (!isValidPageSlug(s)) return 'invalid'
  if (pagesStore.findBySlug(s)) return 'conflict'
  return 'ok'
})
const newPageCanSubmit = computed(() =>
  newPageForm.title.trim().length > 0 &&
  newPageForm.title.length <= 80 &&
  newPageSlugStatus.value === 'ok',
)
async function submitNewPage(): Promise<void> {
  if (!newPageCanSubmit.value) return
  newPageSubmitting.value = true
  newPageError.value = null
  try {
    const created = await pagesStore.create({
      slug: newPageForm.slug.trim(),
      title: newPageForm.title.trim(),
    })
    newPageOpen.value = false
    switchSection(created.slug)
    toast.success(`"${created.title}" created.`)
  } catch (err) {
    newPageError.value = pagesStore.messageForError(err, 'create')
  } finally {
    newPageSubmitting.value = false
  }
}

// Rename modal
const renameOpen = ref(false)
const renameSubmitting = ref(false)
const renameError = ref<string | null>(null)
const renameForm = reactive({
  originalSlug: '',
  isSystem: false,
  title: '',
  slug: '',
})
function openRename(p: { slug: string; title: string; is_system: boolean }): void {
  renameForm.originalSlug = p.slug
  renameForm.isSystem = p.is_system
  renameForm.title = p.title
  renameForm.slug = p.slug
  renameError.value = null
  renameOpen.value = true
  closeMenu()
}
const renameSlugChanged = computed(() => renameForm.slug !== renameForm.originalSlug)
const renameSlugStatus = computed<'ok' | 'reserved' | 'invalid' | 'conflict' | 'empty' | 'locked'>(() => {
  if (renameForm.isSystem && renameSlugChanged.value) return 'locked'
  const s = renameForm.slug.trim()
  if (!s) return 'empty'
  if (!renameSlugChanged.value) return 'ok'
  if (RESERVED_PAGE_SLUGS.includes(s)) return 'reserved'
  if (!isValidPageSlug(s)) return 'invalid'
  if (pagesStore.findBySlug(s)) return 'conflict'
  return 'ok'
})
const renameCanSubmit = computed(() =>
  renameForm.title.trim().length > 0 &&
  renameForm.title.length <= 80 &&
  renameSlugStatus.value === 'ok' &&
  (renameForm.title !== '' || renameSlugChanged.value),
)
async function submitRename(): Promise<void> {
  if (!renameCanSubmit.value) return
  // Warn once, upfront, if the slug is changing — inbound links will break.
  if (renameSlugChanged.value) {
    const ok = window.confirm(
      `Renaming this page's URL from /${renameForm.originalSlug} to /${renameForm.slug} will break any existing links to the old URL. Continue?`,
    )
    if (!ok) return
  }
  renameSubmitting.value = true
  renameError.value = null
  try {
    const patch: { title?: string; slug?: string } = {}
    if (renameForm.title.trim() !== '') patch.title = renameForm.title.trim()
    if (renameSlugChanged.value) patch.slug = renameForm.slug.trim()
    const res = await pagesStore.rename(renameForm.originalSlug, patch)
    renameOpen.value = false
    // If the current view is the page we just reslugged, follow it.
    if (currentSection.value === renameForm.originalSlug && res.slug !== renameForm.originalSlug) {
      switchSection(res.slug)
    }
    toast.success('Page updated.')
  } catch (err) {
    renameError.value = pagesStore.messageForError(err, 'rename')
  } finally {
    renameSubmitting.value = false
  }
}

// Delete modal — tiered confirmation.
const deleteOpen = ref(false)
const deleteSubmitting = ref(false)
const deleteError = ref<string | null>(null)
const deleteTarget = ref<{ slug: string; title: string; is_system: boolean; is_published: boolean } | null>(null)
const deleteConfirmText = ref('')
function openDelete(p: { slug: string; title: string; is_system: boolean; is_published: boolean }): void {
  deleteTarget.value = { ...p }
  deleteConfirmText.value = ''
  deleteError.value = null
  deleteOpen.value = true
  closeMenu()
}
const deleteRequiresTypeToConfirm = computed(
  () => !!deleteTarget.value && (deleteTarget.value.is_system || deleteTarget.value.is_published),
)
const deleteCanSubmit = computed(() => {
  if (!deleteTarget.value) return false
  if (!deleteRequiresTypeToConfirm.value) return true
  return deleteConfirmText.value.trim().toLowerCase() === deleteTarget.value.title.trim().toLowerCase()
})
async function submitDelete(): Promise<void> {
  if (!deleteTarget.value || !deleteCanSubmit.value) return
  const target = deleteTarget.value
  deleteSubmitting.value = true
  deleteError.value = null
  try {
    await pagesStore.remove(target.slug)
    deleteOpen.value = false
    toast.success(`"${target.title}" deleted.`)
    // If we were viewing that page, bounce to home.
    if (currentSection.value === target.slug) switchSection('home')
  } catch (err) {
    deleteError.value = pagesStore.messageForError(err, 'rename')
  } finally {
    deleteSubmitting.value = false
  }
}

const selectedBlock = computed<Block | null>(() => state.blocks.find((b) => b.id === selectedId.value) ?? null)

/** Lazy-load the global venue-bookings flag the first time a venueBooking
 *  block is selected. No-ops after the first load (the loader already
 *  guards on `venueBookingsOpen !== null`). Keeps the GET off the hot
 *  path for edit sessions that never touch booking blocks. */
watch(selectedBlock, (b) => { if (b?.type === 'venueBooking') void loadVenueBookingsFlag() }, { immediate: true })

// Brief 106 — Join form editor modal. Owner clicks "Edit sections &
// fields" on the Join form block's right rail to open.
const joinFormEditorOpen = ref(false)
const currentClubId = computed<number | null>(() => clubStore.current?.id ?? null)

// ── Custom AI block modal ──────────────────────────────────
const customAiModalBlockId = ref<string | null>(null)
function openCustomAiModal(blockId: string): void {
  customAiModalBlockId.value = blockId
}
function closeCustomAiModal(): void {
  customAiModalBlockId.value = null
}
const customAiEditingBlock = computed(() =>
  customAiModalBlockId.value == null
    ? null
    : state.blocks.find((b) => b.id === customAiModalBlockId.value && b.type === 'customAi') ?? null,
)
function saveCustomAi(next: CustomAiProps): void {
  const id = customAiModalBlockId.value
  if (!id) return
  const target = state.blocks.find((b) => b.id === id)
  if (!target || target.type !== 'customAi') return
  target.props = next
  closeCustomAiModal()
}

/** Brand payload the AI generator sends alongside the prompt. The club's
 *  accent + name come from the club store (varies per tenant). Everything
 *  else is sourced from `packages/design-tokens/src/tokens.css` and kept
 *  in sync by hand — if the tokens file changes materially, update the
 *  constants here so the AI's context matches the actual render target. */
const customAiBrand = computed(() => {
  const c = clubStore.current
  return {
    club_name: c?.name ?? null,
    accent_color: c?.brandPrimary ?? '#2563EB',
    ink_color: '#0A0A0B',
    graphite_color: '#2E2E33',
    surface_color: '#F5F5F2',
    hairline_color: '#E7E7E1',
    fog_color: '#6B6B72',
    mute_color: '#A3A39B',
    heading_font: 'Space Grotesk',
    body_font: 'Inter',
    mono_font: 'JetBrains Mono',
    type_scale: 'label 11, caption 12, body-sm 14, body 16, title-sm 20, title 24, display-sm 32, display 44, display-lg 56, hero 88',
    font_weights: 'regular 400, medium 500, semibold 600, bold 700',
    spacing_scale: '4, 8, 12, 16, 20, 24, 32, 40, 48, 64',
    radius_scale: 'xs 4, sm 8, md 12, lg 20, pill 999',
    breakpoints: 'mobile ≤767px, tablet 768-1023px, desktop ≥1024px, wide ≥1440px',
    container_max: '1280px',
  }
})

/** Lightweight summary of the surrounding blocks on this page so the
 *  model matches tone. Keeps the payload small — just the block type and
 *  the top-level heading / body copy when present. */
const customAiNearby = computed<AiNearbyBlock[]>(() => {
  const id = customAiModalBlockId.value
  const out: AiNearbyBlock[] = []
  for (const b of state.blocks) {
    if (b.id === id) continue
    const p = b.props as Record<string, unknown>
    const title = (p.heading as string | undefined) ?? (p.title as string | undefined) ?? null
    const text = (p.description as string | undefined)
      ?? (p.body as string | undefined)
      ?? (p.subheading as string | undefined)
      ?? null
    out.push({ type: b.type, title, text })
  }
  return out.slice(0, 6)
})

const hasUnpublishedChanges = computed(() => state.hasUnpublishedChanges)

// ── Autosave (real API + offline mirror) ──────────────────
async function autosave(): Promise<void> {
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') return
  const slug = currentPage.value
  saving.value = true
  saveError.value = null
  // Always mirror to localStorage so a mid-flight failure doesn't lose work.
  writeOffline(slug, state.blocks)
  try {
    const title = state.meta.title.trim()
    const description = state.meta.description.trim()
    const meta = title || description
      ? {
          ...(title ? { title } : {}),
          ...(description ? { description } : {}),
        }
      : null
    const res = await pages.patch(clubId, slug, {
      blocks: state.blocks as unknown as PageBlock[],
      meta,
    })
    state.draftUpdatedAt = res.draft_updated_at
    state.hasUnpublishedChanges = true  // draft is now newer than published
  } catch (err) {
    if (err instanceof ApiError) {
      switch (err.code) {
        case 'too_many_blocks':
          saveError.value = 'That page has too many blocks — keep it under 50.'
          break
        case 'payload_too_large':
          saveError.value = 'Page content too large to save (200 KB max).'
          break
        case 'unknown_block_type':
          saveError.value = `Unknown block type "${err.body?.type ?? ''}" — refresh to reset.`
          break
        case 'invalid_block_shape':
          saveError.value = 'A block is missing required fields — refresh to reset.'
          break
        default:
          saveError.value = err.status === 403
            ? "You don't have permission to edit this club's pages."
            : (err.message || 'Save failed — retrying will resume when the network returns.')
      }
      toast.error(saveError.value)
    } else {
      // Silent — the offline mirror caught it, we'll retry on the next edit.
      saveError.value = 'Offline — changes saved locally and will sync when reconnected.'
    }
  } finally {
    saving.value = false
  }
}

// Debounced autosave on any change to the layout.
let saveTimer: ReturnType<typeof setTimeout> | null = null
function scheduleSave(): void {
  if (suppressAutosave) return
  if (saveTimer) clearTimeout(saveTimer)
  saving.value = true
  saveTimer = setTimeout(() => {
    void autosave()
  }, 500)
}

watch(() => state.blocks, scheduleSave, { deep: true })
watch(() => state.meta, scheduleSave, { deep: true })

// ── Block ops ─────────────────────────────────────────────
function addBlock(type: BlockType, afterId: string | null): void {
  const palette = paletteFor(currentPage.value).find((p) => p.type === type)
  if (!palette) return
  const block = { id: newBlockId(), type, props: palette.defaults() } as Block
  const idx = afterId ? state.blocks.findIndex((b) => b.id === afterId) : -1
  if (idx === -1) state.blocks.push(block)
  else state.blocks.splice(idx + 1, 0, block)
  selectedId.value = block.id
  paletteOpen.value = null
}

function removeBlock(id: string): void {
  const idx = state.blocks.findIndex((b) => b.id === id)
  if (idx === -1) return
  state.blocks.splice(idx, 1)
  if (selectedId.value === id) selectedId.value = state.blocks[Math.max(0, idx - 1)]?.id ?? null
}

// ── Delete-block confirmation ───────────────────────────────
// Stages the block into `pendingDeleteBlockId` and renders an on-brand
// CrmModal instead of a native `window.confirm`. Matches the image-
// delete pattern in CustomAiBlockModal — the destructive action is a
// red pill, the body spells out that the undo isn't instant (admin
// has to hit "Add block" and recreate).
const pendingDeleteBlockId = ref<string | null>(null)
const pendingDeleteBlock = computed<Block | null>(() =>
  pendingDeleteBlockId.value == null
    ? null
    : state.blocks.find((b) => b.id === pendingDeleteBlockId.value) ?? null,
)
function requestDeleteBlock(id: string): void {
  pendingDeleteBlockId.value = id
}
function cancelDeleteBlock(): void {
  pendingDeleteBlockId.value = null
}
function confirmDeleteBlock(): void {
  const id = pendingDeleteBlockId.value
  if (!id) return
  removeBlock(id)
  pendingDeleteBlockId.value = null
}

function moveBlock(id: string, dir: -1 | 1): void {
  const idx = state.blocks.findIndex((b) => b.id === id)
  if (idx === -1) return
  const target = idx + dir
  if (target < 0 || target >= state.blocks.length) return
  const [block] = state.blocks.splice(idx, 1) as [Block]
  state.blocks.splice(target, 0, block)
}

/**
 * Duplicate a block in place — inserts a deep-cloned copy right after
 * the source and selects it. For blocks with brief-18 image rows (any
 * type: customAi, hero, mediaSplit, venueHireHero, gallery, …) we
 * also copy the image rows to the new block via brief 114. The
 * underlying Cloudflare assets are shared by reference, so no
 * re-upload and the cloned HTML's `<img src=…>` tags keep rendering.
 *
 * If the image copy fails (race with autosave, backend hiccup, etc.)
 * we leave the FE clone in place — the duplicate still works visually
 * because the cloned HTML still references the source's URLs. The
 * cost is that deleting the source could eventually 404 the duplicate's
 * images. Warn but don't rollback.
 */
async function duplicateBlock(id: string): Promise<void> {
  const idx = state.blocks.findIndex((b) => b.id === id)
  if (idx === -1) return
  const src = state.blocks[idx]!
  // JSON round-trip (not structuredClone) because `src.props` comes out
  // of the reactive `state.blocks` array as a Proxy, which structuredClone
  // can't handle. Block props are always JSON-serialisable — they're
  // persisted that way in `layout_draft` — so the round-trip is a true
  // deep clone with no lossy coercion.
  const next = {
    id: newBlockId(),
    type: src.type,
    props: JSON.parse(JSON.stringify(src.props)),
  } as Block
  state.blocks.splice(idx + 1, 0, next)
  selectedId.value = next.id

  // Autosave fires on the layout_draft change. The image-copy call
  // runs in parallel; it's idempotent on an image-less source
  // (returns copied: 0) so no need to pre-check.
  const clubId = clubStore.current?.id
  const slug = currentPage.value
  if (typeof clubId !== 'number') return
  try {
    await blockImages.copyFrom(clubId, slug, src.id, next.id)
  } catch (err) {
    console.warn('[duplicateBlock] image copy failed; props clone kept', err)
    toast.info('Block duplicated. Images couldn\'t be copied — delete and retry if needed.')
  }
}

function resetBlock(id: string): void {
  const idx = state.blocks.findIndex((b) => b.id === id)
  if (idx === -1) return
  const block = state.blocks[idx]!
  const palette = paletteFor(currentPage.value).find((p) => p.type === block.type)
  if (!palette) return
  const label = BLOCK_LABEL[block.type]
  if (!window.confirm(`Reset ${label} to defaults? This replaces your current content for this block.`)) return
  // Fresh id so Vue's :key sees a new block and re-mounts the inspector.
  const fresh = { id: newBlockId(), type: block.type, props: palette.defaults() } as Block
  state.blocks.splice(idx, 1, fresh)
  selectedId.value = fresh.id
}

// ── Publish (real API) ────────────────────────────────────
async function publish(): Promise<void> {
  if (!hasUnpublishedChanges.value) return
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') return
  const slug = currentPage.value
  publishing.value = true
  try {
    const res = await pages.publish(clubId, slug)
    state.publishedBlocks = JSON.parse(JSON.stringify(state.blocks)) as Block[]
    state.publishedAt = res.published_at
    state.hasUnpublishedChanges = false
    lastPublicUrl.value = res.public_url
    toast.success(`${pageLabel(slug)} page published.`)
  } catch (err) {
    if (err instanceof ApiError) {
      if (err.code === 'empty_draft') {
        toast.error('Add at least one block before publishing.')
      } else if (err.status === 403) {
        toast.error("You don't have permission to publish this club's pages.")
      } else {
        toast.error(err.message || 'Publish failed — try again in a moment.')
      }
    } else {
      toast.error('Publish failed — check your connection and try again.')
    }
  } finally {
    publishing.value = false
  }
}

const PREVIEW_PATHS: Record<SystemPageSlug, string> = {
  home: '/',
  about: '/about',
  membership: '/membership',
  events: '/events',
  'honour-board': '/honour-board',
  contact: '/contact',
}
function previewPathFor(slug: PageSlug): string {
  return (PREVIEW_PATHS as Record<string, string>)[slug] ?? `/${slug}`
}

/** Palette for a page — system palettes are curated; custom pages get a
 *  union of every block type so nothing is missing. */
function paletteFor(slug: PageSlug): PaletteItem[] {
  const p = (PALETTES as Record<string, PaletteItem[]>)[slug]
  if (p) return p
  return PALETTES.home
}
function seedFor(slug: PageSlug): () => Block[] {
  const s = (SEEDS as Record<string, () => Block[]>)[slug]
  return s ?? (() => [])
}

function slugify(s: string): string {
  return s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

async function preview(): Promise<void> {
  // Always force-refresh clubStore.current on Preview — a brief-98
  // subdomain change in another tab, or a stale localStorage copy
  // from before a rename, would otherwise generate the wrong URL.
  // Cheap (one GET /clubs/:id per click). Onboarding snapshot stays
  // as a secondary fallback for fresh signups where the backend
  // hasn't yet written the subdomain on /clubs/:id.
  await clubStore.hydrateFull({ force: true })
  if (!clubStore.current?.subdomain && !clubStore.current?.slug && !onboarding.data.subdomain) {
    await onboarding.hydrate()
  }
  // Brief 110 — prefer `subdomain` (tenant-routing key) over `slug`
  // (venue-lookup key). For the ~2 clubs where the two differ, slug
  // wouldn't resolve a tenant.
  const subdomain =
    (clubStore.current?.subdomain?.trim() || null) ??
    (clubStore.current?.slug?.trim() || null) ??
    (onboarding.data.subdomain?.trim() || null) ??
    (clubStore.current?.name ? slugify(clubStore.current.name) : null)

  if (!subdomain) {
    toast.error("Couldn't get this club's subdomain — try refreshing.")
    return
  }
  const path = previewPathFor(currentPage.value)
  window.open(sitePreviewUrl(subdomain, path), '_blank', 'noopener')
}

// ── Block summary (shown in the list row) ─────────────────
function blockSummary(block: Block): string {
  switch (block.type) {
    case 'hero':          return (block.props as HeroProps).heading || '(no heading)'
    case 'richText':      return stripHtml((block.props as RichTextProps).html).slice(0, 60)
    case 'eventList':     return (block.props as EventListProps).heading ?? `${(block.props as EventListProps).limit ?? 4} upcoming events`
    case 'eventsCalendar': return (block.props as EventsCalendarProps).heading || 'Events calendar'
    case 'honourBoard':   return (block.props as HonourBoardProps).heading || `Honour board — last ${(block.props as HonourBoardProps).yearsToShow ?? 10} years`
    case 'honourBoardSearch': return (block.props as HonourBoardSearchProps).heading || 'Full searchable honour board'
    case 'tournamentSearch': {
      const p = block.props as TournamentSearchProps
      const scope = p.scope === 'network' ? 'whole Torny network' : 'our club'
      return p.heading ? `${p.heading} — ${scope}` : `Tournaments — ${scope}`
    }
    case 'upcomingTournamentsList': {
      const p = block.props as UpcomingTournamentsListProps
      return `${p.heading || 'Upcoming tournaments'} — ${p.limit ?? 3}`
    }
    case 'upcomingTournamentHero': {
      const p = block.props as UpcomingTournamentHeroProps
      return p.tournamentSlug ? `Tournament hero — pinned: ${p.tournamentSlug}` : 'Tournament hero — next closing'
    }
    case 'membersSearch': {
      const p = block.props as MembersSearchProps
      const positions = p.positions ?? []
      const scope = positions.length > 0 ? positions.join(', ') : 'all positions'
      return p.heading ? `${p.heading} — ${scope}` : `Members — ${scope}`
    }
    case 'peopleGrid':    return (block.props as PeopleGridProps).heading || `${(block.props as PeopleGridProps).people.length} people`
    case 'venueHireHero': return (block.props as VenueHireHeroProps).heading || 'Venue-hire hero'
    case 'venueSpaces':   return (block.props as VenueSpacesProps).heading || `${(block.props as VenueSpacesProps).spaces.length} spaces`
    case 'venuePackages': return (block.props as VenuePackagesProps).heading || `${(block.props as VenuePackagesProps).packages.length} packages`
    case 'venueBooking': return (block.props as VenueBookingProps).heading || `${(block.props as VenueBookingProps).packages?.length ?? 0} packages`
    case 'gallery':       return `${(block.props as GalleryProps).images.length} photos`
    case 'bistroMenu':    return (block.props as BistroMenuProps).heading || `${(block.props as BistroMenuProps).menus.length} menus`
    case 'sponsors':      return (block.props as SponsorsProps).heading || `${(block.props as SponsorsProps).sponsors.length} sponsors`
    case 'contactForm':   return (block.props as ContactFormProps).heading || 'Contact form'
    case 'membershipJoinForm': return (block.props as MembershipJoinFormProps).heading || 'Join form'
    case 'membershipCta': return (block.props as MembershipCtaProps).heading || '(no heading)'
    case 'ctaBanner':     return (block.props as CtaBannerProps).heading || '(no heading)'
    case 'mediaSplit':    return (block.props as MediaSplitProps).heading || '(no heading)'
    case 'sectionTitle':  return (block.props as SectionTitleProps).heading || '(no heading)'
    case 'pullQuote':     return stripHtml((block.props as PullQuoteProps).quote).slice(0, 60)
    case 'featureGrid':   return (block.props as FeatureGridProps).heading || `${(block.props as FeatureGridProps).items.length} features`
    case 'faqAccordion':  return (block.props as FaqAccordionProps).heading || `${(block.props as FaqAccordionProps).items.length} questions`
    case 'fullBleedImage':return (block.props as FullBleedImageProps).heading || '(no heading)'
    case 'fullBleedMedia':return (block.props as FullBleedMediaProps).heading || '(no heading)'
    case 'timeline':      return (block.props as TimelineProps).heading || `${(block.props as TimelineProps).entries.length} milestones`
    case 'twoColumn':     return (block.props as TwoColumnProps).heading || 'Two-column text'
    case 'divider':       return `Divider · ${(block.props as DividerProps).variant ?? 'hairline'}`
    case 'reviews':       return (block.props as ReviewsProps).heading || `${(block.props as ReviewsProps).reviews.length} reviews`
    case 'openingHours':  return (block.props as OpeningHoursProps).heading || 'Opening hours + contact'
    default:              return ''
  }
}
function stripHtml(s: string): string {
  return s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
}

const lastSavedLabel = computed(() => {
  if (loading.value) return 'Loading…'
  if (saving.value) return 'Saving…'
  if (!state.draftUpdatedAt) return ''
  const then = new Date(state.draftUpdatedAt).getTime()
  const ago = Math.max(0, Math.round((Date.now() - then) / 1000))
  if (ago < 5) return 'Saved'
  if (ago < 60) return `Saved ${ago}s ago`
  if (ago < 3600) return `Saved ${Math.round(ago / 60)}m ago`
  return `Saved ${Math.round(ago / 3600)}h ago`
})
</script>

<template>
  <div class="web">
    <header class="web__header">
      <div>
        <div class="web__eyebrow">Website</div>
        <h1 v-if="isSettingsView && currentSettings" class="web__heading">{{ SETTINGS_LABELS[currentSettings] }}</h1>
        <h1 v-else class="web__heading">{{ pageLabel(currentPage) }} page</h1>
        <p v-if="isSettingsView && currentSettings" class="web__sub">{{ SETTINGS_SUBTITLES[currentSettings] }}</p>
        <p v-else class="web__sub">{{ pageSubtitle(currentPage) }}</p>
      </div>
      <div v-if="!isSettingsView" class="web__actions">
        <!-- Compact page selector — only visible when live preview is
             on. Replaces the left-side pages column with a dropdown so
             the preview + inspector get the whole middle + right.
             Mirrors how Shopify Theme Editor shows "Home" with a
             chevron in its top bar. -->
        <div v-if="livePreviewOn" ref="pagePickerRef" class="page-picker">
          <button
            type="button"
            class="page-picker__trigger"
            :aria-expanded="pageDropdownOpen"
            @click="togglePageDropdown"
          >
            <span class="page-picker__label">{{ pageLabel(currentPage) }}</span>
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
              <path d="M3 4.5L6 8l3-3.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </button>
          <div v-if="pageDropdownOpen" class="page-picker__menu" role="menu">
            <button
              v-for="p in sidebarPages"
              :key="p.slug"
              type="button"
              class="page-picker__item"
              :class="{ 'is-active': currentSection === p.slug }"
              role="menuitem"
              @click="pickPage(p.slug)"
            >
              <span>{{ p.title }}</span>
              <span v-if="!p.is_published" class="page-picker__draft">Draft</span>
            </button>
          </div>
        </div>
        <span class="web__save-hint">{{ lastSavedLabel }}</span>
        <!-- Live-preview toggle — Shopify-style swap of the middle
             column. Separate from the "Preview →" button below which
             opens the public site in a new tab for the full-fidelity
             check. -->
        <button
          type="button"
          class="btn btn--outline web__preview-toggle"
          :class="{ 'web__preview-toggle--on': livePreviewOn }"
          :aria-pressed="livePreviewOn"
          @click="livePreviewOn = !livePreviewOn"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <rect x="1.5" y="3" width="13" height="9" rx="1.5" stroke="currentColor" stroke-width="1.4" />
            <path d="M5 13.5h6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
          </svg>
          <span>{{ livePreviewOn ? 'Editor' : 'Live preview' }}</span>
        </button>
        <a v-if="lastPublicUrl" :href="lastPublicUrl" target="_blank" rel="noopener" class="web__live-link">View live →</a>
        <button class="btn btn--outline" @click="preview">Preview →</button>
        <button
          class="btn btn--primary"
          :disabled="!hasUnpublishedChanges || publishing || loading"
          @click="publish"
        >
          <CrmSpinner v-if="publishing" size="sm" label="Publishing" />
          <span>{{ publishing ? 'Publishing…' : hasUnpublishedChanges ? 'Publish changes' : 'Published' }}</span>
        </button>
      </div>
    </header>

    <nav class="section-tabs" aria-label="Website sections">
      <div class="section-tabs__toggle" role="tablist" aria-label="Section type">
        <button
          type="button"
          class="section-tabs__toggle-btn"
          :class="{ 'section-tabs__toggle-btn--active': !isSettingsView }"
          role="tab"
          :aria-selected="!isSettingsView"
          @click="switchSection('home')"
        >Pages</button>
        <button
          type="button"
          class="section-tabs__toggle-btn"
          :class="{ 'section-tabs__toggle-btn--active': isSettingsView }"
          role="tab"
          :aria-selected="isSettingsView"
          @click="switchSection('navigation')"
        >Settings</button>
      </div>
    </nav>

    <!-- Settings mode — mirrors the Pages mode layout: sticky left
         sidebar with the section list, main content on the right.
         Previously the Settings sub-tabs sat as a horizontal row at the
         top of the panel; moving them to a sidebar matches the Pages
         view's rhythm and gives the settings panels more vertical
         breathing room. -->
    <div v-if="isSettingsView" class="web__body web__body--settings">
      <aside class="pages-nav" aria-label="Settings">
        <div class="pages-nav__head">
          <span class="pages-nav__label">Settings</span>
        </div>
        <ul class="pages-nav__list">
          <li
            v-for="slug in SETTINGS_SLUGS"
            :key="slug"
            class="pages-nav__row"
            :class="{ 'pages-nav__row--active': currentSection === slug }"
          >
            <button
              type="button"
              class="pages-nav__item"
              @click="switchSection(slug)"
            >
              <span class="pages-nav__item-name">{{ SETTINGS_LABELS[slug] }}</span>
              <span v-if="currentSection === slug" class="pages-nav__item-dot" aria-hidden="true" />
            </button>
          </li>
        </ul>
      </aside>

      <section class="web__settings-main">
        <WebsiteSettingsPanel v-if="currentSettings" :section="currentSettings" />
      </section>
    </div>

    <div v-else class="web__body" :class="{ 'web__body--compact': livePreviewOn }">
      <!-- Pages sidebar — reads from the store so custom pages appear
           the moment they're created. System pages get a lock badge on
           the slug; custom pages get a hover menu (Rename · Delete). -->
      <aside v-if="!livePreviewOn" class="pages-nav" aria-label="Pages">
        <div class="pages-nav__head">
          <span class="pages-nav__label">Pages</span>
        </div>
        <ul v-if="pagesStore.loading && sidebarPages.length === 0" class="pages-nav__list" aria-busy="true" aria-label="Loading pages">
          <li v-for="n in 6" :key="`skel-${n}`" class="pages-nav__row pages-nav__row--skel">
            <Skeleton :width="`${70 - n * 6}%`" />
          </li>
        </ul>
        <ul v-else class="pages-nav__list">
          <li
            v-for="p in sidebarPages"
            :key="p.slug"
            class="pages-nav__row"
            :class="{ 'pages-nav__row--active': currentSection === p.slug }"
          >
            <button
              type="button"
              class="pages-nav__item"
              @click="switchSection(p.slug)"
            >
              <span class="pages-nav__item-name">{{ p.title }}</span>
              <span v-if="p.is_system" class="pages-nav__lock" aria-hidden="true" title="System page — slug is locked">
                <svg width="10" height="10" viewBox="0 0 10 10" fill="none"><path d="M3 4.5V3.2a2 2 0 0 1 4 0v1.3" stroke="currentColor" stroke-width="1.2"/><rect x="2" y="4.5" width="6" height="4" rx="1" stroke="currentColor" stroke-width="1.2"/></svg>
              </span>
              <span v-if="!p.is_published" class="pages-nav__draft" aria-label="Draft only">Draft</span>
              <span v-if="currentSection === p.slug" class="pages-nav__item-dot" aria-hidden="true" />
            </button>
            <button
              v-if="!p.is_system"
              type="button"
              class="pages-nav__menu"
              :aria-expanded="openMenuSlug === p.slug"
              aria-label="Page actions"
              @click.stop="openMenuSlug = openMenuSlug === p.slug ? null : p.slug"
            >
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <circle cx="3" cy="7" r="1" fill="currentColor"/>
                <circle cx="7" cy="7" r="1" fill="currentColor"/>
                <circle cx="11" cy="7" r="1" fill="currentColor"/>
              </svg>
            </button>
            <div v-if="openMenuSlug === p.slug" class="pages-nav__menu-pop" @click.stop>
              <button type="button" class="pages-nav__menu-item" @click="openRename(p)">Rename…</button>
              <button type="button" class="pages-nav__menu-item pages-nav__menu-item--danger" @click="openDelete(p)">Delete…</button>
            </div>
          </li>
        </ul>
        <button
          type="button"
          class="pages-nav__add"
          @click="openNewPage"
        >+ New page</button>
      </aside>

      <!-- Live preview — swaps in for the block-list when the admin
           toggles it. Shopify-style: inspector on the right stays
           visible so the admin can edit while the preview updates. -->
      <PreviewPane
        v-if="livePreviewOn"
        class="preview-slot"
        :blocks="(state.blocks as unknown as Block[])"
        :selected-block-id="selectedId"
        @select="(id) => (selectedId = id)"
      />

      <!-- Block list -->
      <section v-else class="list">
        <!-- Per-page SEO — always visible at the top of the block editor.
             Skeleton stand-in while the page fetch is in flight so the
             card doesn't flash empty + jump the block list down when the
             two fields hydrate. -->
        <div
          v-if="loading && state.blocks.length === 0"
          class="seo-card seo-card--skel"
          aria-busy="true"
          aria-label="Loading SEO fields"
        >
          <div class="seo-card__head">
            <Skeleton width="30px" height="18px" radius="sm" />
            <Skeleton width="170px" height="14px" />
            <Skeleton width="40%" height="12px" />
          </div>
          <div class="seo-card__body seo-card__body--skel">
            <div class="seo-field">
              <Skeleton width="80px" height="11px" />
              <Skeleton width="100%" height="38px" radius="sm" />
            </div>
            <div class="seo-field">
              <Skeleton width="120px" height="11px" />
              <Skeleton width="100%" height="64px" radius="sm" />
            </div>
          </div>
        </div>
        <details v-else class="seo-card" open>
          <summary class="seo-card__head">
            <span class="seo-card__label">SEO</span>
            <span class="seo-card__title">Meta title &amp; description</span>
            <span class="seo-card__hint">Blank fields fall back to the site default and then to the club name.</span>
            <svg class="seo-card__chev" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M3.5 5.5L7 9L10.5 5.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </summary>
          <div class="seo-card__body">
            <label class="seo-field">
              <span class="seo-field__label">Meta title</span>
              <input
                v-model="state.meta.title"
                type="text"
                :maxlength="META_TITLE_MAX + 20"
                :placeholder="`${pageLabel(currentPage)} — ${clubStore.current?.name ?? 'Your club'}`"
              />
              <span class="seo-field__counter" :class="{ 'seo-field__counter--over': metaTitleRemaining < 0 }">{{ metaTitleRemaining }}</span>
            </label>
            <label class="seo-field">
              <span class="seo-field__label">Meta description</span>
              <textarea
                v-model="state.meta.description"
                rows="2"
                :maxlength="META_DESC_MAX + 40"
                :placeholder="pageSubtitle(currentPage)"
              />
              <span class="seo-field__counter" :class="{ 'seo-field__counter--over': metaDescRemaining < 0 }">{{ metaDescRemaining }}</span>
            </label>
          </div>
        </details>

        <!-- Loading — skeleton block cards until the fetch lands. -->
        <div v-if="loading && state.blocks.length === 0" class="blocks-skel" aria-busy="true" aria-label="Loading page">
          <article v-for="n in 3" :key="`skel-${n}`" class="block block--skel">
            <div class="block__handle" />
            <div class="block__body">
              <Skeleton width="70px" />
              <Skeleton :width="`${70 - n * 8}%`" height-variant="lg" style="margin-top: 8px;" />
            </div>
          </article>
        </div>

        <div v-else-if="state.blocks.length === 0" class="empty">
          <div class="empty__title">Empty page.</div>
          <div class="empty__hint">Pick your first block to get started.</div>
          <button type="button" class="btn btn--primary" @click="paletteOpen = { after: null }">+ Add block</button>
        </div>

        <template v-for="(block, i) in state.blocks" :key="block.id">
          <!-- Insert-here slot above every block -->
          <div class="inserter" :class="{ 'inserter--open': paletteOpen?.after === (state.blocks[i - 1]?.id ?? null) && i === 0 }">
            <button v-if="i === 0" type="button" class="inserter__btn" @click="paletteOpen = { after: null }">+ Add block</button>
          </div>

          <!-- Block card -->
          <article
            class="block"
            :class="{
              'block--selected': selectedId === block.id,
              'block--ai': block.type === 'customAi',
            }"
            @click="selectedId = block.id"
          >
            <div class="block__handle">
              <button type="button" class="block__arrow" :disabled="i === 0" @click.stop="moveBlock(block.id, -1)" aria-label="Move up">▲</button>
              <button type="button" class="block__arrow" :disabled="i === state.blocks.length - 1" @click.stop="moveBlock(block.id, 1)" aria-label="Move down">▼</button>
            </div>
            <div class="block__body">
              <div class="block__type">{{ BLOCK_LABEL[block.type] }}</div>
              <div class="block__summary">{{ blockSummary(block) }}</div>
            </div>
            <button
              type="button"
              class="block__duplicate"
              title="Duplicate block"
              aria-label="Duplicate block"
              @click.stop="duplicateBlock(block.id)"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect x="3" y="3" width="8" height="8" rx="1.2" stroke="currentColor" stroke-width="1.4" />
                <rect x="6" y="6" width="8" height="8" rx="1.2" stroke="currentColor" stroke-width="1.4" fill="#fff" />
              </svg>
            </button>
            <button type="button" class="block__delete" @click.stop="requestDeleteBlock(block.id)" aria-label="Delete">×</button>
          </article>

          <!-- Insert-here slot below every block -->
          <div class="inserter">
            <button type="button" class="inserter__btn" @click="paletteOpen = { after: block.id }">+ Add block</button>
          </div>
        </template>
      </section>

      <BlockPaletteDialog
        :open="paletteOpen !== null"
        :items="paletteFor(currentPage)"
        :plan="currentPlan"
        :club-addons="currentAddons"
        @close="paletteOpen = null"
        @select="(t) => addBlock(t, paletteOpen?.after ?? null)"
        @upsell="onBlockUpsell"
      />

      <!-- Brief 106 — Edit join form modal. Scoped to the Join form
           block; mounted at the editor root so it overlays the whole
           page (the right-rail is only ~340px wide, not enough for the
           split layout). -->
      <JoinFormEditorModal
        :open="joinFormEditorOpen"
        :club-id="currentClubId"
        @close="joinFormEditorOpen = false"
      />

      <!-- Custom · AI block editor — opens from the right-rail inspector
           when a customAi block is selected. Lives at the editor root so
           the modal's width/preview isn't constrained by the ~340px rail. -->
      <CustomAiBlockModal
        v-if="customAiEditingBlock"
        :open="customAiModalBlockId !== null"
        :block-id="customAiEditingBlock.id"
        :club-id="currentClubId"
        :page-slug="currentPage"
        :value="(customAiEditingBlock.props as CustomAiProps)"
        :brand="customAiBrand"
        :nearby-blocks="customAiNearby"
        @close="closeCustomAiModal"
        @save="saveCustomAi"
      />

      <!-- Inspector -->
      <aside class="inspector">
        <!-- Loading — fires while the page fetch is in flight and nothing
             is selected yet (post-fetch, `selectedId` snaps to the first
             block). Gating on `loading && !selectedBlock` keeps the real
             "Nothing selected" empty state intact once data lands. -->
        <template v-if="loading && !selectedBlock">
          <div class="inspector__skel" aria-busy="true" aria-label="Loading inspector">
            <div class="inspector__head">
              <div class="inspector__head-text">
                <Skeleton width="54px" height="10px" />
                <Skeleton width="60%" height="18px" style="margin-top: 6px;" />
              </div>
              <Skeleton width="70px" height="28px" radius="sm" />
            </div>
            <div v-for="n in 4" :key="`insp-skel-${n}`" class="inspector__skel-field">
              <Skeleton :width="`${40 + n * 6}%`" height="11px" />
              <Skeleton width="100%" height="38px" radius="sm" style="margin-top: 6px;" />
            </div>
          </div>
        </template>
        <div v-else-if="!selectedBlock" class="inspector__empty">
          <div class="inspector__empty-title">Nothing selected</div>
          <div class="inspector__empty-hint">Click a block on the left to edit its content.</div>
        </div>

        <template v-else>
          <div class="inspector__head">
            <div class="inspector__head-text">
              <div class="inspector__label">Editing</div>
              <div class="inspector__title">{{ BLOCK_LABEL[selectedBlock.type] }}</div>
            </div>
            <button
              type="button"
              class="inspector__reset"
              @click="resetBlock(selectedBlock.id)"
              title="Reset this block to the template defaults"
            >
              ↺ Reset
            </button>
          </div>

          <!-- Hero -->
          <template v-if="selectedBlock.type === 'hero'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as HeroProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock!.props as HeroProps).eyebrow" type="text" placeholder="Est. 1953 · Hutt Valley" />
              <span class="field__hint">Small label above the heading. Mono, uppercase.</span>
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock!.props as HeroProps).heading" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock!.props as HeroProps).headingSize">
                <option :value="undefined">Default (medium)</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
              <span class="field__hint">Scales down smoothly on tablet &amp; mobile.</span>
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock!.props as HeroProps).description" rows="3" placeholder="A paragraph under the heading." />
            </label>
            <div class="field">
              <ImagePicker
                v-model="(selectedBlock!.props as HeroProps).imageUrl"
                :image-id="(selectedBlock!.props as HeroProps).imageId ?? null"
                @update:image-id="(v) => (selectedBlock!.props as HeroProps).imageId = v"
                :page-slug="currentPage"
                :block-id="selectedBlock!.id"
                label="Media image (optional)"
                aspect="1 / 1"
                hint="Fills the right side. Leave empty for a gradient."
              />
            </div>
            <label class="field">
              <span class="field__label">Media eyebrow chip</span>
              <input v-model="(selectedBlock!.props as HeroProps).mediaCaption" type="text" placeholder="GREEN A · FRIDAY TWILIGHT" />
              <span class="field__hint">Dark-blur pill floated top-left of the media card. Leave empty to hide.</span>
            </label>
            <label class="field">
              <span class="field__label">Media badge</span>
              <input v-model="(selectedBlock!.props as HeroProps).cardBadge" type="text" placeholder="NEW · SPRING SEASON" />
              <span class="field__hint">Bright white pill floated top-right of the media card. Great for seasonal callouts.</span>
            </label>
            <label class="field">
              <span class="field__label">Media tone (no image)</span>
              <select v-model="(selectedBlock!.props as HeroProps).cardTone">
                <option :value="undefined">Sky (default)</option>
                <option value="sky">Sky</option>
                <option value="tangerine">Tangerine</option>
                <option value="mint">Mint</option>
                <option value="accent">Accent (brand)</option>
                <option value="violet">Violet</option>
                <option value="ink">Ink</option>
              </select>
              <span class="field__hint">Ignored when a media image is set.</span>
            </label>
            <div class="field__group">
              <div class="field__group-title">Testimonial overlay (optional)</div>
              <label class="field">
                <span class="field__label">Quote</span>
                <textarea
                  :value="(selectedBlock!.props as HeroProps).testimonial?.quote ?? ''"
                  @input="e => (selectedBlock!.props as HeroProps).testimonial = { ...((selectedBlock!.props as HeroProps).testimonial ?? { authorName: '' }), quote: (e.target as HTMLTextAreaElement).value }"
                  rows="3"
                  placeholder="Short quote from a member or hirer"
                />
                <span class="field__hint">Rendered as a dark-blur card in the bottom-right of the media panel. Leave empty to hide.</span>
              </label>
              <label class="field">
                <span class="field__label">Author name</span>
                <input
                  :value="(selectedBlock!.props as HeroProps).testimonial?.authorName ?? ''"
                  @input="e => (selectedBlock!.props as HeroProps).testimonial = { ...((selectedBlock!.props as HeroProps).testimonial ?? { quote: '' }), authorName: (e.target as HTMLInputElement).value }"
                  type="text" placeholder="Marcus T."
                />
              </label>
              <label class="field">
                <span class="field__label">Author role</span>
                <input
                  :value="(selectedBlock!.props as HeroProps).testimonial?.authorRole ?? ''"
                  @input="e => (selectedBlock!.props as HeroProps).testimonial = { ...((selectedBlock!.props as HeroProps).testimonial ?? { quote: '', authorName: '' }), authorRole: (e.target as HTMLInputElement).value }"
                  type="text" placeholder="MEMBER · JOINED MAY 2026"
                />
              </label>
              <label class="field">
                <span class="field__label">Initials (fallback)</span>
                <input
                  :value="(selectedBlock!.props as HeroProps).testimonial?.authorInitials ?? ''"
                  @input="e => (selectedBlock!.props as HeroProps).testimonial = { ...((selectedBlock!.props as HeroProps).testimonial ?? { quote: '', authorName: '' }), authorInitials: (e.target as HTMLInputElement).value }"
                  type="text" placeholder="MT"
                />
                <span class="field__hint">Auto-derived from the name when empty.</span>
              </label>
            </div>
            <div class="field__group">
              <div class="field__group-title">
                Stats ({{ (selectedBlock!.props as HeroProps).stats?.length ?? 0 }})
              </div>
              <p class="field__hint" style="margin: -4px 0 10px">
                Short figures shown under the heading — e.g. "142 members", "4 events this week". Value on the left, label on the right.
              </p>
              <div
                v-for="(s, si) in ((selectedBlock.props as HeroProps).stats ?? [])"
                :key="si"
                class="gallery-item"
              >
                <div class="gallery-item__row">
                  <input v-model="s.value" placeholder="Value (e.g. 142)" type="text" class="gallery-item__alt" style="flex: 1;" />
                  <input v-model="s.label" placeholder="Label (e.g. Members)" type="text" class="gallery-item__alt" style="flex: 2;" />
                </div>
                <button
                  type="button"
                  class="gallery-item__remove"
                  @click="((selectedBlock!.props as HeroProps).stats ??= []).splice(si, 1)"
                >Remove</button>
              </div>
              <button
                type="button"
                class="gallery-add"
                @click="((selectedBlock!.props as HeroProps).stats ??= []).push({ value: '', label: '' })"
              >+ Add stat</button>
            </div>
            <div class="field__group">
              <div class="field__group-title">Primary CTA</div>
              <label class="field">
                <span class="field__label">Label</span>
                <input :value="(selectedBlock!.props as HeroProps).primaryCta?.label ?? ''"
                       @input="e => (selectedBlock!.props as HeroProps).primaryCta = { label: (e.target as HTMLInputElement).value, href: (selectedBlock!.props as HeroProps).primaryCta?.href ?? '' }"
                       type="text" />
              </label>
              <label class="field">
                <span class="field__label">Link</span>
                <input :value="(selectedBlock!.props as HeroProps).primaryCta?.href ?? ''"
                       @input="e => (selectedBlock!.props as HeroProps).primaryCta = { label: (selectedBlock!.props as HeroProps).primaryCta?.label ?? '', href: (e.target as HTMLInputElement).value }"
                       type="text" placeholder="/membership" />
              </label>
            </div>
            <div class="field__group">
              <div class="field__group-title">Secondary CTA</div>
              <label class="field">
                <span class="field__label">Label</span>
                <input :value="(selectedBlock!.props as HeroProps).secondaryCta?.label ?? ''"
                       @input="e => (selectedBlock!.props as HeroProps).secondaryCta = { label: (e.target as HTMLInputElement).value, href: (selectedBlock!.props as HeroProps).secondaryCta?.href ?? '' }"
                       type="text" />
              </label>
              <label class="field">
                <span class="field__label">Link</span>
                <input :value="(selectedBlock!.props as HeroProps).secondaryCta?.href ?? ''"
                       @input="e => (selectedBlock!.props as HeroProps).secondaryCta = { label: (selectedBlock!.props as HeroProps).secondaryCta?.label ?? '', href: (e.target as HTMLInputElement).value }"
                       type="text" placeholder="/events" />
              </label>
            </div>
          </template>

          <!-- Rich text -->
          <template v-else-if="selectedBlock.type === 'richText'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as RichTextProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">HTML</span>
              <textarea v-model="(selectedBlock.props as RichTextProps).html" rows="8" class="field__mono" />
              <span class="field__hint">Rich text editor coming — for now, paste HTML. Basic tags only.</span>
            </label>
          </template>

          <!-- Event list — "What's on" card strip -->
          <template v-else-if="selectedBlock.type === 'eventList'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as EventListProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as EventListProps).eyebrow" type="text" placeholder="Leave blank for auto This month · MONTH YYYY" />
              <span class="field__hint">Overrides the auto-generated month label above the heading.</span>
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as EventListProps).heading" type="text" placeholder="What's on the greens." />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as EventListProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as EventListProps).description" rows="3" placeholder="Leave blank for auto — 'Twelve events on the schedule.'" />
              <span class="field__hint">Falls back to an auto-count line when blank.</span>
            </label>
            <label class="field">
              <span class="field__label">Limit (max cards shown)</span>
              <input v-model.number="(selectedBlock.props as EventListProps).limit" type="number" min="1" max="12" />
              <span class="field__hint">4 fits a single row cleanly on desktop.</span>
            </label>
            <div class="field__group">
              <div class="field__group-title">CTA</div>
              <label class="field">
                <span class="field__label">Label</span>
                <input v-model="(selectedBlock.props as EventListProps).ctaLabel" type="text" placeholder="See the full calendar" />
                <span class="field__hint">Leave blank to hide the button entirely.</span>
              </label>
              <label class="field">
                <span class="field__label">Link</span>
                <input v-model="(selectedBlock.props as EventListProps).ctaHref" type="text" placeholder="/events" />
              </label>
            </div>
            <label class="switch-row">
              <div>
                <div class="switch-row__label">Filter chips</div>
                <div class="switch-row__hint">Show the All / Tournament / Pennant / … chip row above the cards.</div>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': (selectedBlock.props as EventListProps).showTypeChips !== false }"
                @click="(selectedBlock.props as EventListProps).showTypeChips = !((selectedBlock.props as EventListProps).showTypeChips !== false)"
              ><span class="switch__knob" /></button>
            </label>
            <label class="switch-row">
              <div>
                <div class="switch-row__label">Upcoming only</div>
                <div class="switch-row__hint">Hide past events even if the calendar has them.</div>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': (selectedBlock.props as EventListProps).upcomingOnly !== false }"
                @click="(selectedBlock.props as EventListProps).upcomingOnly = !(selectedBlock.props as EventListProps).upcomingOnly"
              ><span class="switch__knob" /></button>
            </label>
          </template>

          <!-- Events calendar (Paper: "What's on the greens") -->
          <template v-else-if="selectedBlock.type === 'eventsCalendar'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as EventsCalendarProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as EventsCalendarProps).eyebrow" type="text" placeholder="Leave blank for auto Month · Week N" />
              <span class="field__hint">Overrides the auto-generated month + ISO week line.</span>
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as EventsCalendarProps).heading" type="text" placeholder="What's on the greens." />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as EventsCalendarProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as EventsCalendarProps).description" rows="3" placeholder="One line of context above the calendar." />
            </label>
            <label class="field">
              <span class="field__label">Highlights to show</span>
              <input v-model.number="(selectedBlock.props as EventsCalendarProps).highlightsCount" type="number" min="0" max="8" />
              <span class="field__hint">Right-column card count. 4 fits without scrolling.</span>
            </label>
            <label class="switch-row">
              <div>
                <div class="switch-row__label">"Add to my calendar" button</div>
                <div class="switch-row__hint">Links to the club's .ics feed (brief 33) so members can subscribe.</div>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': (selectedBlock.props as EventsCalendarProps).showIcalExport !== false }"
                @click="(selectedBlock.props as EventsCalendarProps).showIcalExport = !((selectedBlock.props as EventsCalendarProps).showIcalExport !== false)"
              ><span class="switch__knob" /></button>
            </label>
          </template>

          <!-- Honour board -->
          <template v-else-if="selectedBlock.type === 'honourBoard'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as HonourBoardProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as HonourBoardProps).eyebrow" type="text" placeholder="Honour board · Since 1953" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as HonourBoardProps).heading" type="text" placeholder="Champions." />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as HonourBoardProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as HonourBoardProps).description" rows="3" placeholder="One or two lines of context above the champion." />
            </label>
            <label class="field">
              <span class="field__label">Category slug</span>
              <input v-model="(selectedBlock.props as HonourBoardProps).categorySlug" type="text" placeholder="champion-of-champions" />
              <span class="field__hint">Which honour-board category to feature. Leave blank to pull from all.</span>
            </label>
            <label class="field">
              <span class="field__label">Recent winners to show</span>
              <input v-model.number="(selectedBlock.props as HonourBoardProps).yearsToShow" type="number" min="1" max="12" />
              <span class="field__hint">Sits below the reigning champion feature card.</span>
            </label>
            <div class="field__group">
              <div class="field__group-title">CTA</div>
              <label class="field">
                <span class="field__label">Label</span>
                <input v-model="(selectedBlock.props as HonourBoardProps).ctaLabel" type="text" placeholder="See the whole honour board" />
              </label>
              <label class="field">
                <span class="field__label">Link</span>
                <input v-model="(selectedBlock.props as HonourBoardProps).ctaHref" type="text" placeholder="/honour-board" />
              </label>
            </div>
          </template>

          <!-- Honour board — full searchable page (brief 31) -->
          <template v-else-if="selectedBlock.type === 'honourBoardSearch'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as HonourBoardSearchProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as HonourBoardSearchProps).eyebrow" type="text" placeholder="Leave blank for auto-count · year range" />
              <span class="field__hint">Overrides the auto-generated "N categories · YYYY–YYYY" line.</span>
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as HonourBoardSearchProps).heading" type="text" placeholder="The honour board." />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as HonourBoardSearchProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as HonourBoardSearchProps).description" rows="3" placeholder="One line of context above the search." />
            </label>
            <label class="field">
              <span class="field__label">Page size</span>
              <input v-model.number="(selectedBlock.props as HonourBoardSearchProps).pageSize" type="number" min="10" max="100" step="10" />
              <span class="field__hint">Rows per "Load older" page. 50 is a sensible default.</span>
            </label>
          </template>

          <template v-else-if="selectedBlock.type === 'tournamentSearch'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as TournamentSearchProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as TournamentSearchProps).eyebrow" type="text" placeholder="Leave blank for auto — 'Tournaments · N listed'" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as TournamentSearchProps).heading" type="text" placeholder="Find your next comp." />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as TournamentSearchProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as TournamentSearchProps).description" rows="3" placeholder="One line above the search." />
            </label>
            <label class="field">
              <span class="field__label">Scope</span>
              <select v-model="(selectedBlock.props as TournamentSearchProps).scope">
                <option value="club">Our club only</option>
                <option value="network">Whole Torny network</option>
              </select>
              <span class="field__hint">"Club" filters to this site's tournaments. "Network" lists every open comp on Torny.</span>
            </label>
            <label class="field">
              <span class="field__label">Rows per page</span>
              <input v-model.number="(selectedBlock.props as TournamentSearchProps).pageSize" type="number" min="6" max="50" step="6" />
            </label>
            <div class="field">
              <span class="field__label">Show controls</span>
              <div class="toggle-row">
                <button
                  type="button"
                  class="toggle-btn"
                  :class="{ 'is-on': (selectedBlock.props as TournamentSearchProps).showSearch !== false }"
                  @click="(selectedBlock.props as TournamentSearchProps).showSearch = !((selectedBlock.props as TournamentSearchProps).showSearch !== false)"
                >Search input</button>
                <button
                  type="button"
                  class="toggle-btn"
                  :class="{ 'is-on': (selectedBlock.props as TournamentSearchProps).showFilterChips !== false }"
                  @click="(selectedBlock.props as TournamentSearchProps).showFilterChips = !((selectedBlock.props as TournamentSearchProps).showFilterChips !== false)"
                >Filter rail</button>
                <button
                  type="button"
                  class="toggle-btn"
                  :class="{ 'is-on': (selectedBlock.props as TournamentSearchProps).openOnly === true }"
                  @click="(selectedBlock.props as TournamentSearchProps).openOnly = !(selectedBlock.props as TournamentSearchProps).openOnly"
                >Open only</button>
              </div>
            </div>
          </template>

          <template v-else-if="selectedBlock.type === 'upcomingTournamentsList'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as UpcomingTournamentsListProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as UpcomingTournamentsListProps).eyebrow" type="text" placeholder="Leave blank for auto — 'N upcoming · Taking entries'" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as UpcomingTournamentsListProps).heading" type="text" placeholder="Grab your spot." />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as UpcomingTournamentsListProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as UpcomingTournamentsListProps).description" rows="2" placeholder="One line above the list." />
            </label>
            <label class="field">
              <span class="field__label">How many to show</span>
              <input v-model.number="(selectedBlock.props as UpcomingTournamentsListProps).limit" type="number" min="1" max="8" />
            </label>
            <label class="field">
              <span class="field__label">Scope</span>
              <select v-model="(selectedBlock.props as UpcomingTournamentsListProps).scope">
                <option value="club">Our club only</option>
                <option value="network">Whole Torny network</option>
              </select>
            </label>
            <div class="field-row">
              <label class="field">
                <span class="field__label">CTA label</span>
                <input v-model="(selectedBlock.props as UpcomingTournamentsListProps).ctaLabel" type="text" placeholder="View all tournaments" />
              </label>
              <label class="field">
                <span class="field__label">CTA href</span>
                <input v-model="(selectedBlock.props as UpcomingTournamentsListProps).ctaHref" type="text" placeholder="/tournaments" />
              </label>
            </div>
          </template>

          <template v-else-if="selectedBlock.type === 'upcomingTournamentHero'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as UpcomingTournamentHeroProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Tournament slug <span class="field__opt">optional</span></span>
              <input v-model="(selectedBlock.props as UpcomingTournamentHeroProps).tournamentSlug" type="text" placeholder="Auto-picks your next closing comp — or paste a slug to pin one" />
              <span class="field__hint">Leave blank to always feature the tournament closing entries next.</span>
            </label>
            <label class="field">
              <span class="field__label">Description override</span>
              <textarea v-model="(selectedBlock.props as UpcomingTournamentHeroProps).description" rows="3" placeholder="Otherwise uses the tournament's own subtitle or description." />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as UpcomingTournamentHeroProps).headingSize">
                <option :value="undefined">Default (large)</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
              <span class="field__hint">Scales down smoothly on tablet &amp; mobile.</span>
            </label>
            <div class="field-row">
              <label class="field">
                <span class="field__label">Primary CTA</span>
                <input v-model="(selectedBlock.props as UpcomingTournamentHeroProps).primaryLabel" type="text" placeholder="Enter a team" />
              </label>
              <label class="field">
                <span class="field__label">Secondary CTA</span>
                <input v-model="(selectedBlock.props as UpcomingTournamentHeroProps).secondaryLabel" type="text" placeholder="Full details" />
              </label>
            </div>
          </template>

          <!-- Members — meet the club (brief 35) -->
          <template v-else-if="selectedBlock.type === 'membersSearch'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as MembersSearchProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as MembersSearchProps).eyebrow" type="text" placeholder="e.g. OUR TEAM" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as MembersSearchProps).heading" type="text" placeholder="Meet the club" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as MembersSearchProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as MembersSearchProps).description" rows="3" placeholder="One line about the people behind the club." />
            </label>
            <div class="field__group">
              <div class="field__group-title">Positions to show</div>
              <p class="field__hint" style="margin: 4px 0 8px;">Leave all off to show every position. Pick a subset to curate — e.g. just Staff for a "Meet the staff" block.</p>
              <div class="chip-picker">
                <template v-for="p in (['board','staff','committee','member'] as const)" :key="p">
                  <label class="chip-picker__item">
                    <input
                      type="checkbox"
                      :checked="((selectedBlock.props as MembersSearchProps).positions ?? []).includes(p)"
                      @change="(e) => {
                        const current = (selectedBlock!.props as MembersSearchProps).positions ?? [];
                        const checked = (e.target as HTMLInputElement).checked;
                        (selectedBlock!.props as MembersSearchProps).positions = checked
                          ? [...current, p]
                          : current.filter((x) => x !== p);
                      }"
                    />
                    <span>{{ p[0]!.toUpperCase() + p.slice(1) }}</span>
                  </label>
                </template>
              </div>
            </div>
            <label class="switch-row">
              <div>
                <div class="switch-row__label">Show filter chips</div>
                <div class="switch-row__hint">Public visitors can filter by position. Turn off for a static curated block.</div>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': (selectedBlock.props as MembersSearchProps).showFilterChips !== false }"
                @click="(selectedBlock.props as MembersSearchProps).showFilterChips = !((selectedBlock.props as MembersSearchProps).showFilterChips !== false)"
              ><span class="switch__knob" /></button>
            </label>
            <label class="switch-row">
              <div>
                <div class="switch-row__label">Show search input</div>
                <div class="switch-row__hint">Visitors can search by name or title.</div>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': (selectedBlock.props as MembersSearchProps).showSearch !== false }"
                @click="(selectedBlock.props as MembersSearchProps).showSearch = !((selectedBlock.props as MembersSearchProps).showSearch !== false)"
              ><span class="switch__knob" /></button>
            </label>
            <label class="field">
              <span class="field__label">Page size</span>
              <input v-model.number="(selectedBlock.props as MembersSearchProps).pageSize" type="number" min="4" max="100" step="4" />
              <span class="field__hint">How many cards to load per fetch. 24 fits neatly on wide screens.</span>
            </label>
          </template>

          <!-- Membership join form -->
          <template v-else-if="selectedBlock.type === 'membershipJoinForm'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as MembershipJoinFormProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <!-- Brief 106 — primary entry point into the join-form
                 structure editor (sections visibility + custom fields
                 CRUD). The right-rail stays for copy edits. -->
            <button
              type="button"
              class="block-primary-cta"
              @click="joinFormEditorOpen = true"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M11 2.5l2.5 2.5-8 8-3 .5.5-3 8-8z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
              </svg>
              Edit sections &amp; fields
            </button>

            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as MembershipJoinFormProps).eyebrow" type="text" placeholder="e.g. MEMBERSHIP · 2026 SEASON" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as MembershipJoinFormProps).heading" type="text" placeholder="Join the club." />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as MembershipJoinFormProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as MembershipJoinFormProps).description" rows="3" placeholder="Reassuring copy under the hero." />
            </label>
            <label class="field">
              <span class="field__label">Terms &amp; conditions URL</span>
              <input v-model="(selectedBlock.props as MembershipJoinFormProps).termsHref" type="text" placeholder="/legal/code-of-conduct" />
              <span class="field__hint">Empty = the copy renders without a link.</span>
            </label>
            <label class="field">
              <span class="field__label">Privacy policy URL</span>
              <input v-model="(selectedBlock.props as MembershipJoinFormProps).privacyHref" type="text" placeholder="/legal/privacy" />
            </label>
            <label class="field">
              <span class="field__label">Success redirect URL</span>
              <input v-model="(selectedBlock.props as MembershipJoinFormProps).successHref" type="text" placeholder="/join/thanks (leave empty for inline confirmation)" />
              <span class="field__hint">If empty, the applicant sees an inline success message with the copy below.</span>
            </label>
            <label class="field">
              <span class="field__label">Success headline (inline)</span>
              <input v-model="(selectedBlock.props as MembershipJoinFormProps).successHeadline" type="text" placeholder="Application received." />
            </label>
            <!-- Brief 105 — custom facets are configured in Settings →
                 Custom fields. They render automatically on the public
                 join form; no per-block opt-in needed. -->
            <div class="block-hint">
              <strong>Custom fields</strong> for the join form live in
              <RouterLink :to="{ name: 'settings', params: { section: 'custom-fields' } }" class="block-hint__link">Settings → Custom fields</RouterLink>.
              Active fields render under “Additional questions” on the public form.
            </div>
          </template>

          <!-- Contact form -->
          <template v-else-if="selectedBlock.type === 'contactForm'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as ContactFormProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as ContactFormProps).eyebrow" type="text" placeholder="CONTACT" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as ContactFormProps).heading" type="text" placeholder="Say hi." />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as ContactFormProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as ContactFormProps).description" rows="3" placeholder="Reassuring copy under the hero." />
            </label>
            <label class="field">
              <span class="field__label">Form card heading</span>
              <input v-model="(selectedBlock.props as ContactFormProps).formHeading" type="text" placeholder="Send us a note." />
            </label>
            <label class="field">
              <span class="field__label">Form card hint</span>
              <input v-model="(selectedBlock.props as ContactFormProps).formHint" type="text" placeholder="Usually back within a day." />
            </label>
            <label class="field">
              <span class="field__label">Submit button label</span>
              <input v-model="(selectedBlock.props as ContactFormProps).submitLabel" type="text" placeholder="Send message" />
            </label>
            <label class="field">
              <span class="field__label">Success message</span>
              <textarea v-model="(selectedBlock.props as ContactFormProps).successMessage" rows="2" placeholder="Thanks — we'll be in touch." />
            </label>
            <label class="field">
              <span class="field__label">Privacy policy URL</span>
              <input v-model="(selectedBlock.props as ContactFormProps).privacyHref" type="text" placeholder="/legal/privacy" />
              <span class="field__hint">Empty = the consent line renders without a link.</span>
            </label>
            <label class="field">
              <span class="field__label">Message max length</span>
              <input v-model.number="(selectedBlock.props as ContactFormProps).messageMaxLength" type="number" min="0" max="5000" step="50" />
              <span class="field__hint">0 = no character counter shown.</span>
            </label>
            <label class="switch-row">
              <div>
                <div class="switch-row__label">Show contact rail</div>
                <div class="switch-row__hint">Reach us / Find us / Hours cards on the left. Off = full-width form only.</div>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': (selectedBlock.props as ContactFormProps).showContactRail !== false }"
                @click="(selectedBlock.props as ContactFormProps).showContactRail = !((selectedBlock.props as ContactFormProps).showContactRail !== false)"
              ><span class="switch__knob" /></button>
            </label>
            <label class="switch-row">
              <div>
                <div class="switch-row__label">Show hours card</div>
                <div class="switch-row__hint">Uses your Settings → Opening hours data.</div>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': (selectedBlock.props as ContactFormProps).showHours !== false }"
                @click="(selectedBlock.props as ContactFormProps).showHours = !((selectedBlock.props as ContactFormProps).showHours !== false)"
              ><span class="switch__knob" /></button>
            </label>
          </template>

          <!-- Membership CTA -->
          <template v-else-if="selectedBlock.type === 'membershipCta'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as MembershipCtaProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as MembershipCtaProps).heading" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as MembershipCtaProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Body</span>
              <textarea v-model="(selectedBlock.props as MembershipCtaProps).body" rows="3" />
            </label>
            <label class="field">
              <span class="field__label">Button label</span>
              <input v-model="(selectedBlock.props as MembershipCtaProps).ctaLabel" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Button link</span>
              <input v-model="(selectedBlock.props as MembershipCtaProps).ctaHref" type="text" placeholder="/membership" />
            </label>
          </template>

          <!-- CTA banner -->
          <template v-else-if="selectedBlock.type === 'ctaBanner'">
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as CtaBannerProps).heading" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as CtaBannerProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Body (optional)</span>
              <textarea v-model="(selectedBlock.props as CtaBannerProps).body" rows="2" />
            </label>
            <label class="field">
              <span class="field__label">Button label</span>
              <input v-model="(selectedBlock.props as CtaBannerProps).ctaLabel" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Button link</span>
              <input v-model="(selectedBlock.props as CtaBannerProps).ctaHref" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as CtaBannerProps).tone">
                <option value="accent">Accent</option>
                <option value="ink">Ink (dark)</option>
                <option value="surface">Surface (light)</option>
              </select>
            </label>
          </template>

          <!-- Gallery -->
          <template v-else-if="selectedBlock.type === 'gallery'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as GalleryProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as GalleryProps).eyebrow" type="text" placeholder="AROUND THE GREENS · THIS SEASON" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as GalleryProps).heading" type="text" placeholder="Some Fridays we photograph." />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as GalleryProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Link label</span>
              <input v-model="(selectedBlock.props as GalleryProps).ctaLabel" type="text" placeholder="Open full gallery" />
              <span class="field__hint">Leave blank to hide.</span>
            </label>
            <label class="field">
              <span class="field__label">Link URL</span>
              <input v-model="(selectedBlock.props as GalleryProps).ctaHref" type="text" placeholder="/gallery" />
            </label>
            <div class="field">
              <span class="field__label">Images ({{ (selectedBlock.props as GalleryProps).images.length }})</span>
              <div v-for="(img, ii) in (selectedBlock.props as GalleryProps).images" :key="ii" class="gallery-item">
                <ImagePicker v-model="img.url" content-type="gallery" aspect="4 / 3" />
                <input v-model="img.alt" placeholder="Alt text (for screen readers)" type="text" class="gallery-item__alt" />
                <input v-model="img.caption" placeholder="Caption pill — e.g. WEEK 6 · TWILIGHT ROLL-UP" type="text" class="gallery-item__alt" />
                <div class="gallery-item__row">
                  <label class="chip-picker__item">
                    <input type="checkbox" v-model="img.wide" />
                    <span>Wide (2 cols)</span>
                  </label>
                  <label class="chip-picker__item">
                    <input type="checkbox" v-model="img.tall" />
                    <span>Tall (2 rows)</span>
                  </label>
                </div>
                <button type="button" class="gallery-item__remove" @click="(selectedBlock!.props as GalleryProps).images.splice(ii, 1)">Remove</button>
              </div>
              <button type="button" class="gallery-add" @click="(selectedBlock!.props as GalleryProps).images.push({ url: '', alt: '', caption: '' })">+ Add image</button>
            </div>
          </template>

          <!-- Bistro menu -->
          <template v-else-if="selectedBlock.type === 'bistroMenu'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as BistroMenuProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as BistroMenuProps).eyebrow" type="text" placeholder="BISTRO · OPEN WED–SUN" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as BistroMenuProps).heading" type="text" placeholder="From the kitchen." />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as BistroMenuProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as BistroMenuProps).description" rows="3" placeholder="Share platters, pub classics, and a rotating chef's board." />
            </label>

            <label class="field">
              <span class="field__label">Booking button label</span>
              <input v-model="(selectedBlock.props as BistroMenuProps).bookingLabel" type="text" placeholder="Book a table" />
              <span class="field__hint">Leave blank (either label or URL) to hide the button.</span>
            </label>
            <label class="field">
              <span class="field__label">Booking URL</span>
              <input v-model="(selectedBlock.props as BistroMenuProps).bookingHref" type="text" placeholder="/contact" />
            </label>

            <div class="field">
              <span class="field__label">Menus ({{ (selectedBlock.props as BistroMenuProps).menus.length }})</span>
              <span class="field__hint">Drag a PDF in or click to upload. File size auto-fills from the upload; page count is the only label you type.</span>
              <div v-for="(menu, mi) in (selectedBlock.props as BistroMenuProps).menus" :key="mi" class="gallery-item">
                <input v-model="menu.title" type="text" placeholder="Lunch menu" class="gallery-item__alt" />
                <input v-model="menu.description" type="text" placeholder="Sandwiches, salads, sides. Served 12 – 2:30, Wed through Sun." class="gallery-item__alt" />
                <PdfPicker
                  v-model="menu.pdfUrl"
                  v-model:pdfId="menu.pdfId"
                  :page-slug="currentPage"
                  :block-id="selectedBlock!.id"
                  :title="menu.title"
                  @update:file-size="(bytes) => {
                    if (bytes === 0) { menu.fileSizeLabel = ''; return }
                    menu.fileSizeLabel = bytes < 1024 * 1024
                      ? `${Math.round(bytes / 1024)} KB`
                      : `${(bytes / (1024 * 1024)).toFixed(1)} MB`
                  }"
                />
                <div class="gallery-item__row">
                  <input v-model="menu.pageCountLabel" type="text" placeholder="2 pages" class="gallery-item__alt" />
                  <input v-model="menu.fileSizeLabel" type="text" placeholder="320 KB" class="gallery-item__alt" />
                </div>
                <input v-model="menu.updatedLabel" type="text" placeholder="Updated Nov 24" class="gallery-item__alt" />
                <button type="button" class="gallery-item__remove" @click="(selectedBlock!.props as BistroMenuProps).menus.splice(mi, 1)">Remove</button>
              </div>
              <button type="button" class="gallery-add" @click="(selectedBlock!.props as BistroMenuProps).menus.push({ title: 'New menu', description: '', pdfUrl: '', pdfId: null, pageCountLabel: '', fileSizeLabel: '', updatedLabel: '' } satisfies BistroMenuItem)">+ Add menu</button>
            </div>
          </template>

          <!-- Sponsors -->
          <template v-else-if="selectedBlock.type === 'sponsors'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as SponsorsProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as SponsorsProps).eyebrow" type="text" placeholder="SUPPORTERS · 2026" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as SponsorsProps).heading" type="text" placeholder="Thanks to our sponsors." />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as SponsorsProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as SponsorsProps).description" rows="3" placeholder="Local businesses who keep the greens open…" />
            </label>
            <label class="field">
              <span class="field__label">Link label (right of head)</span>
              <input v-model="(selectedBlock.props as SponsorsProps).ctaLabel" type="text" placeholder="Become a sponsor" />
              <span class="field__hint">Leave blank (either label or URL) to hide the link.</span>
            </label>
            <label class="field">
              <span class="field__label">Link URL</span>
              <input v-model="(selectedBlock.props as SponsorsProps).ctaHref" type="text" placeholder="/contact" />
            </label>

            <div class="field">
              <span class="field__label">Sponsors ({{ (selectedBlock.props as SponsorsProps).sponsors.length }})</span>
              <span class="field__hint">Add a logo image, business name, optional tier pill, and optional link to open in a new tab.</span>
              <div v-for="(sponsor, si) in (selectedBlock.props as SponsorsProps).sponsors" :key="si" class="gallery-item">
                <ImagePicker v-model="sponsor.logoUrl" content-type="gallery" aspect="3 / 2" />
                <input v-model="sponsor.name" type="text" placeholder="Business name (also the alt text)" class="gallery-item__alt" />
                <input v-model="sponsor.caption" type="text" placeholder="Caption — Est. 2011, Wellington…" class="gallery-item__alt" />
                <input v-model="sponsor.tier" type="text" placeholder="Tier pill — Gold, Silver, Bronze…" class="gallery-item__alt" />
                <input v-model="sponsor.href" type="text" placeholder="https://… (opens in new tab)" class="gallery-item__alt" />
                <button type="button" class="gallery-item__remove" @click="(selectedBlock!.props as SponsorsProps).sponsors.splice(si, 1)">Remove</button>
              </div>
              <button type="button" class="gallery-add" @click="(selectedBlock!.props as SponsorsProps).sponsors.push({ name: 'New sponsor', logoUrl: '', caption: '', tier: '', href: '' } satisfies SponsorItem)">+ Add sponsor</button>
            </div>
          </template>

          <!-- Reviews -->
          <template v-else-if="selectedBlock.type === 'reviews'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as ReviewsProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Layout</span>
              <select v-model="(selectedBlock.props as ReviewsProps).variant">
                <option value="full">Full — editorial header + 3-card grid</option>
                <option value="compact">Compact — strip with score panel + 2 mini cards</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as ReviewsProps).eyebrow" type="text" placeholder="MEMBER REVIEWS · 2026" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as ReviewsProps).heading" type="text" placeholder="A warm welcome. A good game." />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as ReviewsProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Description (full variant only)</span>
              <textarea v-model="(selectedBlock.props as ReviewsProps).description" rows="3" placeholder="Hundreds of members, visitors…" />
            </label>

            <label class="field">
              <span class="field__label">Average rating (0 – 5)</span>
              <input
                :value="(selectedBlock.props as ReviewsProps).averageRating ?? ''"
                type="number" min="0" max="5" step="0.1"
                placeholder="Auto — mean of reviews below"
                @input="(selectedBlock!.props as ReviewsProps).averageRating = ($event.target as HTMLInputElement).value === '' ? undefined : Number(($event.target as HTMLInputElement).value)"
              />
              <span class="field__hint">Leave blank to compute from the ratings on the list below.</span>
            </label>
            <label class="field">
              <span class="field__label">Total reviews (override)</span>
              <input
                :value="(selectedBlock.props as ReviewsProps).reviewCount ?? ''"
                type="number" min="0" step="1"
                placeholder="Auto — count of reviews below"
                @input="(selectedBlock!.props as ReviewsProps).reviewCount = ($event.target as HTMLInputElement).value === '' ? undefined : Number(($event.target as HTMLInputElement).value)"
              />
              <span class="field__hint">Set when the total includes reviews collected off-site (Google, Facebook).</span>
            </label>
            <label class="field">
              <span class="field__label">Sources line</span>
              <input v-model="(selectedBlock.props as ReviewsProps).sources" type="text" placeholder="Google · Facebook · Torny" />
            </label>

            <label class="field">
              <span class="field__label">"See all" link label</span>
              <input v-model="(selectedBlock.props as ReviewsProps).seeAllLabel" type="text" placeholder="See all 127 reviews" />
            </label>
            <label class="field">
              <span class="field__label">"See all" link URL</span>
              <input v-model="(selectedBlock.props as ReviewsProps).seeAllHref" type="text" placeholder="/reviews" />
            </label>
            <label class="field">
              <span class="field__label">"Leave a review" button label</span>
              <input v-model="(selectedBlock.props as ReviewsProps).leaveReviewLabel" type="text" placeholder="Leave a review" />
            </label>
            <label class="field">
              <span class="field__label">"Leave a review" button URL</span>
              <input v-model="(selectedBlock.props as ReviewsProps).leaveReviewHref" type="text" placeholder="/reviews/new" />
            </label>
            <label class="field">
              <span class="field__label">CTA copy (full variant only)</span>
              <input v-model="(selectedBlock.props as ReviewsProps).ctaCopy" type="text" placeholder="Played here? Share a few words." />
            </label>

            <div class="field">
              <span class="field__label">Reviews ({{ (selectedBlock.props as ReviewsProps).reviews.length }})</span>
              <span class="field__hint">Pull quote is the bold one-liner; body is the paragraph underneath. Rating is 1 – 5, half steps allowed. Leave the avatar URL blank to show initials on a coloured chip.</span>
              <div v-for="(review, ri) in (selectedBlock.props as ReviewsProps).reviews" :key="ri" class="gallery-item">
                <input v-model="review.author" type="text" placeholder="Author — Elena M." class="gallery-item__alt" />
                <input v-model="review.authorRole" type="text" placeholder="Role / context — New member" class="gallery-item__alt" />
                <input v-model="review.dateLabel" type="text" placeholder="Date label — 3 weeks ago" class="gallery-item__alt" />
                <input
                  :value="review.rating ?? ''"
                  type="number" min="0" max="5" step="0.5"
                  placeholder="Rating 1 – 5"
                  class="gallery-item__alt"
                  @input="review.rating = ($event.target as HTMLInputElement).value === '' ? undefined : Number(($event.target as HTMLInputElement).value)"
                />
                <input v-model="review.source" type="text" placeholder="Source badge — Google / Facebook / Torny" class="gallery-item__alt" />
                <input v-model="review.pullQuote" type="text" placeholder="Pull quote — one-line headline" class="gallery-item__alt" />
                <textarea v-model="review.body" rows="3" placeholder="Body of the review…" class="gallery-item__alt" />
                <input v-model="review.authorAvatarUrl" type="text" placeholder="Avatar URL (optional)" class="gallery-item__alt" />
                <input v-model="review.authorInitials" type="text" placeholder="Initials override (optional)" class="gallery-item__alt" />
                <input v-model="review.authorAvatarColor" type="text" placeholder="Avatar colour (e.g. var(--color-ink))" class="gallery-item__alt" />
                <button type="button" class="gallery-item__remove" @click="(selectedBlock!.props as ReviewsProps).reviews.splice(ri, 1)">Remove</button>
              </div>
              <button type="button" class="gallery-add" @click="(selectedBlock!.props as ReviewsProps).reviews.push({ author: 'New reviewer', body: '', rating: 5 } satisfies ReviewItem)">+ Add review</button>
            </div>
          </template>

          <!-- People grid -->
          <template v-else-if="selectedBlock.type === 'peopleGrid'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as PeopleGridProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as PeopleGridProps).eyebrow" type="text" placeholder="THE COMMITTEE · 2026" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as PeopleGridProps).heading" type="text" placeholder="The people to know." />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as PeopleGridProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Subheading (right-aligned)</span>
              <textarea v-model="(selectedBlock.props as PeopleGridProps).subheading" rows="2" placeholder="Volunteers, all of them. Pull one aside next time you're at the club." />
            </label>
            <label class="field">
              <span class="field__label">Columns</span>
              <select v-model.number="(selectedBlock.props as PeopleGridProps).columns">
                <option :value="2">2</option>
                <option :value="3">3</option>
                <option :value="4">4</option>
              </select>
            </label>
            <div class="field">
              <span class="field__label">People ({{ (selectedBlock.props as PeopleGridProps).people.length }})</span>
              <div v-for="(person, pi) in (selectedBlock.props as PeopleGridProps).people" :key="pi" class="gallery-item">
                <input v-model="person.name" placeholder="Full name" type="text" class="gallery-item__alt" />
                <input v-model="person.role" placeholder="Role — e.g. CLUB PRESIDENT" type="text" class="gallery-item__alt" />
                <textarea v-model="person.body" placeholder="A sentence or two about them" rows="2" class="gallery-item__alt" />
                <input v-model="person.email" placeholder="email@club.co.nz" type="text" class="gallery-item__alt" />
                <div class="gallery-item__row">
                  <input v-model="person.initials" placeholder="Initials (e.g. GW)" type="text" class="gallery-item__alt" style="flex: 1;" />
                  <select v-model="person.tone" class="gallery-item__alt" style="flex: 1;">
                    <option :value="undefined">Auto-tint</option>
                    <option value="accent">Accent</option>
                    <option value="ink">Ink</option>
                    <option value="mint">Mint</option>
                    <option value="tangerine">Tangerine</option>
                    <option value="violet">Violet</option>
                    <option value="sky">Sky</option>
                  </select>
                </div>
                <button type="button" class="gallery-item__remove" @click="(selectedBlock!.props as PeopleGridProps).people.splice(pi, 1)">Remove</button>
              </div>
              <button type="button" class="gallery-add" @click="(selectedBlock!.props as PeopleGridProps).people.push({ name: '' } satisfies PeopleGridPerson)">+ Add person</button>
            </div>
          </template>

          <!-- Venue-hire hero -->
          <template v-else-if="selectedBlock.type === 'venueHireHero'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as VenueHireHeroProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as VenueHireHeroProps).eyebrow" type="text" placeholder="VENUE HIRE · 2026" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <textarea v-model="(selectedBlock.props as VenueHireHeroProps).heading" rows="2" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as VenueHireHeroProps).headingSize">
                <option :value="undefined">Default (medium)</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
              <span class="field__hint">Scales down smoothly on tablet &amp; mobile.</span>
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as VenueHireHeroProps).description" rows="3" />
            </label>
            <div class="field">
              <span class="field__label">Stats ({{ (selectedBlock.props as VenueHireHeroProps).stats?.length ?? 0 }})</span>
              <div v-for="(s, si) in ((selectedBlock.props as VenueHireHeroProps).stats ?? [])" :key="si" class="gallery-item">
                <div class="gallery-item__row">
                  <input v-model="s.value" placeholder="Value (e.g. 80)" type="text" class="gallery-item__alt" style="flex: 1;" />
                  <input v-model="s.label" placeholder="Label (e.g. Seated capacity)" type="text" class="gallery-item__alt" style="flex: 2;" />
                </div>
                <button type="button" class="gallery-item__remove" @click="((selectedBlock!.props as VenueHireHeroProps).stats ??= []).splice(si, 1)">Remove</button>
              </div>
              <button type="button" class="gallery-add" @click="((selectedBlock!.props as VenueHireHeroProps).stats ??= []).push({ value: '', label: '' })">+ Add stat</button>
            </div>
            <label class="field">
              <span class="field__label">Primary CTA label</span>
              <input v-model="(selectedBlock.props as VenueHireHeroProps).primaryCta!.label" type="text" placeholder="Check availability" />
            </label>
            <label class="field">
              <span class="field__label">Primary CTA link</span>
              <input v-model="(selectedBlock.props as VenueHireHeroProps).primaryCta!.href" type="text" placeholder="/venue-hire/book" />
            </label>
            <label class="field">
              <span class="field__label">Secondary CTA label</span>
              <input v-model="(selectedBlock.props as VenueHireHeroProps).secondaryCta!.label" type="text" placeholder="Talk to Grace" />
            </label>
            <label class="field">
              <span class="field__label">Secondary CTA link</span>
              <input v-model="(selectedBlock.props as VenueHireHeroProps).secondaryCta!.href" type="text" placeholder="/contact" />
            </label>
            <label class="field">
              <span class="field__label">Card eyebrow</span>
              <input v-model="(selectedBlock.props as VenueHireHeroProps).cardEyebrow" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Card badge</span>
              <input v-model="(selectedBlock.props as VenueHireHeroProps).cardBadge" type="text" placeholder="3 FRIDAYS FREE IN OCT" />
            </label>
            <label class="field">
              <span class="field__label">Media side</span>
              <select v-model="(selectedBlock.props as VenueHireHeroProps).mediaSide">
                <option :value="undefined">Right (default)</option>
                <option value="right">Right — card on the right, copy on the left</option>
                <option value="left">Left — card on the left, copy on the right</option>
              </select>
              <span class="field__hint">Desktop only. Mobile always stacks copy above card.</span>
            </label>
            <label class="field">
              <span class="field__label">Card tone</span>
              <select v-model="(selectedBlock.props as VenueHireHeroProps).cardTone">
                <option value="tangerine">Tangerine</option>
                <option value="mint">Mint</option>
                <option value="accent">Accent</option>
                <option value="ink">Ink</option>
                <option value="violet">Violet</option>
                <option value="sky">Sky</option>
              </select>
            </label>
            <div class="field">
              <ImagePicker
                v-model="(selectedBlock!.props as VenueHireHeroProps).cardImageUrl"
                :image-id="(selectedBlock!.props as VenueHireHeroProps).cardImageId ?? null"
                @update:image-id="(v) => (selectedBlock!.props as VenueHireHeroProps).cardImageId = v"
                :page-slug="currentPage"
                :block-id="selectedBlock!.id"
                label="Card background image"
                aspect="4 / 5"
                hint="Fills the right-hand feature card. Leave empty for the tone gradient."
              />
            </div>
            <div class="field">
              <span class="field__label">Testimonial</span>
              <textarea v-model="(selectedBlock.props as VenueHireHeroProps).testimonial!.quote" rows="3" placeholder="Quote from a happy hirer" />
              <div class="gallery-item">
                <input v-model="(selectedBlock.props as VenueHireHeroProps).testimonial!.authorName" placeholder="Author name" type="text" class="gallery-item__alt" />
                <input v-model="(selectedBlock.props as VenueHireHeroProps).testimonial!.authorRole" placeholder="Role or context (e.g. HIRE · JUNE 2026)" type="text" class="gallery-item__alt" />
                <input v-model="(selectedBlock.props as VenueHireHeroProps).testimonial!.authorInitials" placeholder="Initials (auto if empty)" type="text" class="gallery-item__alt" />
              </div>
            </div>
          </template>

          <!-- Venue spaces -->
          <template v-else-if="selectedBlock.type === 'venueSpaces'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as VenueSpacesProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as VenueSpacesProps).eyebrow" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as VenueSpacesProps).heading" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as VenueSpacesProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Right link label</span>
              <input v-model="(selectedBlock.props as VenueSpacesProps).ctaLabel" type="text" placeholder="All spaces are OK" />
            </label>
            <label class="field">
              <span class="field__label">Right link URL</span>
              <input v-model="(selectedBlock.props as VenueSpacesProps).ctaHref" type="text" placeholder="/venue-hire" />
            </label>
            <div class="field">
              <span class="field__label">Spaces ({{ (selectedBlock.props as VenueSpacesProps).spaces.length }})</span>
              <div v-for="(sp, si) in (selectedBlock.props as VenueSpacesProps).spaces" :key="si" class="gallery-item">
                <input v-model="sp.name" placeholder="Space name" type="text" class="gallery-item__alt" />
                <input v-model="sp.badge" placeholder="Badge — e.g. MOST BOOKED" type="text" class="gallery-item__alt" />
                <textarea v-model="sp.description" placeholder="One-line description" rows="2" class="gallery-item__alt" />
                <select v-model="sp.tone" class="gallery-item__alt">
                  <option :value="undefined">Auto tone</option>
                  <option value="tangerine">Tangerine</option>
                  <option value="mint">Mint</option>
                  <option value="ink">Ink</option>
                  <option value="accent">Accent</option>
                  <option value="violet">Violet</option>
                  <option value="sky">Sky</option>
                </select>
                <ImagePicker
                  v-model="sp.imageUrl"
                  :page-slug="currentPage"
                  :block-id="selectedBlock!.id"
                  label="Photo (optional)"
                  aspect="4 / 3"
                  hint="Falls back to the tone-coloured gradient when empty."
                />
                <input v-model="sp.capacity" placeholder="Capacity — Seated 80 · Standing 140" type="text" class="gallery-item__alt" />
                <input v-model="sp.availability" placeholder="Availability" type="text" class="gallery-item__alt" />
                <input v-model="sp.included" placeholder="What's included" type="text" class="gallery-item__alt" />
                <div class="gallery-item__row">
                  <input v-model="sp.price" placeholder="Price ($180)" type="text" class="gallery-item__alt" style="flex: 1;" />
                  <input v-model="sp.priceUnit" placeholder="Unit (/ half day)" type="text" class="gallery-item__alt" style="flex: 1;" />
                </div>
                <div class="gallery-item__row">
                  <input v-model="sp.ctaLabel" placeholder="CTA label (Book now)" type="text" class="gallery-item__alt" style="flex: 1;" />
                  <input v-model="sp.ctaHref" placeholder="CTA URL" type="text" class="gallery-item__alt" style="flex: 1;" />
                </div>
                <button type="button" class="gallery-item__remove" @click="(selectedBlock!.props as VenueSpacesProps).spaces.splice(si, 1)">Remove</button>
              </div>
              <button type="button" class="gallery-add" @click="(selectedBlock!.props as VenueSpacesProps).spaces.push({ name: '' } satisfies VenueSpaceItem)">+ Add space</button>
            </div>
          </template>

          <!-- Venue packages -->
          <template v-else-if="selectedBlock.type === 'venuePackages'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as VenuePackagesProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as VenuePackagesProps).eyebrow" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <textarea v-model="(selectedBlock.props as VenuePackagesProps).heading" rows="2" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as VenuePackagesProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as VenuePackagesProps).description" rows="3" />
            </label>
            <div class="field">
              <span class="field__label">Packages ({{ (selectedBlock.props as VenuePackagesProps).packages.length }})</span>
              <div v-for="(pkg, pi) in (selectedBlock.props as VenuePackagesProps).packages" :key="pi" class="gallery-item">
                <input v-model="pkg.name" placeholder="Package name" type="text" class="gallery-item__alt" />
                <div class="gallery-item__row">
                  <input v-model="pkg.eyebrow" placeholder="Eyebrow (HALF DAY)" type="text" class="gallery-item__alt" style="flex: 1;" />
                  <input v-model="pkg.badge" placeholder="Badge (MOST POPULAR)" type="text" class="gallery-item__alt" style="flex: 1;" />
                </div>
                <div class="gallery-item__row">
                  <input v-model="pkg.price" placeholder="Price ($680)" type="text" class="gallery-item__alt" style="flex: 1;" />
                  <input v-model="pkg.priceSuffix" placeholder="Suffix (up to 20 people)" type="text" class="gallery-item__alt" style="flex: 2;" />
                </div>
                <div class="chip-picker">
                  <label class="chip-picker__item">
                    <input type="checkbox" v-model="pkg.featured" />
                    <span>Featured (dark card)</span>
                  </label>
                </div>
                <textarea
                  :value="(pkg.includes ?? []).join('\n')"
                  @input="pkg.includes = ($event.target as HTMLTextAreaElement).value.split('\n').filter(Boolean)"
                  placeholder="Includes — one per line"
                  rows="5"
                  class="gallery-item__alt"
                />
                <input v-model="pkg.smallPrint" placeholder="Small print (e.g. Mon–Thu after 4pm)" type="text" class="gallery-item__alt" />
                <div class="gallery-item__row">
                  <input v-model="pkg.ctaLabel" placeholder="CTA label (Book afternoon)" type="text" class="gallery-item__alt" style="flex: 1;" />
                  <input v-model="pkg.ctaHref" placeholder="CTA URL" type="text" class="gallery-item__alt" style="flex: 1;" />
                </div>
                <button type="button" class="gallery-item__remove" @click="(selectedBlock!.props as VenuePackagesProps).packages.splice(pi, 1)">Remove</button>
              </div>
              <button type="button" class="gallery-add" @click="(selectedBlock!.props as VenuePackagesProps).packages.push({ name: '' } satisfies VenuePackageItem)">+ Add package</button>
            </div>
            <div class="field">
              <span class="field__label">Footer strip</span>
              <input v-model="(selectedBlock.props as VenuePackagesProps).footer!.eyebrow" placeholder="Eyebrow (SOMETHING ELSE IN MIND?)" type="text" />
              <textarea v-model="(selectedBlock.props as VenuePackagesProps).footer!.text" placeholder="One-liner — e.g. We can be bespoke. Get in touch with Grace." rows="2" />
              <div class="gallery-item__row">
                <input v-model="(selectedBlock.props as VenuePackagesProps).footer!.ctaLabel" placeholder="CTA label" type="text" style="flex: 1;" />
                <input v-model="(selectedBlock.props as VenuePackagesProps).footer!.ctaHref" placeholder="CTA URL" type="text" style="flex: 1;" />
              </div>
              <div class="gallery-item__row">
                <input v-model="(selectedBlock.props as VenuePackagesProps).footer!.contactName" placeholder="Contact name" type="text" style="flex: 1;" />
                <input v-model="(selectedBlock.props as VenuePackagesProps).footer!.contactRole" placeholder="Role (EXT 143)" type="text" style="flex: 1;" />
                <input v-model="(selectedBlock.props as VenuePackagesProps).footer!.contactInitials" placeholder="Initials" type="text" style="width: 80px;" />
              </div>
            </div>
          </template>

          <!-- Venue booking wizard -->
          <template v-else-if="selectedBlock.type === 'venueBooking'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as VenueBookingProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>

            <div class="field__group">
              <div class="field__group-title">Booking status</div>

              <label class="switch-row">
                <div>
                  <div class="switch-row__label">Accept venue bookings (site-wide)</div>
                  <div class="switch-row__hint">Turns off public bookings on <strong>every page</strong> — including <code>/venue-hire/book</code>. Existing bookings aren't affected. Also toggleable from Venue packages → Settings.</div>
                </div>
                <button
                  type="button"
                  class="switch"
                  :class="{ 'is-on': venueBookingsOpen === true }"
                  :disabled="venueBookingsOpen === null || venueBookingsSaving"
                  @click="toggleVenueBookingsOpen"
                ><span class="switch__knob" /></button>
              </label>

              <label class="switch-row">
                <div>
                  <div class="switch-row__label">Pause only this block</div>
                  <div class="switch-row__hint">A per-page override — leaves the global switch alone but hides the wizard on this block. Useful when one page is under renovation.</div>
                </div>
                <button
                  type="button"
                  class="switch"
                  :class="{ 'is-on': (selectedBlock.props as VenueBookingProps).bookingsPaused === true }"
                  @click="(selectedBlock.props as VenueBookingProps).bookingsPaused = !((selectedBlock.props as VenueBookingProps).bookingsPaused === true)"
                ><span class="switch__knob" /></button>
              </label>
              <label class="field" v-if="(selectedBlock.props as VenueBookingProps).bookingsPaused === true || venueBookingsOpen === false">
                <span class="field__label">Paused title</span>
                <input v-model="(selectedBlock.props as VenueBookingProps).pausedTitle" type="text" placeholder="Temporarily unavailable" />
                <span class="field__hint">Shown on the "bookings paused" card for this block.</span>
              </label>
              <label class="field" v-if="(selectedBlock.props as VenueBookingProps).bookingsPaused === true || venueBookingsOpen === false">
                <span class="field__label">Paused message</span>
                <textarea v-model="(selectedBlock.props as VenueBookingProps).pausedMessage" rows="3" placeholder="We've paused new venue bookings for now. Check back soon." />
                <span class="field__hint">Use <code>{phone}</code> to insert your host phone (set below).</span>
              </label>
            </div>

            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as VenueBookingProps).eyebrow" type="text" placeholder="VENUE HIRE" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as VenueBookingProps).heading" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as VenueBookingProps).description" rows="3" placeholder="Short intro above the step rail." />
            </label>
            <div class="field-row">
              <label class="field">
                <span class="field__label">Deposit %</span>
                <input v-model.number="(selectedBlock.props as VenueBookingProps).depositPercent" type="number" min="0" max="100" step="5" />
                <span class="field__hint">Charged on confirmation. Balance due 14 days before the event.</span>
              </label>
              <label class="field">
                <span class="field__label">Lead time (days)</span>
                <input v-model.number="(selectedBlock.props as VenueBookingProps).leadTimeDays" type="number" min="0" max="90" step="1" />
                <span class="field__hint">Dates before today + N are greyed out on the calendar.</span>
              </label>
            </div>
            <label class="field">
              <span class="field__label">Submit label</span>
              <input v-model="(selectedBlock.props as VenueBookingProps).submitLabel" type="text" placeholder="Confirm booking" />
            </label>
            <div class="field__group">
              <div class="field__group-title">Your host</div>
              <div class="field-row">
                <label class="field">
                  <span class="field__label">Name</span>
                  <input v-model="(selectedBlock.props as VenueBookingProps).hostName" type="text" placeholder="Grace Whittaker" />
                </label>
                <label class="field">
                  <span class="field__label">Role</span>
                  <input v-model="(selectedBlock.props as VenueBookingProps).hostRole" type="text" placeholder="YOUR HOST · CLUB PRESIDENT" />
                </label>
              </div>
              <div class="field-row">
                <label class="field">
                  <span class="field__label">Phone</span>
                  <input v-model="(selectedBlock.props as VenueBookingProps).hostPhone" type="text" placeholder="027 341 2020" />
                </label>
                <label class="field">
                  <span class="field__label">Initials</span>
                  <input v-model="(selectedBlock.props as VenueBookingProps).hostInitials" type="text" placeholder="GW" />
                </label>
              </div>
            </div>
            <label class="field">
              <span class="field__label">Confirmation subtitle</span>
              <textarea v-model="(selectedBlock.props as VenueBookingProps).confirmationSubtitle" rows="2" placeholder="Use {host} to inject the host's name." />
              <span class="field__hint">Use <code>{host}</code> to inject the host's first name.</span>
            </label>
            <div class="field">
              <span class="field__label">Packages ({{ (selectedBlock.props as VenueBookingProps).packages?.length ?? 0 }})</span>
              <div
                v-for="(pkg, pi) in ((selectedBlock.props as VenueBookingProps).packages ?? [])"
                :key="pi"
                class="gallery-item"
              >
                <div class="gallery-item__row">
                  <input v-model="pkg.slug" placeholder="Slug (matches ?package=)" type="text" style="flex: 1;" />
                  <input v-model="pkg.name" placeholder="Package name" type="text" style="flex: 2;" />
                </div>
                <input v-model="pkg.sub" placeholder="Sub-line under the name" type="text" />
                <div class="gallery-item__row">
                  <input v-model.number="pkg.bondAmount" placeholder="Bond ($)" type="number" style="flex: 1;" />
                  <input v-model="pkg.bondLabel" placeholder="Bond label" type="text" style="flex: 2;" />
                </div>
                <div class="field__group-title" style="margin-top: 8px;">Slots</div>
                <div v-for="(s, si) in pkg.slots" :key="si" class="gallery-item">
                  <div class="gallery-item__row">
                    <input v-model="s.label" placeholder="Label — e.g. Afternoon · 2pm – 6pm" type="text" style="flex: 2;" />
                    <input v-model.number="s.price" placeholder="Price" type="number" style="flex: 1;" />
                  </div>
                  <input v-model="s.sub" placeholder="Mono eyebrow — e.g. 4 hours · $720 · Most booked" type="text" />
                  <div class="gallery-item__row">
                    <label class="chip-picker__item"><input v-model="s.defaultSelected" type="checkbox" /> <span>Default</span></label>
                    <label class="chip-picker__item"><input v-model="s.disabled" type="checkbox" /> <span>Disabled</span></label>
                    <button type="button" class="gallery-item__remove" @click="pkg.slots.splice(si, 1)">Remove slot</button>
                  </div>
                </div>
                <button type="button" class="gallery-add" @click="pkg.slots.push({ label: '', price: 0 } satisfies VenueBookingSlot)">+ Add slot</button>
                <div class="field__group-title" style="margin-top: 10px;">Add-ons</div>
                <div v-for="(a, ai) in (pkg.addons ?? [])" :key="ai" class="gallery-item">
                  <div class="gallery-item__row">
                    <input v-model="a.name" placeholder="Name — e.g. Grazing platters" type="text" style="flex: 2;" />
                    <input v-model.number="a.price" placeholder="Price" type="number" style="flex: 1;" />
                    <input v-model="a.priceSuffix" placeholder="/ platter" type="text" style="width: 80px;" />
                  </div>
                  <input v-model="a.description" placeholder="Description" type="text" />
                  <div class="gallery-item__row">
                    <label class="chip-picker__item"><input v-model="a.countable" type="checkbox" /> <span>Qty counter</span></label>
                    <label class="chip-picker__item"><input v-model="a.defaultSelected" type="checkbox" /> <span>Default on</span></label>
                    <input v-model.number="a.defaultQuantity" placeholder="Default qty" type="number" style="width: 100px;" />
                    <button type="button" class="gallery-item__remove" @click="(pkg.addons ??= []).splice(ai, 1)">Remove add-on</button>
                  </div>
                </div>
                <button type="button" class="gallery-add" @click="(pkg.addons ??= []).push({ name: '', price: 0 } satisfies VenueBookingAddon)">+ Add add-on</button>
                <button type="button" class="gallery-item__remove" style="margin-top: 10px;" @click="(selectedBlock!.props as VenueBookingProps).packages.splice(pi, 1)">Remove package</button>
              </div>
              <button
                type="button"
                class="gallery-add"
                @click="((selectedBlock!.props as VenueBookingProps).packages ??= []).push({ slug: '', name: '', slots: [] } satisfies VenueBookingPackage)"
              >+ Add package</button>
            </div>
          </template>

          <!-- Media split -->
          <template v-else-if="selectedBlock.type === 'mediaSplit'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as MediaSplitProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Background</span>
              <select v-model="(selectedBlock.props as MediaSplitProps).background">
                <option value="ground">Page background</option>
                <option value="surface">Subtle panel</option>
              </select>
              <span class="field__hint">Picks which light-mode surface token this block paints on. Dark tone overrides.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock!.props as MediaSplitProps).eyebrow" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <textarea v-model="(selectedBlock!.props as MediaSplitProps).heading" rows="2" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock!.props as MediaSplitProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <div class="field">
              <span class="field__label">Body paragraphs</span>
              <textarea
                v-for="(_, pi) in (selectedBlock!.props as MediaSplitProps).bodyParagraphs ?? []"
                :key="pi"
                v-model="(selectedBlock!.props as MediaSplitProps).bodyParagraphs![pi]"
                rows="3"
              />
              <button type="button" class="gallery-add" @click="((selectedBlock!.props as MediaSplitProps).bodyParagraphs ??= []).push('')">+ Add paragraph</button>
            </div>
            <label class="field">
              <span class="field__label">Media side</span>
              <select v-model="(selectedBlock!.props as MediaSplitProps).mediaSide">
                <option value="left">Left</option>
                <option value="right">Right</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Background</span>
              <select v-model="(selectedBlock!.props as MediaSplitProps).background">
                <option value="ground">White</option>
                <option value="surface">Surface</option>
              </select>
            </label>
            <div class="field">
              <ImagePicker
                v-model="(selectedBlock!.props as MediaSplitProps).imageUrl"
                :page-slug="currentPage"
                :block-id="selectedBlock!.id"
                label="Media image"
                aspect="7 / 6"
              />
            </div>
            <label class="field">
              <span class="field__label">Media caption</span>
              <input v-model="(selectedBlock!.props as MediaSplitProps).mediaCaption" type="text" />
            </label>
            <div class="field__group">
              <div class="field__group-title">Primary CTA</div>
              <label class="field">
                <span class="field__label">Label</span>
                <input :value="(selectedBlock!.props as MediaSplitProps).primaryCta?.label ?? ''"
                       @input="e => (selectedBlock!.props as MediaSplitProps).primaryCta = { label: (e.target as HTMLInputElement).value, href: (selectedBlock!.props as MediaSplitProps).primaryCta?.href ?? '' }"
                       type="text" />
              </label>
              <label class="field">
                <span class="field__label">Link</span>
                <input :value="(selectedBlock!.props as MediaSplitProps).primaryCta?.href ?? ''"
                       @input="e => (selectedBlock!.props as MediaSplitProps).primaryCta = { label: (selectedBlock!.props as MediaSplitProps).primaryCta?.label ?? '', href: (e.target as HTMLInputElement).value }"
                       type="text" />
              </label>
            </div>
            <div class="field__group">
              <div class="field__group-title">Secondary CTA</div>
              <label class="field">
                <span class="field__label">Label</span>
                <input :value="(selectedBlock!.props as MediaSplitProps).secondaryCta?.label ?? ''"
                       @input="e => (selectedBlock!.props as MediaSplitProps).secondaryCta = { label: (e.target as HTMLInputElement).value, href: (selectedBlock!.props as MediaSplitProps).secondaryCta?.href ?? '' }"
                       type="text" />
              </label>
              <label class="field">
                <span class="field__label">Link</span>
                <input :value="(selectedBlock!.props as MediaSplitProps).secondaryCta?.href ?? ''"
                       @input="e => (selectedBlock!.props as MediaSplitProps).secondaryCta = { label: (selectedBlock!.props as MediaSplitProps).secondaryCta?.label ?? '', href: (e.target as HTMLInputElement).value }"
                       type="text" />
              </label>
            </div>
          </template>

          <!-- Section title -->
          <template v-else-if="selectedBlock.type === 'sectionTitle'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as SectionTitleProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock!.props as SectionTitleProps).eyebrow" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <textarea v-model="(selectedBlock!.props as SectionTitleProps).heading" rows="3" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock!.props as SectionTitleProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Body</span>
              <textarea v-model="(selectedBlock!.props as SectionTitleProps).body" rows="3" />
            </label>
            <label class="field">
              <span class="field__label">Alignment</span>
              <select v-model="(selectedBlock!.props as SectionTitleProps).align">
                <option value="center">Center</option>
                <option value="left">Left</option>
              </select>
            </label>
          </template>

          <!-- Pull quote -->
          <template v-else-if="selectedBlock.type === 'pullQuote'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as PullQuoteProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Quote</span>
              <textarea v-model="(selectedBlock!.props as PullQuoteProps).quote" rows="4" />
            </label>
            <label class="field">
              <span class="field__label">Author name</span>
              <input v-model="(selectedBlock!.props as PullQuoteProps).authorName" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Author role</span>
              <input v-model="(selectedBlock!.props as PullQuoteProps).authorRole" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Author initials</span>
              <input v-model="(selectedBlock!.props as PullQuoteProps).authorInitials" type="text" maxlength="3" />
              <span class="field__hint">Used when no avatar image is set.</span>
            </label>
            <div class="field">
              <ImagePicker
                v-model="(selectedBlock!.props as PullQuoteProps).authorAvatarUrl"
                :page-slug="currentPage"
                :block-id="selectedBlock!.id"
                label="Author avatar (optional)"
                aspect="1 / 1"
              />
            </div>
          </template>

          <!-- Feature grid -->
          <template v-else-if="selectedBlock.type === 'featureGrid'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as FeatureGridProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock!.props as FeatureGridProps).eyebrow" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock!.props as FeatureGridProps).heading" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock!.props as FeatureGridProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Columns</span>
              <select v-model.number="(selectedBlock!.props as FeatureGridProps).columns">
                <option :value="2">2</option>
                <option :value="3">3</option>
                <option :value="4">4</option>
              </select>
            </label>
            <div class="field">
              <span class="field__label">Features ({{ (selectedBlock!.props as FeatureGridProps).items.length }})</span>
              <div v-for="(item, fi) in (selectedBlock!.props as FeatureGridProps).items" :key="fi" class="field__group">
                <div class="field__group-title">#{{ fi + 1 }}</div>
                <input v-model="item.title" placeholder="Title" type="text" />
                <textarea v-model="item.body" placeholder="Body" rows="2" />
                <input v-model="item.linkLabel" placeholder="Link label" type="text" />
                <input v-model="item.linkHref" placeholder="Link href (e.g. /about)" type="text" />
                <select v-model="item.icon">
                  <option value="target">Target</option>
                  <option value="people">People</option>
                  <option value="star">Star</option>
                  <option value="calendar">Calendar</option>
                  <option value="trophy">Trophy</option>
                  <option value="sparkle">Sparkle</option>
                  <option value="coffee">Coffee</option>
                  <option value="bolt">Bolt</option>
                </select>
                <select v-model="item.iconTone">
                  <option value="accent">Accent (blue)</option>
                  <option value="mint">Mint</option>
                  <option value="tangerine">Tangerine</option>
                  <option value="violet">Violet</option>
                  <option value="sky">Sky</option>
                  <option value="amber">Amber</option>
                </select>
                <button type="button" class="gallery-item__remove" @click="(selectedBlock!.props as FeatureGridProps).items.splice(fi, 1)">Remove</button>
              </div>
              <button type="button" class="gallery-add" @click="(selectedBlock!.props as FeatureGridProps).items.push({ title: 'New feature', body: '', icon: 'star', iconTone: 'accent' })">+ Add feature</button>
            </div>
          </template>

          <!-- FAQ accordion -->
          <template v-else-if="selectedBlock.type === 'faqAccordion'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as FaqAccordionProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock!.props as FaqAccordionProps).eyebrow" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <textarea v-model="(selectedBlock!.props as FaqAccordionProps).heading" rows="2" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock!.props as FaqAccordionProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Support text</span>
              <textarea v-model="(selectedBlock!.props as FaqAccordionProps).supportText" rows="2" />
            </label>
            <div class="field__group">
              <div class="field__group-title">CTA</div>
              <label class="field">
                <span class="field__label">Label</span>
                <input :value="(selectedBlock!.props as FaqAccordionProps).cta?.label ?? ''"
                       @input="e => (selectedBlock!.props as FaqAccordionProps).cta = { label: (e.target as HTMLInputElement).value, href: (selectedBlock!.props as FaqAccordionProps).cta?.href ?? '' }"
                       type="text" />
              </label>
              <label class="field">
                <span class="field__label">Link</span>
                <input :value="(selectedBlock!.props as FaqAccordionProps).cta?.href ?? ''"
                       @input="e => (selectedBlock!.props as FaqAccordionProps).cta = { label: (selectedBlock!.props as FaqAccordionProps).cta?.label ?? '', href: (e.target as HTMLInputElement).value }"
                       type="text" />
              </label>
            </div>
            <div class="field">
              <span class="field__label">Questions ({{ (selectedBlock!.props as FaqAccordionProps).items.length }})</span>
              <div v-for="(q, qi) in (selectedBlock!.props as FaqAccordionProps).items" :key="qi" class="field__group">
                <div class="field__group-title">#{{ qi + 1 }}</div>
                <input v-model="q.question" placeholder="Question" type="text" />
                <textarea v-model="q.answer" placeholder="Answer" rows="3" />
                <button type="button" class="gallery-item__remove" @click="(selectedBlock!.props as FaqAccordionProps).items.splice(qi, 1)">Remove</button>
              </div>
              <button type="button" class="gallery-add" @click="(selectedBlock!.props as FaqAccordionProps).items.push({ question: 'New question', answer: '' })">+ Add question</button>
            </div>
          </template>

          <!-- Full-bleed image -->
          <template v-else-if="selectedBlock.type === 'fullBleedImage'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as FullBleedImageProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <div class="field">
              <ImagePicker
                v-model="(selectedBlock!.props as FullBleedImageProps).imageUrl"
                :page-slug="currentPage"
                :block-id="selectedBlock!.id"
                label="Background image"
                aspect="16 / 9"
              />
            </div>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock!.props as FullBleedImageProps).eyebrow" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <textarea v-model="(selectedBlock!.props as FullBleedImageProps).heading" rows="2" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock!.props as FullBleedImageProps).headingSize">
                <option :value="undefined">Default (large)</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
              <span class="field__hint">Scales down smoothly on tablet &amp; mobile.</span>
            </label>
            <label class="field">
              <span class="field__label">Subheading</span>
              <textarea v-model="(selectedBlock!.props as FullBleedImageProps).subheading" rows="2" />
            </label>
            <label class="field">
              <span class="field__label">Overlay darkness</span>
              <input v-model.number="(selectedBlock!.props as FullBleedImageProps).overlayOpacity" type="number" min="0" max="1" step="0.05" />
              <span class="field__hint">0 = clear, 1 = solid.</span>
            </label>
            <div class="field__group">
              <div class="field__group-title">CTA</div>
              <label class="field">
                <span class="field__label">Label</span>
                <input :value="(selectedBlock!.props as FullBleedImageProps).cta?.label ?? ''"
                       @input="e => (selectedBlock!.props as FullBleedImageProps).cta = { label: (e.target as HTMLInputElement).value, href: (selectedBlock!.props as FullBleedImageProps).cta?.href ?? '' }"
                       type="text" />
              </label>
              <label class="field">
                <span class="field__label">Link</span>
                <input :value="(selectedBlock!.props as FullBleedImageProps).cta?.href ?? ''"
                       @input="e => (selectedBlock!.props as FullBleedImageProps).cta = { label: (selectedBlock!.props as FullBleedImageProps).cta?.label ?? '', href: (e.target as HTMLInputElement).value }"
                       type="text" />
              </label>
            </div>
            <label class="field">
              <span class="field__label">Top badge label</span>
              <input :value="(selectedBlock!.props as FullBleedImageProps).topBadge?.label ?? ''"
                     @input="e => (selectedBlock!.props as FullBleedImageProps).topBadge = { label: (e.target as HTMLInputElement).value, tone: (selectedBlock!.props as FullBleedImageProps).topBadge?.tone ?? 'green' }"
                     type="text" />
            </label>
            <label class="field">
              <span class="field__label">Bottom caption</span>
              <input v-model="(selectedBlock!.props as FullBleedImageProps).bottomCaption" type="text" />
            </label>
          </template>

          <!-- Full-bleed video / image (cinematic hero) -->
          <template v-else-if="selectedBlock.type === 'fullBleedMedia'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as FullBleedMediaProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <!-- Media type picker. Video needs a URL; image reuses the usual
                 picker. Both can co-exist — the video poster falls back to
                 the image when the browser blocks autoplay. -->
            <div class="field">
              <span class="field__label">Media type</span>
              <div class="seg">
                <button
                  type="button"
                  class="seg__btn"
                  :class="{ 'seg__btn--active': ((selectedBlock!.props as FullBleedMediaProps).mediaType ?? 'video') === 'video' }"
                  @click="(selectedBlock!.props as FullBleedMediaProps).mediaType = 'video'"
                >Video</button>
                <button
                  type="button"
                  class="seg__btn"
                  :class="{ 'seg__btn--active': (selectedBlock!.props as FullBleedMediaProps).mediaType === 'image' }"
                  @click="(selectedBlock!.props as FullBleedMediaProps).mediaType = 'image'"
                >Image</button>
              </div>
              <span class="field__hint">Video autoplays muted on loop (mobile-safe). Image is a plain still background.</span>
            </div>

            <div v-if="((selectedBlock!.props as FullBleedMediaProps).mediaType ?? 'video') === 'video'" class="field">
              <VideoPicker
                :model-value="(selectedBlock!.props as FullBleedMediaProps).videoUrl"
                :page-slug="currentPage"
                :block-id="selectedBlock!.id"
                label="Background video"
                hint="Autoplays muted on loop. Keep it under 50 MB and 60 seconds — background video should be short &amp; silent."
                @update:model-value="(v) => (selectedBlock!.props as FullBleedMediaProps).videoUrl = v"
                @update:thumbnail-url="(t) => {
                  const p = selectedBlock!.props as FullBleedMediaProps
                  if (!p.imageUrl) p.imageUrl = t
                }"
              />
            </div>

            <div class="field">
              <ImagePicker
                v-model="(selectedBlock!.props as FullBleedMediaProps).imageUrl"
                :page-slug="currentPage"
                :block-id="selectedBlock!.id"
                :label="((selectedBlock!.props as FullBleedMediaProps).mediaType ?? 'video') === 'video' ? 'Poster frame (shown while video loads)' : 'Background image'"
                hint="Auto-filled from the uploaded video's thumbnail. Override to pick your own."
                aspect="16 / 9"
              />
            </div>

            <!-- Position + scrim controls -->
            <div class="field">
              <span class="field__label">Content position</span>
              <div class="seg">
                <button
                  type="button"
                  class="seg__btn"
                  :class="{ 'seg__btn--active': ((selectedBlock!.props as FullBleedMediaProps).contentPosition ?? 'centre') === 'centre' }"
                  @click="(selectedBlock!.props as FullBleedMediaProps).contentPosition = 'centre'"
                >Centre</button>
                <button
                  type="button"
                  class="seg__btn"
                  :class="{ 'seg__btn--active': (selectedBlock!.props as FullBleedMediaProps).contentPosition === 'bottom-left' }"
                  @click="(selectedBlock!.props as FullBleedMediaProps).contentPosition = 'bottom-left'"
                >Bottom-left</button>
              </div>
              <span class="field__hint">Centre is the dramatic default. Bottom-left is editorial / event-focused.</span>
            </div>

            <label class="field">
              <span class="field__label">Overlay darkness</span>
              <input v-model.number="(selectedBlock!.props as FullBleedMediaProps).overlayOpacity" type="number" min="0" max="1" step="0.05" />
              <span class="field__hint">0 = clear, 1 = solid. Default 0.55.</span>
            </label>

            <!-- Content -->
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock!.props as FullBleedMediaProps).eyebrow" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <textarea v-model="(selectedBlock!.props as FullBleedMediaProps).heading" rows="2" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock!.props as FullBleedMediaProps).headingSize">
                <option :value="undefined">Default (extra large)</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
              <span class="field__hint">Scales down smoothly on tablet &amp; mobile.</span>
            </label>
            <label class="field">
              <span class="field__label">Body</span>
              <textarea v-model="(selectedBlock!.props as FullBleedMediaProps).body" rows="3" />
            </label>

            <!-- CTAs -->
            <div class="field__group">
              <div class="field__group-title">Primary CTA</div>
              <label class="field">
                <span class="field__label">Label</span>
                <input :value="(selectedBlock!.props as FullBleedMediaProps).primaryCta?.label ?? ''"
                       @input="e => (selectedBlock!.props as FullBleedMediaProps).primaryCta = { label: (e.target as HTMLInputElement).value, href: (selectedBlock!.props as FullBleedMediaProps).primaryCta?.href ?? '' }"
                       type="text" />
              </label>
              <label class="field">
                <span class="field__label">Link</span>
                <input :value="(selectedBlock!.props as FullBleedMediaProps).primaryCta?.href ?? ''"
                       @input="e => (selectedBlock!.props as FullBleedMediaProps).primaryCta = { label: (selectedBlock!.props as FullBleedMediaProps).primaryCta?.label ?? '', href: (e.target as HTMLInputElement).value }"
                       type="text" />
              </label>
            </div>
            <div class="field__group">
              <div class="field__group-title">Secondary CTA (optional)</div>
              <label class="field">
                <span class="field__label">Label</span>
                <input :value="(selectedBlock!.props as FullBleedMediaProps).secondaryCta?.label ?? ''"
                       @input="e => (selectedBlock!.props as FullBleedMediaProps).secondaryCta = { label: (e.target as HTMLInputElement).value, href: (selectedBlock!.props as FullBleedMediaProps).secondaryCta?.href ?? '' }"
                       type="text" />
              </label>
              <label class="field">
                <span class="field__label">Link</span>
                <input :value="(selectedBlock!.props as FullBleedMediaProps).secondaryCta?.href ?? ''"
                       @input="e => (selectedBlock!.props as FullBleedMediaProps).secondaryCta = { label: (selectedBlock!.props as FullBleedMediaProps).secondaryCta?.label ?? '', href: (e.target as HTMLInputElement).value }"
                       type="text" />
              </label>
            </div>

            <label class="field">
              <span class="field__label">Bottom caption (centre layout only)</span>
              <input v-model="(selectedBlock!.props as FullBleedMediaProps).bottomCaption" type="text" />
            </label>

            <label v-if="((selectedBlock!.props as FullBleedMediaProps).mediaType ?? 'video') === 'video'" class="field field--inline">
              <input
                v-model="(selectedBlock!.props as FullBleedMediaProps).hideUnmuteChip"
                type="checkbox"
              />
              <span class="field__inline-copy">
                <span class="field__label">Hide "tap for sound" chip</span>
                <span class="field__hint">On if the video is intentionally silent or b-roll only.</span>
              </span>
            </label>
          </template>

          <!-- Timeline -->
          <template v-else-if="selectedBlock.type === 'timeline'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as TimelineProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock!.props as TimelineProps).eyebrow" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock!.props as TimelineProps).heading" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock!.props as TimelineProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <div class="field">
              <span class="field__label">Entries ({{ (selectedBlock!.props as TimelineProps).entries.length }})</span>
              <div v-for="(entry, ei) in (selectedBlock!.props as TimelineProps).entries" :key="ei" class="field__group">
                <div class="field__group-title">#{{ ei + 1 }}</div>
                <input v-model="entry.year" placeholder="Year (e.g. 1953)" type="text" />
                <input v-model="entry.yearLabel" placeholder="Year label (e.g. Year one)" type="text" />
                <input v-model="entry.title" placeholder="Title" type="text" />
                <textarea v-model="entry.body" placeholder="Description" rows="2" />
                <input v-model="entry.tag" placeholder="Tag (e.g. Founding)" type="text" />
                <label class="field">
                  <span class="field__label">Highlight this entry</span>
                  <input v-model="entry.highlighted" type="checkbox" />
                </label>
                <input v-if="entry.highlighted" v-model="entry.avatarInitials" placeholder="Avatar initials" type="text" maxlength="3" />
                <button type="button" class="gallery-item__remove" @click="(selectedBlock!.props as TimelineProps).entries.splice(ei, 1)">Remove</button>
              </div>
              <button type="button" class="gallery-add" @click="(selectedBlock!.props as TimelineProps).entries.push({ year: '', title: '' })">+ Add entry</button>
            </div>
          </template>

          <!-- Two-column text -->
          <template v-else-if="selectedBlock.type === 'twoColumn'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as TwoColumnProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock!.props as TwoColumnProps).eyebrow" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock!.props as TwoColumnProps).heading" type="text" />
            </label>
            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock!.props as TwoColumnProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>
            <label class="field">
              <span class="field__label">Background</span>
              <select v-model="(selectedBlock!.props as TwoColumnProps).background">
                <option value="surface">Surface</option>
                <option value="ground">White</option>
              </select>
            </label>
            <div v-for="(col, ci) in (selectedBlock!.props as TwoColumnProps).columns" :key="ci" class="field__group">
              <div class="field__group-title">Column {{ ci + 1 }}</div>
              <label class="field">
                <span class="field__label">Eyebrow</span>
                <input v-model="col.eyebrow" type="text" placeholder="e.g. All-weather stadium" />
              </label>
              <label class="field">
                <span class="field__label">Heading</span>
                <input v-model="col.heading" type="text" placeholder="e.g. Indoor Arena" />
              </label>
              <label
                v-for="(_, pi) in col.bodyParagraphs ?? []"
                :key="pi"
                class="field"
              >
                <span class="field__label">Paragraph {{ pi + 1 }}</span>
                <textarea
                  v-model="col.bodyParagraphs![pi]"
                  placeholder="Write a short paragraph."
                  rows="3"
                />
                <button
                  v-if="(col.bodyParagraphs?.length ?? 0) > 1"
                  type="button"
                  class="gallery-item__remove"
                  @click="col.bodyParagraphs!.splice(pi, 1)"
                >Remove</button>
              </label>
              <button
                type="button"
                class="gallery-add"
                @click="(col.bodyParagraphs ??= []).push('')"
              >+ Add paragraph</button>
            </div>
          </template>

          <!-- Divider -->
          <template v-else-if="selectedBlock.type === 'divider'">
            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as DividerProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>
            <label class="field">
              <span class="field__label">Style</span>
              <select v-model="(selectedBlock!.props as DividerProps).variant">
                <option value="hairline">Hairline</option>
                <option value="label">Label</option>
                <option value="dots">Dots</option>
                <option value="spacer">Spacer</option>
              </select>
            </label>
            <label v-if="(selectedBlock!.props as DividerProps).variant === 'label'" class="field">
              <span class="field__label">Label</span>
              <input v-model="(selectedBlock!.props as DividerProps).label" type="text" />
            </label>
            <label v-if="(selectedBlock!.props as DividerProps).variant === 'spacer'" class="field">
              <span class="field__label">Height (px)</span>
              <input v-model.number="(selectedBlock!.props as DividerProps).height" type="number" min="8" max="200" />
            </label>
          </template>

          <template v-else-if="selectedBlock.type === 'customAi'">
            <p class="field__group-title" style="margin-top:0">Custom · AI block</p>
            <p class="field__hint" style="margin: 0 0 12px">Everything — prompt, HTML, CSS, optional JS — lives in the editor modal.</p>
            <div v-if="(selectedBlock!.props as CustomAiProps).aiNotes" class="customai-notes">
              <div class="customai-notes__label">Last AI note</div>
              <p>{{ (selectedBlock!.props as CustomAiProps).aiNotes }}</p>
            </div>
            <button
              type="button"
              class="btn btn--ink"
              style="width: 100%; justify-content: center;"
              @click="openCustomAiModal(selectedBlock!.id)"
            >
              <span style="color: var(--color-accent, #FFD700); margin-right: 6px;">✦</span>
              {{ (selectedBlock!.props as CustomAiProps).html?.trim() ? 'Edit with AI' : 'Generate with AI' }}
            </button>
            <p class="field__hint" style="margin: 8px 0 0">
              {{ (selectedBlock!.props as CustomAiProps).html?.trim() ? 'Opens the prompt + code editor. Your current block renders in the preview to the left.' : 'Opens a prompt editor — tell Gemini what you want, iterate, and save when it looks right.' }}
            </p>
          </template>

          <!-- Club Pillars -->
          <template v-else-if="selectedBlock.type === 'clubPillars'">
            <p class="field__group-title" style="margin-top:0">Club pillars</p>
            <p class="field__hint" style="margin: 0 0 12px">
              Previews one featured item from Events, Tournaments, and Honour Board. Each slot auto-picks the next-upcoming / most-relevant item; override per slot when you want to pin something specific.
            </p>

            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as ClubPillarsProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same. (Legacy configs stored on the <code>variant</code> prop still work.)</span>
            </label>

            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input
                v-model="(selectedBlock.props as ClubPillarsProps).eyebrow"
                type="text"
                placeholder="WHAT'S HAPPENING"
              />
            </label>

            <label class="field">
              <span class="field__label">Heading</span>
              <input
                v-model="(selectedBlock.props as ClubPillarsProps).heading"
                type="text"
                placeholder="One thing from each corner of the club."
              />
            </label>

            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as ClubPillarsProps).headingSize">
                <option :value="undefined">Default</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
            </label>

            <label class="field">
              <span class="field__label">Description</span>
              <textarea
                v-model="(selectedBlock.props as ClubPillarsProps).description"
                rows="3"
                placeholder="Next event, open tournament, newest name on the honour board…"
              />
            </label>

            <div class="field">
              <span class="field__label">Slot customisation</span>
              <span class="field__hint">
                Each card auto-picks the next-upcoming / most-recent item from its category. Upload a hero image + write a custom title + description to feature anything specific — great for an upcoming tournament that isn't open for entries yet, or a champion with a story worth leading with. Leave fields blank to use the live data.
              </span>
              <div
                v-for="(slot, si) in (((selectedBlock.props as ClubPillarsProps).slots
                  ?? [
                    { category: 'events' },
                    { category: 'tournaments' },
                    { category: 'honourBoard' },
                  ]) as ClubPillarsProps['slots'] & object[])"
                :key="si"
                class="pillar-slot"
              >
                <div class="pillar-slot__header">
                  <span class="pillar-slot__dot" :style="{
                    background: slot.category === 'events' ? '#2563EB'
                      : slot.category === 'tournaments' ? '#16A34A'
                      : '#EA580C'
                  }"></span>
                  <strong>{{ slot.category === 'honourBoard' ? 'Honour board' : (slot.category.charAt(0).toUpperCase() + slot.category.slice(1)) }}</strong>
                </div>

                <ImagePicker
                  :model-value="slot.imageUrl ?? ''"
                  :image-id="slot.imageId ?? null"
                  :page-slug="currentPage"
                  :block-id="selectedBlock!.id"
                  label="Hero image (optional)"
                  aspect="4 / 3"
                  hint="Replaces the auto gradient on this card."
                  @update:model-value="(v: string) => {
                    const curr = (selectedBlock!.props as ClubPillarsProps).slots ?? [
                      { category: 'events' },
                      { category: 'tournaments' },
                      { category: 'honourBoard' },
                    ]
                    const next = [curr[0]!, curr[1]!, curr[2]!] as [
                      typeof curr[0], typeof curr[1], typeof curr[2],
                    ]
                    next[si] = { ...next[si]!, imageUrl: v.length > 0 ? v : undefined }
                    ;(selectedBlock!.props as ClubPillarsProps).slots = next
                  }"
                  @update:image-id="(v: number | null) => {
                    const curr = (selectedBlock!.props as ClubPillarsProps).slots ?? [
                      { category: 'events' },
                      { category: 'tournaments' },
                      { category: 'honourBoard' },
                    ]
                    const next = [curr[0]!, curr[1]!, curr[2]!] as [
                      typeof curr[0], typeof curr[1], typeof curr[2],
                    ]
                    next[si] = { ...next[si]!, imageId: v }
                    ;(selectedBlock!.props as ClubPillarsProps).slots = next
                  }"
                />

                <label class="field" style="margin-top: 10px;">
                  <span class="field__label">Pin a specific item</span>
                  <input
                    :value="slot.pinned ?? ''"
                    type="text"
                    :placeholder="slot.category === 'events' ? 'Event id or slug'
                      : slot.category === 'tournaments' ? 'Tournament slug'
                      : 'champion-of-champions:2026'"
                    @input="(() => {
                      const curr = (selectedBlock!.props as ClubPillarsProps).slots ?? [
                        { category: 'events' },
                        { category: 'tournaments' },
                        { category: 'honourBoard' },
                      ]
                      const next = [curr[0]!, curr[1]!, curr[2]!] as [
                        typeof curr[0], typeof curr[1], typeof curr[2],
                      ]
                      const pinValue = ($event.target as HTMLInputElement).value.trim()
                      next[si] = { ...next[si]!, pinned: pinValue.length > 0 ? pinValue : undefined }
                      ;(selectedBlock!.props as ClubPillarsProps).slots = next
                    })()"
                  />
                  <span class="field__hint">
                    <template v-if="slot.category === 'events'">Grab the slug from Events → URL. Leave blank to auto-pick the next upcoming.</template>
                    <template v-else-if="slot.category === 'tournaments'">Grab the slug from Tournaments → URL. Leave blank to auto-pick the nearest-closing entry.</template>
                    <template v-else>Format: <code>category-slug:year</code>. Leave blank to auto-pick the most recent entry.</template>
                  </span>
                </label>

                <label class="field">
                  <span class="field__label">Title override</span>
                  <input
                    :value="slot.titleOverride ?? ''"
                    type="text"
                    placeholder="Use the live title"
                    @input="(() => {
                      const curr = (selectedBlock!.props as ClubPillarsProps).slots ?? [
                        { category: 'events' },
                        { category: 'tournaments' },
                        { category: 'honourBoard' },
                      ]
                      const next = [curr[0]!, curr[1]!, curr[2]!] as [
                        typeof curr[0], typeof curr[1], typeof curr[2],
                      ]
                      const v = ($event.target as HTMLInputElement).value
                      next[si] = { ...next[si]!, titleOverride: v.length > 0 ? v : undefined }
                      ;(selectedBlock!.props as ClubPillarsProps).slots = next
                    })()"
                  />
                </label>

                <label class="field">
                  <span class="field__label">Description</span>
                  <textarea
                    :value="slot.descriptionOverride ?? ''"
                    rows="2"
                    :placeholder="slot.category === 'events' ? 'e.g. Fast-paced triples — bring a team of three. Drinks and a shared table after.'
                      : slot.category === 'tournaments' ? 'e.g. Centre-ranked championship for singles players — entries close 10 days out.'
                      : 'e.g. First Men\'s Champion of Champion\'s Singles for the Naenae in 15 years.'"
                    @input="(() => {
                      const curr = (selectedBlock!.props as ClubPillarsProps).slots ?? [
                        { category: 'events' },
                        { category: 'tournaments' },
                        { category: 'honourBoard' },
                      ]
                      const next = [curr[0]!, curr[1]!, curr[2]!] as [
                        typeof curr[0], typeof curr[1], typeof curr[2],
                      ]
                      const v = ($event.target as HTMLTextAreaElement).value
                      next[si] = { ...next[si]!, descriptionOverride: v.length > 0 ? v : undefined }
                      ;(selectedBlock!.props as ClubPillarsProps).slots = next
                    })()"
                  />
                  <span class="field__hint">
                    One or two sentences shown under the title on the card. Leave blank to use the live excerpt from Events / Tournaments / Honour board (when there is one) — otherwise the card just shows the title.
                  </span>
                </label>

                <!-- Primary CTA override. Both label + href default to
                     a category-sensible auto-pick (e.g. "Book in" → the
                     specific event's slug page) when blank. Setting
                     either one here overrides that card's auto-pick. -->
                <div class="field__group">
                  <div class="field__group-title">Primary CTA</div>
                  <label class="field">
                    <span class="field__label">Label</span>
                    <input
                      :value="slot.primaryCta?.label ?? ''"
                      type="text"
                      :placeholder="slot.category === 'events' ? 'Book in'
                        : slot.category === 'tournaments' ? 'Enter now'
                        : 'View honour board'"
                      @input="(() => {
                        const curr = (selectedBlock!.props as ClubPillarsProps).slots ?? [
                          { category: 'events' },
                          { category: 'tournaments' },
                          { category: 'honourBoard' },
                        ]
                        const next = [curr[0]!, curr[1]!, curr[2]!] as [
                          typeof curr[0], typeof curr[1], typeof curr[2],
                        ]
                        const v = ($event.target as HTMLInputElement).value
                        const prev = next[si]!.primaryCta
                        next[si] = { ...next[si]!, primaryCta: v.length > 0
                          ? { label: v, href: prev?.href ?? '' }
                          : undefined }
                        ;(selectedBlock!.props as ClubPillarsProps).slots = next
                      })()"
                    />
                  </label>
                  <label class="field">
                    <span class="field__label">Link</span>
                    <input
                      :value="slot.primaryCta?.href ?? ''"
                      type="text"
                      :placeholder="slot.category === 'events' ? '/events (or /events/your-event)'
                        : slot.category === 'tournaments' ? '/tournaments (or /tournaments/your-slug/enter)'
                        : '/honour-board'"
                      @input="(() => {
                        const curr = (selectedBlock!.props as ClubPillarsProps).slots ?? [
                          { category: 'events' },
                          { category: 'tournaments' },
                          { category: 'honourBoard' },
                        ]
                        const next = [curr[0]!, curr[1]!, curr[2]!] as [
                          typeof curr[0], typeof curr[1], typeof curr[2],
                        ]
                        const v = ($event.target as HTMLInputElement).value
                        const prev = next[si]!.primaryCta
                        next[si] = { ...next[si]!, primaryCta: v.length > 0
                          ? { label: prev?.label ?? '', href: v }
                          : undefined }
                        ;(selectedBlock!.props as ClubPillarsProps).slots = next
                      })()"
                    />
                    <span class="field__hint">Leave blank to auto-pick a category-sensible link.</span>
                  </label>
                </div>

                <!-- Secondary "see all" link. Defaults to the category
                     index page. -->
                <div class="field__group">
                  <div class="field__group-title">Secondary link</div>
                  <label class="field">
                    <span class="field__label">Label</span>
                    <input
                      :value="slot.secondaryCta?.label ?? ''"
                      type="text"
                      :placeholder="slot.category === 'events' ? 'See all events'
                        : slot.category === 'tournaments' ? 'Tournament calendar'
                        : 'Browse the board'"
                      @input="(() => {
                        const curr = (selectedBlock!.props as ClubPillarsProps).slots ?? [
                          { category: 'events' },
                          { category: 'tournaments' },
                          { category: 'honourBoard' },
                        ]
                        const next = [curr[0]!, curr[1]!, curr[2]!] as [
                          typeof curr[0], typeof curr[1], typeof curr[2],
                        ]
                        const v = ($event.target as HTMLInputElement).value
                        const prev = next[si]!.secondaryCta
                        next[si] = { ...next[si]!, secondaryCta: v.length > 0
                          ? { label: v, href: prev?.href ?? '' }
                          : undefined }
                        ;(selectedBlock!.props as ClubPillarsProps).slots = next
                      })()"
                    />
                  </label>
                  <label class="field">
                    <span class="field__label">Link</span>
                    <input
                      :value="slot.secondaryCta?.href ?? ''"
                      type="text"
                      :placeholder="slot.category === 'events' ? '/events'
                        : slot.category === 'tournaments' ? '/tournaments'
                        : '/honour-board'"
                      @input="(() => {
                        const curr = (selectedBlock!.props as ClubPillarsProps).slots ?? [
                          { category: 'events' },
                          { category: 'tournaments' },
                          { category: 'honourBoard' },
                        ]
                        const next = [curr[0]!, curr[1]!, curr[2]!] as [
                          typeof curr[0], typeof curr[1], typeof curr[2],
                        ]
                        const v = ($event.target as HTMLInputElement).value
                        const prev = next[si]!.secondaryCta
                        next[si] = { ...next[si]!, secondaryCta: v.length > 0
                          ? { label: prev?.label ?? '', href: v }
                          : undefined }
                        ;(selectedBlock!.props as ClubPillarsProps).slots = next
                      })()"
                    />
                    <span class="field__hint">Leave blank to auto-pick the category index page.</span>
                  </label>
                </div>
              </div>
            </div>
          </template>

          <!-- Opening hours + contact -->
          <template v-else-if="selectedBlock.type === 'openingHours'">
            <p class="field__group-title" style="margin-top:0">Opening hours + contact</p>
            <p class="field__hint" style="margin: 0 0 12px">
              Shows your trading hours table, address, email, and phone CTA. Reads live data from <strong>Settings → Opening hours</strong> and <strong>Settings → Contact</strong> — the overrides below only kick in when you fill them.
            </p>

            <label class="field">
              <span class="field__label">Tone</span>
              <select v-model="(selectedBlock.props as OpeningHoursProps).tone">
                <option value="light">Light panel</option>
                <option value="dark">Dark panel</option>
              </select>
              <span class="field__hint">Flips the block's surface colours. Accent + typography stay the same.</span>
            </label>

            <label class="field">
              <span class="field__label">Background</span>
              <select v-model="(selectedBlock.props as OpeningHoursProps).background">
                <option value="ground">Page background</option>
                <option value="surface">Subtle panel</option>
              </select>
              <span class="field__hint">Picks which light-mode surface token this block paints on. Dark tone overrides.</span>
            </label>

            <label class="field">
              <span class="field__label">Heading size</span>
              <select v-model="(selectedBlock.props as OpeningHoursProps).headingSize">
                <option :value="undefined">Default (medium)</option>
                <option value="sm">Small — 48 → 32</option>
                <option value="md">Medium — 72 → 40</option>
                <option value="lg">Large — 88 → 44</option>
                <option value="xl">Extra large — 112 → 48</option>
              </select>
              <span class="field__hint">Scales down smoothly on tablet &amp; mobile. Theme type-scale biases on top.</span>
            </label>

            <label class="field">
              <span class="field__label">Eyebrow</span>
              <input v-model="(selectedBlock.props as OpeningHoursProps).eyebrow" type="text" placeholder="VISIT THE CLUB" />
            </label>

            <label class="field">
              <span class="field__label">Heading</span>
              <input v-model="(selectedBlock.props as OpeningHoursProps).heading" type="text" placeholder="We're open — come on down." />
            </label>

            <label class="field">
              <span class="field__label">Description</span>
              <textarea v-model="(selectedBlock.props as OpeningHoursProps).description" rows="3" placeholder="One short paragraph under the heading." />
            </label>

            <label class="field">
              <span class="field__label">Hour format</span>
              <select v-model="(selectedBlock.props as OpeningHoursProps).hourFormat">
                <option value="12h">12-hour — e.g. "10 PM", "5:30 PM"</option>
                <option value="24h">24-hour — e.g. "22:00", "17:30"</option>
              </select>
              <span class="field__hint">Applies to the hours table AND the "Open now" chip.</span>
            </label>

            <label class="switch-row">
              <div>
                <div class="switch-row__label">Hide "Open now" status chip</div>
                <div class="switch-row__hint">Live status computed from your hours. Hide it if you'd rather the block stay quiet.</div>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': (selectedBlock.props as OpeningHoursProps).hideStatus === true }"
                @click="(selectedBlock.props as OpeningHoursProps).hideStatus = !((selectedBlock.props as OpeningHoursProps).hideStatus === true)"
              ><span class="switch__knob" /></button>
            </label>

            <label class="switch-row">
              <div>
                <div class="switch-row__label">Hide email card</div>
                <div class="switch-row__hint">The right-column Email contact tile.</div>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': (selectedBlock.props as OpeningHoursProps).hideEmail === true }"
                @click="(selectedBlock.props as OpeningHoursProps).hideEmail = !((selectedBlock.props as OpeningHoursProps).hideEmail === true)"
              ><span class="switch__knob" /></button>
            </label>

            <label class="switch-row">
              <div>
                <div class="switch-row__label">Hide find-us card</div>
                <div class="switch-row__hint">The right-column address tile.</div>
              </div>
              <button
                type="button"
                class="switch"
                :class="{ 'is-on': (selectedBlock.props as OpeningHoursProps).hideAddress === true }"
                @click="(selectedBlock.props as OpeningHoursProps).hideAddress = !((selectedBlock.props as OpeningHoursProps).hideAddress === true)"
              ><span class="switch__knob" /></button>
            </label>

            <div class="field__group-title" style="margin-top: 20px">Phone CTA</div>
            <label class="field">
              <span class="field__label">Phone label</span>
              <input v-model="(selectedBlock.props as OpeningHoursProps).phoneLabel" type="text" placeholder="Defaults to your Settings phone number" />
              <span class="field__hint">Leave blank to use the number from Settings → Contact.</span>
            </label>
            <label class="field">
              <span class="field__label">Phone link</span>
              <input v-model="(selectedBlock.props as OpeningHoursProps).phoneHref" type="text" placeholder="tel:+6445551234 — or a bookings URL" />
              <span class="field__hint">Leave blank to auto-build a <code>tel:</code> link from the Settings phone.</span>
            </label>

            <div class="field__group-title" style="margin-top: 20px">Email card</div>
            <label class="field">
              <span class="field__label">Email label</span>
              <input v-model="(selectedBlock.props as OpeningHoursProps).emailLabel" type="text" placeholder="Defaults to your Settings email" />
            </label>
            <label class="field">
              <span class="field__label">Email link</span>
              <input v-model="(selectedBlock.props as OpeningHoursProps).emailHref" type="text" placeholder="Auto mailto: from your Settings email" />
            </label>
            <label class="field">
              <span class="field__label">Email footnote</span>
              <input v-model="(selectedBlock.props as OpeningHoursProps).emailFootnote" type="text" placeholder="Replies within one business day." />
              <span class="field__hint">Small line under the email. Leave blank to hide.</span>
            </label>

            <div class="field__group-title" style="margin-top: 20px">Find us — address override</div>
            <label class="field">
              <span class="field__label">Address lines (one per line)</span>
              <textarea
                :value="((selectedBlock.props as OpeningHoursProps).addressLines ?? []).join('\n')"
                @input="(selectedBlock!.props as OpeningHoursProps).addressLines = ($event.target as HTMLTextAreaElement).value.split('\n').map((l) => l.trim()).filter(Boolean)"
                rows="4"
                placeholder="Leave empty to use your Settings address."
              />
              <span class="field__hint">Each new line becomes one row in the card. Blank falls back to Settings.</span>
            </label>

            <div class="field__group-title" style="margin-top: 20px">Which hours to show</div>
            <label class="field">
              <span class="field__label">Hours source</span>
              <select
                :value="(selectedBlock.props as OpeningHoursProps).hoursProfile ?? ''"
                @change="(selectedBlock!.props as OpeningHoursProps).hoursProfile = (($event.target as HTMLSelectElement).value || null)"
              >
                <option value="">Clubwide hours (Settings → Opening hours)</option>
                <option v-for="p in hoursProfilesList" :key="p.slug" :value="p.slug">{{ p.name }}</option>
              </select>
              <span class="field__hint">
                Pick a named profile (e.g. Bistro, Pro shop) so this block shows those hours instead of the main clubroom schedule.
                <template v-if="hoursProfilesList.length === 0">
                  Create profiles in <strong>Settings → Opening hours</strong> to see them here.
                </template>
              </span>
            </label>

            <div class="field__group-title" style="margin-top: 20px">Trading hours override</div>
            <span class="field__hint" style="display:block; margin-bottom: 10px">
              Add rows here to tweak individual days on top of the hours source above — e.g. "Closed for Waitangi Day" during a holiday week. These overrides apply <strong>only to this block</strong>. Clear this list to go back to the source as-is.
            </span>
            <div class="field">
              <div v-for="(row, ri) in ((selectedBlock.props as OpeningHoursProps).hoursOverride ?? [])" :key="ri" class="gallery-item">
                <div class="gallery-item__row">
                  <select
                    :value="row.day"
                    @change="row.day = ($event.target as HTMLSelectElement).value as 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'"
                    style="flex: 1.3;"
                  >
                    <option value="mon">Monday</option>
                    <option value="tue">Tuesday</option>
                    <option value="wed">Wednesday</option>
                    <option value="thu">Thursday</option>
                    <option value="fri">Friday</option>
                    <option value="sat">Saturday</option>
                    <option value="sun">Sunday</option>
                  </select>
                  <label class="switch-row" style="flex: 1; margin: 0; padding: 0; border: 0;">
                    <div>
                      <div class="switch-row__label" style="font-size: 12px;">Open</div>
                    </div>
                    <button
                      type="button"
                      class="switch"
                      :class="{ 'is-on': row.is_open === true }"
                      @click="row.is_open = !row.is_open"
                    ><span class="switch__knob" /></button>
                  </label>
                </div>
                <div class="gallery-item__row">
                  <input
                    :value="row.open ?? ''"
                    @input="row.open = ($event.target as HTMLInputElement).value || null"
                    placeholder="Open HH:MM (e.g. 11:00)"
                    type="text"
                    class="gallery-item__alt"
                    :disabled="row.is_open === false"
                    style="flex: 1;"
                  />
                  <input
                    :value="row.close ?? ''"
                    @input="row.close = ($event.target as HTMLInputElement).value || null"
                    placeholder="Close HH:MM (e.g. 22:00)"
                    type="text"
                    class="gallery-item__alt"
                    :disabled="row.is_open === false"
                    style="flex: 1;"
                  />
                </div>
                <button type="button" class="gallery-item__remove" @click="(selectedBlock!.props as OpeningHoursProps).hoursOverride?.splice(ri, 1)">Remove</button>
              </div>
              <button
                type="button"
                class="gallery-add"
                @click="((selectedBlock!.props as OpeningHoursProps).hoursOverride = [
                  ...((selectedBlock!.props as OpeningHoursProps).hoursOverride ?? []),
                  { day: 'mon', is_open: true, open: '11:00', close: '22:00' },
                ])"
              >+ Add day override</button>
            </div>
          </template>
        </template>
      </aside>
    </div>

    <!-- ── New page modal ─────────────────────────────────────── -->
    <div v-if="newPageOpen" class="page-modal" role="dialog" aria-modal="true" aria-labelledby="new-page-title" @click.self="newPageOpen = false">
      <div class="page-modal__card">
        <header class="page-modal__head">
          <div>
            <div class="page-modal__eyebrow">Website</div>
            <h2 id="new-page-title" class="page-modal__title">New page</h2>
          </div>
          <button type="button" class="page-modal__close" aria-label="Close" @click="newPageOpen = false">×</button>
        </header>
        <form class="page-modal__body" @submit.prevent="submitNewPage">
          <label class="page-modal__field">
            <span class="page-modal__label">Title</span>
            <input
              :value="newPageForm.title"
              type="text"
              autofocus
              maxlength="80"
              placeholder="Coaching sessions"
              @input="onNewPageTitleInput"
            />
            <span class="page-modal__hint" :class="{ 'page-modal__hint--over': newPageForm.title.length > 80 }">{{ newPageForm.title.length }} / 80</span>
          </label>
          <label class="page-modal__field">
            <span class="page-modal__label">URL slug</span>
            <div class="page-modal__slug">
              <span class="page-modal__slug-prefix">/</span>
              <input
                :value="newPageForm.slug"
                type="text"
                maxlength="48"
                placeholder="coaching-sessions"
                spellcheck="false"
                @input="onNewPageSlugInput"
              />
            </div>
            <span class="page-modal__hint">
              <template v-if="newPageSlugStatus === 'reserved'"><span class="page-modal__hint--danger">Reserved — pick another.</span></template>
              <template v-else-if="newPageSlugStatus === 'invalid'"><span class="page-modal__hint--danger">Lowercase letters, digits, hyphens only.</span></template>
              <template v-else-if="newPageSlugStatus === 'conflict'"><span class="page-modal__hint--danger">Already in use on this club.</span></template>
              <template v-else>Public URL will be <code>/{{ newPageForm.slug || 'your-slug' }}</code></template>
            </span>
          </label>
          <div v-if="newPageError" class="page-modal__error">{{ newPageError }}</div>
        </form>
        <footer class="page-modal__foot">
          <button type="button" class="btn btn--outline" :disabled="newPageSubmitting" @click="newPageOpen = false">Cancel</button>
          <button type="button" class="btn btn--primary" :disabled="!newPageCanSubmit || newPageSubmitting" @click="submitNewPage">
            <CrmSpinner v-if="newPageSubmitting" size="sm" label="Creating" />
            <span>{{ newPageSubmitting ? 'Creating…' : 'Create page' }}</span>
          </button>
        </footer>
      </div>
    </div>

    <!-- ── Rename modal ───────────────────────────────────────── -->
    <div v-if="renameOpen" class="page-modal" role="dialog" aria-modal="true" aria-labelledby="rename-page-title" @click.self="renameOpen = false">
      <div class="page-modal__card">
        <header class="page-modal__head">
          <div>
            <div class="page-modal__eyebrow">Website</div>
            <h2 id="rename-page-title" class="page-modal__title">Rename page</h2>
          </div>
          <button type="button" class="page-modal__close" aria-label="Close" @click="renameOpen = false">×</button>
        </header>
        <form class="page-modal__body" @submit.prevent="submitRename">
          <label class="page-modal__field">
            <span class="page-modal__label">Title</span>
            <input v-model="renameForm.title" type="text" autofocus maxlength="80" />
          </label>
          <label class="page-modal__field">
            <span class="page-modal__label">
              URL slug
              <span v-if="renameForm.isSystem" class="page-modal__label-lock">System page — slug locked</span>
            </span>
            <div class="page-modal__slug" :class="{ 'page-modal__slug--locked': renameForm.isSystem }">
              <span class="page-modal__slug-prefix">/</span>
              <input
                v-model="renameForm.slug"
                type="text"
                maxlength="48"
                spellcheck="false"
                :disabled="renameForm.isSystem"
              />
            </div>
            <span class="page-modal__hint">
              <template v-if="renameSlugStatus === 'locked'"><span class="page-modal__hint--danger">System-page URLs can't change.</span></template>
              <template v-else-if="renameSlugStatus === 'reserved'"><span class="page-modal__hint--danger">Reserved — pick another.</span></template>
              <template v-else-if="renameSlugStatus === 'invalid'"><span class="page-modal__hint--danger">Lowercase letters, digits, hyphens only.</span></template>
              <template v-else-if="renameSlugStatus === 'conflict'"><span class="page-modal__hint--danger">Already in use on this club.</span></template>
              <template v-else-if="renameSlugChanged">Renaming the URL will break inbound links to <code>/{{ renameForm.originalSlug }}</code>.</template>
              <template v-else>Public URL: <code>/{{ renameForm.slug }}</code></template>
            </span>
          </label>
          <div v-if="renameError" class="page-modal__error">{{ renameError }}</div>
        </form>
        <footer class="page-modal__foot">
          <button type="button" class="btn btn--outline" :disabled="renameSubmitting" @click="renameOpen = false">Cancel</button>
          <button type="button" class="btn btn--primary" :disabled="!renameCanSubmit || renameSubmitting" @click="submitRename">
            <CrmSpinner v-if="renameSubmitting" size="sm" label="Saving" />
            <span>{{ renameSubmitting ? 'Saving…' : 'Save changes' }}</span>
          </button>
        </footer>
      </div>
    </div>

    <!-- ── Delete modal ───────────────────────────────────────── -->
    <div v-if="deleteOpen && deleteTarget" class="page-modal" role="dialog" aria-modal="true" aria-labelledby="delete-page-title" @click.self="deleteOpen = false">
      <div class="page-modal__card page-modal__card--danger">
        <header class="page-modal__head">
          <div>
            <div class="page-modal__eyebrow page-modal__eyebrow--danger">Danger zone</div>
            <h2 id="delete-page-title" class="page-modal__title">Delete "{{ deleteTarget.title }}"?</h2>
          </div>
          <button type="button" class="page-modal__close" aria-label="Close" @click="deleteOpen = false">×</button>
        </header>
        <div class="page-modal__body">
          <p v-if="deleteTarget.is_system" class="page-modal__copy">
            <strong>This is a system page.</strong> The site's <code>/{{ deleteTarget.slug === 'home' ? '' : deleteTarget.slug }}</code>
            route will 404 until you recreate a page with this slug.
          </p>
          <p v-else-if="deleteTarget.is_published" class="page-modal__copy">
            This page is published. Inbound links to <code>/{{ deleteTarget.slug }}</code> will break immediately.
          </p>
          <p v-else class="page-modal__copy">
            This page is a draft — nothing on the public site will change.
          </p>
          <p class="page-modal__copy page-modal__copy--muted">You have 30 days to restore a deleted page (support-facing today).</p>
          <label v-if="deleteRequiresTypeToConfirm" class="page-modal__field">
            <span class="page-modal__label">Type the page name to confirm</span>
            <input v-model="deleteConfirmText" type="text" :placeholder="deleteTarget.title" spellcheck="false" />
          </label>
          <div v-if="deleteError" class="page-modal__error">{{ deleteError }}</div>
        </div>
        <footer class="page-modal__foot">
          <button type="button" class="btn btn--outline" :disabled="deleteSubmitting" @click="deleteOpen = false">Cancel</button>
          <button type="button" class="btn btn--danger" :disabled="!deleteCanSubmit || deleteSubmitting" @click="submitDelete">
            <CrmSpinner v-if="deleteSubmitting" size="sm" label="Deleting" />
            <span>{{ deleteSubmitting ? 'Deleting…' : 'Delete page' }}</span>
          </button>
        </footer>
      </div>
    </div>
  </div>

  <!-- Block delete confirmation — on-brand, matches the image delete
       confirm in CustomAiBlockModal. -->
  <CrmModal
    :open="pendingDeleteBlock !== null"
    width="sm"
    eyebrow="Block · delete"
    title="Delete this block?"
    @close="cancelDeleteBlock"
  >
    <div v-if="pendingDeleteBlock" class="block-del">
      <div class="block-del__tag">{{ BLOCK_LABEL[pendingDeleteBlock.type] }}</div>
      <div class="block-del__summary">{{ blockSummary(pendingDeleteBlock) }}</div>
      <p class="block-del__hint">This can't be undone from inside the editor — you'd have to add a fresh block and re-enter the content. The change saves on the draft; publish to push it live.</p>
    </div>
    <template #footer>
      <button type="button" class="btn btn--outline" @click="cancelDeleteBlock">Keep it</button>
      <button type="button" class="btn btn--danger" @click="confirmDeleteBlock">Delete block</button>
    </template>
  </CrmModal>
</template>

<style scoped>
.web { max-width: 1280px; display: flex; flex-direction: column; gap: 20px; }

.web__header { display: flex; align-items: end; justify-content: space-between; gap: 16px; }
.web__eyebrow { font-family: var(--font-body); font-size: 11px; font-weight: 600; letter-spacing: 0.16em; color: var(--color-fog); text-transform: uppercase; }
.web__heading { font-family: var(--font-display); font-size: 32px; font-weight: 700; letter-spacing: -0.02em; margin: 4px 0 6px; color: var(--color-ink); }
.web__sub { font-family: var(--font-body); font-size: 14px; color: var(--color-fog); margin: 0; max-width: 600px; }
.web__actions { display: flex; gap: 10px; align-items: center; }
.web__save-hint { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); margin-right: 6px; }
.web__live-link { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-accent); text-decoration: none; padding: 4px 10px; border-radius: 8px; }
.web__live-link:hover { background: var(--color-accent-soft); }

.btn { padding: 9px 16px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; border: 0; white-space: nowrap; display: inline-flex; align-items: center; gap: 6px; }
.btn--primary { background: var(--color-ink); color: #fff; }
.btn--primary:hover:not(:disabled) { background: var(--color-graphite); }
.btn--primary:disabled { opacity: 0.5; cursor: not-allowed; }
.btn--outline { background: transparent; color: var(--color-ink); border: 1px solid var(--color-hairline); }
.btn--outline:hover { background: var(--color-surface); }
.btn--danger { background: var(--color-danger, #DC2F3B); color: #fff; }
.btn--danger:hover:not(:disabled) { background: #B91C1C; }
.btn--danger:disabled { opacity: 0.6; cursor: not-allowed; }

/* ── Delete-block confirmation body ──────────────────────────── */
.block-del { display: flex; flex-direction: column; gap: 10px; }
.block-del__tag {
  font-family: var(--font-body);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--color-fog);
}
.block-del__summary {
  font-family: var(--font-display);
  font-size: 16px;
  font-weight: 600;
  color: var(--color-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.block-del__hint {
  margin: 4px 0 0;
  font-family: var(--font-body);
  font-size: 13px;
  line-height: 1.55;
  color: var(--color-fog);
}

/* Section tabs (pages + settings) */
.section-tabs { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; }
.section-tabs__toggle { display: inline-flex; gap: 4px; padding: 4px; background: var(--color-ink); border-radius: 12px; flex-shrink: 0; }
.section-tabs__toggle-btn { padding: 8px 16px; background: transparent; border: 0; border-radius: 8px; font-family: var(--font-body); font-size: 13px; font-weight: 600; color: rgba(255, 255, 255, 0.6); cursor: pointer; white-space: nowrap; transition: color 0.12s ease, background-color 0.12s ease; }
.section-tabs__toggle-btn:hover { background: #fff; color: var(--color-ink); }
.section-tabs__toggle-btn--active { background: #fff; color: var(--color-ink); }
.section-tabs__row { display: flex; gap: 4px; padding: 4px; background: var(--color-surface); border-radius: 12px; flex-wrap: wrap; }
.page-tab { padding: 8px 14px; background: transparent; border: 0; border-radius: 8px; font-family: var(--font-body); font-size: 13px; font-weight: 500; color: var(--color-fog); cursor: pointer; white-space: nowrap; transition: color 0.12s ease, background-color 0.12s ease; }
.page-tab:hover { color: var(--color-ink); }
.page-tab--active { background: #fff; color: var(--color-ink); font-weight: 600; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06); }

/* Three-column layout — pages sidebar | block list | inspector */
.web__body { display: grid; grid-template-columns: 220px 1fr 340px; gap: 20px; align-items: start; }
/* Settings mode — no right-side inspector, so the main panel takes the
   remaining width. Same sticky sidebar on the left. */
.web__body--settings { grid-template-columns: 220px 1fr; }
.web__settings-main { min-width: 0; }

/* Pages sidebar */
.pages-nav {
  position: sticky;
  top: 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 14px;
}
.pages-nav__head { padding: 4px 8px 8px; }
.pages-nav__label {
  font-family: var(--font-body);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--color-fog);
}
.pages-nav__list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.pages-nav__row { position: relative; display: flex; align-items: stretch; gap: 4px; border-radius: 8px; }
.pages-nav__row:hover .pages-nav__menu { opacity: 1; }
.pages-nav__row--active { background: var(--color-ink); }
.pages-nav__row--active .pages-nav__item { color: #fff; font-weight: 600; }
.pages-nav__row--active .pages-nav__item:hover { background: transparent; color: #fff; }
.pages-nav__row--active .pages-nav__menu { color: rgba(255, 255, 255, 0.7); }
.pages-nav__row--active .pages-nav__menu:hover { color: #fff; }
.pages-nav__row--active .pages-nav__draft { background: rgba(255, 255, 255, 0.14); color: #fff; }
.pages-nav__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex: 1;
  min-width: 0;
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  font-family: var(--font-body);
  font-size: 13px;
  font-weight: 500;
  color: var(--color-graphite);
  cursor: pointer;
  text-align: left;
  transition: background-color 0.12s ease, color 0.12s ease;
}
.pages-nav__item:hover { background: var(--color-surface); color: var(--color-ink); }
.pages-nav__lock {
  display: inline-flex;
  align-items: center;
  color: var(--color-mute);
  flex-shrink: 0;
}
.pages-nav__draft {
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--color-surface);
  font-family: var(--font-mono);
  font-size: 9px;
  font-weight: 600;
  letter-spacing: 0.14em;
  color: var(--color-fog);
  text-transform: uppercase;
  flex-shrink: 0;
}
.pages-nav__menu {
  opacity: 0;
  width: 28px;
  border-radius: 6px;
  background: transparent;
  border: 0;
  color: var(--color-fog);
  cursor: pointer;
  padding: 0;
  transition: opacity 0.12s ease, color 0.12s ease, background-color 0.12s ease;
  flex-shrink: 0;
}
.pages-nav__menu:hover { color: var(--color-ink); background: var(--color-surface); }
.pages-nav__menu-pop {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 30;
  min-width: 160px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  box-shadow: 0 12px 32px rgba(10, 10, 11, 0.14);
  padding: 4px;
  display: flex;
  flex-direction: column;
}
.pages-nav__menu-item {
  padding: 8px 10px;
  border: 0;
  background: transparent;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
  text-align: left;
  border-radius: 6px;
  cursor: pointer;
}
.pages-nav__menu-item:hover { background: var(--color-surface); }
.pages-nav__menu-item--danger { color: var(--color-danger); }
.pages-nav__menu-item--danger:hover { background: #FEE2E2; }
/* Skeleton wrappers — shimmer lives in the shared `<Skeleton>` primitive.
   These rules just hide interactive affordances while loading. */
.pages-nav__row--skel { padding: 10px 12px; pointer-events: none; }
.blocks-skel { display: flex; flex-direction: column; gap: 12px; }
.block--skel { pointer-events: none; }
.block--skel .block__handle { visibility: hidden; }
/* SEO + Inspector skeleton bodies. Match the loaded card dimensions so
   the real content paints into the same box without shifting siblings. */
.seo-card--skel { padding: 0; pointer-events: none; }
.seo-card--skel .seo-card__head { padding: 12px 16px; }
.seo-card__body--skel { pointer-events: none; }
.inspector__skel { display: flex; flex-direction: column; gap: 14px; pointer-events: none; }
.inspector__skel-field { display: flex; flex-direction: column; }
.pages-nav__item-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pages-nav__item-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
  flex-shrink: 0;
}
.pages-nav__add {
  margin-top: 6px;
  padding: 8px 10px;
  border: 1px dashed var(--color-hairline);
  border-radius: 8px;
  background: transparent;
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: 500;
  color: var(--color-fog);
  cursor: pointer;
  text-align: center;
  transition: color 0.12s ease, border-color 0.12s ease, background-color 0.12s ease;
}
.pages-nav__add:hover { color: var(--color-ink); border-color: var(--color-ink); background: var(--color-surface); }

/* Block list */
.list { display: flex; flex-direction: column; gap: 0; min-width: 0; }

/* Live-preview body — drop the pages column entirely so the preview
   + inspector get the full width. Shell left sidebar is also compact
   at this point (via useCompactShellWhile), so the preview feels like
   it's taking roughly 2/3 of the viewport. */
.web__body--compact { grid-template-columns: 1fr 340px; }

/* Page picker — compact replacement for the pages sidebar. Lives in
   the editor topbar when live preview is on. */
.page-picker { position: relative; }
.page-picker__trigger {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: var(--color-surface);
  border: 1px solid var(--color-hairline);
  border-radius: var(--radius-sm, 8px);
  font-family: var(--font-body);
  font-size: 13px;
  font-weight: 600;
  color: var(--color-ink);
  cursor: pointer;
}
.page-picker__trigger:hover { border-color: var(--color-ink); }
.page-picker__menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  min-width: 220px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  box-shadow: 0 12px 32px -16px rgba(0, 0, 0, 0.18);
  padding: 4px;
  z-index: 40;
  display: flex;
  flex-direction: column;
}
.page-picker__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 12px;
  background: transparent;
  border: 0;
  border-radius: 6px;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
  cursor: pointer;
  text-align: left;
}
.page-picker__item:hover { background: var(--color-surface); }
.page-picker__item.is-active { background: var(--color-ink); color: #fff; }
.page-picker__draft {
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-fog);
  padding: 2px 6px;
  background: var(--color-surface);
  border-radius: 999px;
}
.page-picker__item.is-active .page-picker__draft { background: rgba(255,255,255,0.14); color: #fff; }

/* Live preview slot — sits in the same middle-column grid cell as
   `.list`. Height pinned to the viewport so the iframe pane can scroll
   on its own without pushing the sidebars. */
.preview-slot {
  min-width: 0;
  height: calc(100vh - 160px);
  min-height: 600px;
  border-radius: 14px;
  overflow: hidden;
}

/* Toggle button — active state uses the ink background to make it
   obvious the editor is currently in preview mode. */
.web__preview-toggle { display: inline-flex; align-items: center; gap: 6px; }
.web__preview-toggle--on { background: var(--color-ink); color: #fff; border-color: var(--color-ink); }
.web__preview-toggle--on:hover { background: var(--color-graphite); }

/* Per-page SEO card at the top of the block editor */
.seo-card {
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 14px;
  margin-bottom: 16px;
  overflow: hidden;
}
.seo-card__head {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  cursor: pointer;
  list-style: none;
}
.seo-card__head::-webkit-details-marker { display: none; }
.seo-card__label {
  font-family: var(--font-body);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--color-fog);
  padding: 3px 8px;
  background: var(--color-surface);
  border-radius: 6px;
  flex-shrink: 0;
}
.seo-card__title {
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 600;
  color: var(--color-ink);
  flex-shrink: 0;
}
.seo-card__hint {
  flex: 1;
  min-width: 0;
  font-family: var(--font-body);
  font-size: 12px;
  color: var(--color-fog);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.seo-card__chev {
  color: var(--color-fog);
  transition: transform 0.15s ease;
  flex-shrink: 0;
}
.seo-card[open] .seo-card__chev { transform: rotate(180deg); color: var(--color-ink); }

.seo-card__body {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 0 16px 16px;
  border-top: 1px solid var(--color-hairline);
  padding-top: 14px;
}
.seo-field {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.seo-field__label {
  font-family: var(--font-body);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-fog);
}
.seo-field input,
.seo-field textarea {
  width: 100%;
  padding: 9px 44px 9px 12px;
  border: 1px solid var(--color-hairline);
  border-radius: 8px;
  font-family: var(--font-body);
  font-size: 14px;
  color: var(--color-ink);
  background: #fff;
  resize: vertical;
}
.seo-field input:focus,
.seo-field textarea:focus {
  outline: none;
  border-color: var(--color-ink);
}
.seo-field__counter {
  position: absolute;
  right: 10px;
  bottom: 8px;
  font-family: var(--font-mono);
  font-size: 10px;
  color: var(--color-fog);
  pointer-events: none;
}
.seo-field__counter--over { color: var(--color-danger); }

.empty { padding: 48px 32px; text-align: center; background: #fff; border: 1px dashed var(--color-hairline); border-radius: 14px; }
.empty__title { font-family: var(--font-display); font-size: 18px; font-weight: 600; color: var(--color-ink); }
.empty__hint { font-family: var(--font-body); font-size: 13px; color: var(--color-fog); margin-top: 4px; }

/* Inserter between blocks */
.inserter { display: flex; justify-content: center; padding: 4px 0; position: relative; }
.inserter__btn { padding: 4px 12px; background: transparent; border: 1px dashed transparent; border-radius: 8px; font-family: var(--font-body); font-size: 12px; color: var(--color-fog); cursor: pointer; opacity: 0; transition: opacity 0.15s ease; }
.list:hover .inserter__btn { opacity: 1; }
.inserter__btn:hover { border-color: var(--color-accent); color: var(--color-accent); background: #fff; opacity: 1; }
.inserter--open .inserter__btn { opacity: 1; background: var(--color-accent); border-color: var(--color-accent); color: #fff; }

/* Palette popover */
.palette { position: absolute; top: 100%; left: 50%; transform: translateX(-50%); z-index: 10; margin-top: 6px; padding: 8px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 12px; box-shadow: var(--shadow-lg); display: flex; flex-direction: column; gap: 2px; min-width: 300px; }
.palette--top { position: static; transform: none; margin: 12px auto 0; }
.palette__item { display: flex; align-items: center; gap: 12px; padding: 10px 12px; background: transparent; border: 0; border-radius: 8px; text-align: left; cursor: pointer; font-family: var(--font-body); }
.palette__item:hover { background: var(--color-surface); }
.palette__icon { width: 28px; height: 28px; border-radius: 6px; background: var(--color-surface); display: inline-flex; align-items: center; justify-content: center; font-size: 14px; color: var(--color-ink); flex-shrink: 0; }
.palette__label { display: flex; flex-direction: column; }
.palette__name { font-size: 13px; font-weight: 600; color: var(--color-ink); }
.palette__hint { font-size: 11px; color: var(--color-fog); }

/* Block card */
.block { display: flex; align-items: stretch; gap: 12px; padding: 16px 20px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 14px; cursor: pointer; transition: border-color 0.12s ease, box-shadow 0.12s ease; }
.block:hover { border-color: var(--color-mute); }
.block--selected { border-color: var(--color-ink); box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-ink) 8%, transparent); }
.block__handle { display: flex; flex-direction: column; gap: 2px; }
.block__arrow { width: 22px; height: 22px; border: 1px solid var(--color-hairline); background: #fff; border-radius: 6px; font-size: 10px; color: var(--color-fog); cursor: pointer; }
.block__arrow:hover:not(:disabled) { background: var(--color-ink); color: #fff; border-color: var(--color-ink); }
.block__arrow:disabled { opacity: 0.3; cursor: not-allowed; }
.block__body { flex: 1; min-width: 0; }
.block__type { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); }
.block__summary { font-family: var(--font-display); font-size: 15px; font-weight: 500; color: var(--color-ink); margin-top: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.block__delete { width: 28px; height: 28px; border: 1px solid var(--color-hairline); background: #fff; color: var(--color-fog); border-radius: 8px; font-size: 16px; cursor: pointer; align-self: center; flex-shrink: 0; }
.block__delete:hover { background: var(--color-danger); border-color: var(--color-danger); color: #fff; }
.block__duplicate {
  width: 28px;
  height: 28px;
  border: 1px solid var(--color-hairline);
  background: #fff;
  color: var(--color-fog);
  border-radius: 8px;
  cursor: pointer;
  align-self: center;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-right: 6px;
}
.block__duplicate:hover { background: var(--color-ink); border-color: var(--color-ink); color: #fff; }

/* ── Custom · AI block card ─────────────────────────────────
 * Visually marks any `customAi` block in the list so admins can
 * spot it at a glance. The treatment is a conic gradient border
 * (ink → accent → warm tangerine) via the padding-box / border-box
 * double-background trick, a soft inset tint, and an animated
 * sparkle on the eyebrow row. Slow animation on purpose — a 2.4s
 * breathe is noticeable on scan but doesn't distract. */
.block--ai {
  position: relative;
  border: 1.5px solid transparent;
  background:
    linear-gradient(#fff, #fff) padding-box,
    linear-gradient(135deg,
      var(--color-ink) 0%,
      var(--color-accent) 55%,
      var(--color-feature-tangerine) 100%) border-box;
  box-shadow: 0 1px 2px color-mix(in oklab, var(--color-ink) 4%, transparent);
}
.block--ai:hover {
  box-shadow: 0 8px 20px -10px color-mix(in oklab, var(--color-accent) 40%, transparent);
}
.block--ai.block--selected {
  box-shadow:
    0 0 0 3px color-mix(in oklab, var(--color-accent) 18%, transparent),
    0 8px 20px -12px color-mix(in oklab, var(--color-ink) 20%, transparent);
}
.block--ai .block__type {
  display: inline-flex;
  align-items: center;
  color: var(--color-ink);
}
.block--ai .block__type::before {
  content: "✦";
  display: inline-block;
  margin-right: 8px;
  color: var(--color-accent);
  font-size: 13px;
  line-height: 1;
  transform-origin: center;
  animation: block-ai-sparkle 2.4s ease-in-out infinite;
}
@keyframes block-ai-sparkle {
  0%, 100% { opacity: 1; transform: scale(1) rotate(0deg); }
  50% { opacity: 0.55; transform: scale(0.82) rotate(12deg); }
}
/* Respect the admin's reduce-motion preference — static sparkle
 * still carries the "this is AI" meaning without the animation. */
@media (prefers-reduced-motion: reduce) {
  .block--ai .block__type::before { animation: none; }
}

/* Inspector */
.inspector { padding: 20px 22px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 14px; position: sticky; top: 20px; display: flex; flex-direction: column; gap: 14px; max-height: calc(100vh - 60px); overflow-y: auto; }
.inspector__empty { text-align: center; padding: 20px 0; color: var(--color-fog); }
.inspector__empty-title { font-family: var(--font-display); font-size: 15px; font-weight: 600; color: var(--color-ink); }
.inspector__empty-hint { font-family: var(--font-body); font-size: 12px; margin-top: 4px; }

.inspector__head { padding-bottom: 12px; border-bottom: 1px solid var(--color-hairline); display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.inspector__head-text { min-width: 0; }
.inspector__label { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); }
.inspector__title { font-family: var(--font-display); font-size: 18px; font-weight: 600; color: var(--color-ink); margin-top: 4px; }
.inspector__reset { display: inline-flex; align-items: center; gap: 4px; padding: 6px 10px; background: transparent; border: 1px solid var(--color-hairline); border-radius: 6px; font-family: var(--font-body); font-size: 12px; font-weight: 500; color: var(--color-fog); cursor: pointer; white-space: nowrap; transition: color 0.12s ease, border-color 0.12s ease, background-color 0.12s ease; }
.inspector__reset:hover { color: var(--color-ink); border-color: var(--color-ink); background: var(--color-surface); }

.field { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.field__label { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-fog); }
/* `min-width: 0` + `max-width: 100%` are load-bearing — without them, a
 * flex item's default `min-width: auto` keeps it as wide as its intrinsic
 * content (placeholder text, selected option label), which blows the
 * narrow block-props inspector sidebar open horizontally. These rules
 * let every input in every block panel shrink to its flex basis. */
.field input, .field textarea, .field select { width: 100%; min-width: 0; max-width: 100%; padding: 10px 12px; border: 1px solid var(--color-hairline); border-radius: 8px; font-family: var(--font-body); font-size: 13px; color: var(--color-ink); background: #fff; resize: vertical; }
.field textarea { line-height: 1.5; }
.field__mono { font-family: var(--font-mono); font-size: 12px; }
.field input:focus, .field textarea:focus, .field select:focus { outline: none; border-color: var(--color-accent); box-shadow: 0 0 0 3px var(--color-accent-soft); }
.field__hint { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); }

.field__group { padding: 12px 14px; background: var(--color-surface); border-radius: 10px; display: flex; flex-direction: column; gap: 10px; }
.chip-picker { display: flex; flex-wrap: wrap; gap: 6px; }
.chip-picker__item { display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 999px; font-family: var(--font-body); font-size: 12px; font-weight: 500; color: var(--color-graphite); cursor: pointer; }
.chip-picker__item:has(input:checked) { background: var(--color-ink); color: #fff; border-color: var(--color-ink); font-weight: 600; }
.chip-picker__item input { appearance: none; margin: 0; }
.field__group-title { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); }
.customai-notes {
  padding: 10px 12px;
  background: var(--color-surface);
  border-radius: 10px;
  margin-bottom: 10px;
}
.customai-notes__label { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); }
.customai-notes p { margin: 4px 0 0; font-family: var(--font-body); font-size: 12px; color: var(--color-ink); line-height: 1.5; }

/* Segmented control inside the settings panel — used by blocks that need
 * a 2-way or 3-way picker (media type / content position / etc). Matches
 * the pill-tab styling used elsewhere in the CRM. */
.seg { display: inline-flex; padding: 3px; border-radius: 10px; background: var(--color-surface); border: 1px solid var(--color-hairline); gap: 2px; }
.seg__btn { padding: 7px 14px; border: 0; background: transparent; border-radius: 7px; font-family: var(--font-body); font-size: 12px; font-weight: 500; color: var(--color-fog); cursor: pointer; }
.seg__btn:hover:not(.seg__btn--active) { color: var(--color-ink); }
.seg__btn--active { background: #fff; color: var(--color-ink); font-weight: 600; box-shadow: 0 1px 2px rgba(10,10,11,0.08); }

/* Inline checkbox + label — lighter touch than the full switch-row for
 * single boolean opt-ins. */
.field--inline { flex-direction: row; align-items: flex-start; gap: 10px; }
.field--inline input[type="checkbox"] { width: 16px; height: 16px; margin-top: 2px; padding: 0; }
.field__inline-copy { display: flex; flex-direction: column; gap: 2px; }

/* Brief 106 — primary CTA at the top of the Join form block's right
 * rail that opens the full structure editor modal. */
.block-primary-cta {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  justify-content: center;
  min-height: 40px;
  padding: 10px 16px;
  box-sizing: border-box;
  background: var(--color-ink);
  color: #fff;
  border: 0;
  border-radius: 999px;
  font-family: var(--font-body);
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  margin-bottom: 4px;
  flex-shrink: 0;
  transition: background 0.12s ease;
}
.block-primary-cta:hover { background: var(--color-graphite); }
.block-primary-cta svg { flex-shrink: 0; }

/* Brief 105 — inline hint linking to Settings → Custom fields from the
 * Join form block editor. Keeps editors who come looking for the field
 * CRUD on the right rail from going in circles. */
.block-hint {
  margin-top: 8px;
  padding: 10px 12px;
  background: var(--color-surface);
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  font-family: var(--font-body);
  font-size: 12px;
  line-height: 1.5;
  color: var(--color-fog);
}
.block-hint strong { color: var(--color-ink); font-weight: 600; }
.block-hint__link {
  color: var(--color-ink);
  font-weight: 600;
  text-decoration: none;
  border-bottom: 1px solid var(--color-hairline);
}
.block-hint__link:hover { border-bottom-color: var(--color-ink); }

.switch-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.switch-row__label { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); }
.switch-row__hint { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); margin-top: 2px; max-width: 220px; }
.switch { width: 34px; height: 20px; padding: 2px; background: var(--color-hairline); border: 0; border-radius: 999px; cursor: pointer; display: flex; justify-content: flex-start; flex-shrink: 0; }
.switch.is-on { background: var(--color-ink); justify-content: flex-end; }
.switch__knob { width: 16px; height: 16px; border-radius: 999px; background: #fff; }

.gallery-item { display: flex; flex-direction: column; gap: 8px; padding: 12px; background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 10px; margin-top: 8px; min-width: 0; }
/* Rows wrap when the sidebar is narrower than the combined flex basis
 * of both inputs — stops the row from overflowing the panel edge. */
.gallery-item__row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.gallery-item__row > * { flex-basis: 0; }
.gallery-item textarea.gallery-item__alt { resize: vertical; min-height: 44px; font-family: var(--font-body); }
.gallery-item__alt { width: 100%; min-width: 0; max-width: 100%; padding: 8px 10px; border: 1px solid var(--color-hairline); border-radius: 8px; font-family: var(--font-body); font-size: 12px; color: var(--color-ink); background: #fff; }
.gallery-item__alt:focus { outline: none; border-color: var(--color-accent); box-shadow: 0 0 0 3px var(--color-accent-soft); }
.gallery-item__remove { align-self: flex-start; background: transparent; border: 0; padding: 0; font-family: var(--font-body); font-size: 12px; font-weight: 500; color: var(--color-danger); cursor: pointer; }
.gallery-item__remove:hover { text-decoration: underline; }
.pillar-slot { display: flex; flex-direction: column; gap: 10px; padding: 14px; background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 12px; margin-top: 10px; }
.pillar-slot__header { display: flex; align-items: center; gap: 8px; font-family: var(--font-body); font-size: 13px; color: var(--color-ink); }
.pillar-slot__dot { width: 8px; height: 8px; border-radius: 999px; display: inline-block; }
.gallery-add { margin-top: 10px; padding: 8px 12px; background: transparent; border: 1px dashed var(--color-hairline); border-radius: 8px; font-family: var(--font-body); font-size: 12px; color: var(--color-accent); cursor: pointer; }
.gallery-add:hover { background: var(--color-accent-soft); }

/* Tablet-ish: drop the inspector to the bottom, keep the pages sidebar. */
@media (max-width: 1279px) {
  .web__body { grid-template-columns: 200px 1fr; }
  .inspector { grid-column: 1 / -1; position: static; max-height: none; }
}

/* Phone: pages sidebar becomes a top scrollable row of chips.
 * Both Pages and Settings modes collapse to a single column; their
 * nav collapses to a horizontal, snap-scrolling chip row at the top.
 * The header also wraps so title + action buttons stack cleanly. */
@media (max-width: 767px) {
  .web { max-width: none; }
  .web__header { flex-direction: column; align-items: flex-start; gap: 10px; }
  .web__actions { flex-wrap: wrap; width: 100%; }

  .web__body,
  .web__body--settings,
  .web__body--compact { grid-template-columns: 1fr; }

  .pages-nav {
    position: static;
    flex-direction: row;
    align-items: center;
    gap: 6px;
    padding: 8px;
    overflow-x: auto;
    /* Nicer flick/snap feel on touch — row of chips reads as a
       navigator, not a broken column. */
    scroll-snap-type: x proximity;
    scrollbar-width: thin;
  }
  .pages-nav__head { display: none; }
  .pages-nav__list {
    flex-direction: row;
    flex-wrap: nowrap;
    flex: 1;
    gap: 6px;
  }
  .pages-nav__row { flex-shrink: 0; scroll-snap-align: start; }
  .pages-nav__item {
    white-space: nowrap;
    padding: 8px 12px;
  }
  .pages-nav__item-dot { display: none; }
  .pages-nav__add { flex-shrink: 0; margin-top: 0; padding: 8px 12px; }

  /* Settings panel on phone — no 780px cap, more vertical rhythm. */
  .web__settings-main { width: 100%; }
}

/* ── Custom-page modals ────────────────────────────────────── */
.page-modal { position: fixed; inset: 0; z-index: 200; background: rgba(10, 10, 11, 0.48); display: flex; align-items: center; justify-content: center; padding: 24px; }
.page-modal__card { width: 100%; max-width: 480px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 16px; overflow: hidden; box-shadow: 0 24px 64px rgba(10, 10, 11, 0.22); display: flex; flex-direction: column; }
.page-modal__card--danger { border-color: #FCA5A5; }
.page-modal__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; padding: 20px 22px 8px; }
.page-modal__eyebrow { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.16em; color: var(--color-fog); text-transform: uppercase; }
.page-modal__eyebrow--danger { color: var(--color-danger); }
.page-modal__title { font-family: var(--font-display); font-size: 20px; font-weight: 600; letter-spacing: -0.02em; color: var(--color-ink); margin: 4px 0 0; }
.page-modal__close { width: 30px; height: 30px; border-radius: 999px; background: var(--color-surface); border: 0; color: var(--color-ink); font-size: 18px; line-height: 1; cursor: pointer; padding: 0; flex-shrink: 0; display: inline-flex; align-items: center; gap: 6px; }
.page-modal__close:hover { background: var(--color-hairline); }
.page-modal__body { display: flex; flex-direction: column; gap: 14px; padding: 12px 22px 6px; }
.page-modal__field { display: flex; flex-direction: column; gap: 6px; }
.page-modal__label { display: inline-flex; align-items: center; gap: 8px; font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); }
.page-modal__label-lock { text-transform: none; letter-spacing: 0.02em; font-size: 11px; font-weight: 500; color: var(--color-mute); }
.page-modal__field input, .page-modal__field textarea { padding: 10px 12px; border: 1px solid var(--color-hairline); border-radius: 10px; font-family: var(--font-body); font-size: 14px; color: var(--color-ink); background: #fff; }
.page-modal__field input:focus, .page-modal__field textarea:focus { outline: none; border-color: var(--color-ink); box-shadow: 0 0 0 3px var(--color-surface); }
.page-modal__slug { display: flex; align-items: center; padding-left: 12px; border: 1px solid var(--color-hairline); border-radius: 10px; background: #fff; font-family: var(--font-mono); font-size: 14px; }
.page-modal__slug:focus-within { border-color: var(--color-ink); box-shadow: 0 0 0 3px var(--color-surface); }
.page-modal__slug--locked { background: var(--color-surface); color: var(--color-mute); }
.page-modal__slug-prefix { color: var(--color-fog); padding-right: 2px; }
.page-modal__slug input { flex: 1; border: 0 !important; box-shadow: none !important; padding: 10px 12px 10px 4px !important; font-family: var(--font-mono); }
.page-modal__slug input:disabled { color: var(--color-mute); background: transparent; }
.page-modal__hint { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); }
.page-modal__hint code { font-family: var(--font-mono); font-size: 11px; color: var(--color-ink); background: var(--color-surface); padding: 1px 6px; border-radius: 4px; }
.page-modal__hint--danger { color: var(--color-danger); font-weight: 600; }
.page-modal__hint--over { color: var(--color-danger); }
.page-modal__error { padding: 10px 12px; background: #FEE2E2; color: #991B1B; border-radius: 10px; font-family: var(--font-body); font-size: 13px; margin: 0; }
.page-modal__copy { font-family: var(--font-body); font-size: 13px; color: var(--color-graphite); line-height: 1.5; margin: 0; }
.page-modal__copy code { font-family: var(--font-mono); font-size: 12px; background: var(--color-surface); padding: 1px 6px; border-radius: 4px; }
.page-modal__copy--muted { color: var(--color-fog); font-size: 12px; }
.page-modal__foot { display: flex; align-items: center; justify-content: flex-end; gap: 10px; padding: 14px 22px 20px; border-top: 1px solid var(--color-hairline); margin-top: 10px; }
.page-modal .btn--primary { background: var(--color-ink); color: #fff; border: 0; padding: 9px 16px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; }
.page-modal .btn--primary:hover:not(:disabled) { background: var(--color-graphite); }
.page-modal .btn--primary:disabled { opacity: 0.5; cursor: not-allowed; }
.page-modal .btn--outline { background: transparent; color: var(--color-ink); border: 1px solid var(--color-hairline); padding: 9px 16px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; }
.page-modal .btn--outline:hover:not(:disabled) { background: var(--color-surface); }
.page-modal .btn--outline:disabled { opacity: 0.5; cursor: not-allowed; }
.page-modal .btn--danger { background: var(--color-danger); color: #fff; border: 0; padding: 9px 16px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; }
.page-modal .btn--danger:hover:not(:disabled) { background: #B91C1C; }
.page-modal .btn--danger:disabled { opacity: 0.5; cursor: not-allowed; }
</style>
