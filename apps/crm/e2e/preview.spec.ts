import { test, expect, type ConsoleMessage } from '@playwright/test'

/**
 * Preview iframe smoke test.
 *
 * Visits /preview.html directly (no sign-in required — preview is
 * served from the CRM origin as a public static asset) and posts a
 * layout containing one of every block type the content-blocks package
 * exports. Asserts:
 *
 *   1. The preview mounts without console errors or page errors.
 *   2. Every block ends up in the DOM via its data-preview-block wrapper.
 *   3. Posting a theme + context first (then the layout) doesn't throw.
 *
 * This stops silent block regressions — the kind where someone adds a
 * new required prop to a block but forgets to update the inspector's
 * default, so the preview silently renders a broken card on prod. Same
 * guard as the CRM smoke suite's console-error-policy, scoped to the
 * preview iframe.
 */

function isAllowedConsoleMessage(msg: ConsoleMessage): boolean {
  const text = msg.text()
  if (text.includes('[vite]')) return true
  if (text.includes('You are running a development build of Vue')) return true
  // sanitize-html pulls Node builtins; benign in-browser warnings that
  // the public site + CRM both already emit. Documented in ship 3 day 1.
  if (text.includes('has been externalized for browser compatibility')) return true
  // Blocks that hydrate from public endpoints (MembersSearch,
  // TournamentSearch, VenuePackages, etc.) fire real network requests
  // on mount. In this smoke the club slug is synthetic so every
  // request returns 404 — which is correct behaviour, not a bug. The
  // blocks handle the 404 and render an empty/error state. Ignore the
  // noise; real console errors (Vue warnings, uncaught exceptions,
  // sanitizer failures) still surface.
  if (text.includes('Failed to load resource')) return true
  return false
}

const PREVIEW_ORIGIN_TAG = 'torny.preview'

/** Minimal-but-valid props per block type. Required fields only; blocks
 *  with heavy context dependencies (events, honour entries, membership
 *  tiers) receive empty arrays and should render their empty state. */
const BLOCKS_SPEC: Array<{ type: string; props: Record<string, unknown> }> = [
  { type: 'hero', props: { heading: 'Welcome' } },
  { type: 'richText', props: { html: '<p>Rich text.</p>' } },
  { type: 'eventList', props: { heading: 'Events' } },
  { type: 'eventsCalendar', props: { heading: 'Calendar' } },
  { type: 'honourBoard', props: { heading: 'Honour board' } },
  { type: 'honourBoardSearch', props: { heading: 'Search honour board' } },
  { type: 'tournamentSearch', props: { heading: 'Search tournaments' } },
  { type: 'upcomingTournamentsList', props: { heading: 'Upcoming' } },
  { type: 'upcomingTournamentHero', props: {} },
  { type: 'membersSearch', props: { heading: 'Meet the club' } },
  { type: 'membershipJoinForm', props: { heading: 'Join the club' } },
  { type: 'peopleGrid', props: { heading: 'People', people: [] } },
  { type: 'venueHireHero', props: { heading: 'Hire the venue' } },
  { type: 'venueSpaces', props: { heading: 'Spaces', spaces: [] } },
  { type: 'venuePackages', props: { heading: 'Packages', packages: [] } },
  { type: 'venueBooking', props: { heading: 'Book', packages: [] } },
  { type: 'gallery', props: { heading: 'Gallery', images: [] } },
  { type: 'bistroMenu', props: { heading: 'Bistro', menus: [] } },
  { type: 'sponsors', props: { heading: 'Sponsors', sponsors: [] } },
  { type: 'contactForm', props: { heading: 'Contact us' } },
  { type: 'membershipCta', props: { heading: 'Join' } },
  { type: 'ctaBanner', props: { heading: 'CTA' } },
  { type: 'mediaSplit', props: { heading: 'Split' } },
  { type: 'sectionTitle', props: { heading: 'Section' } },
  { type: 'pullQuote', props: { quote: 'A short quote.' } },
  { type: 'featureGrid', props: { heading: 'Features', items: [] } },
  { type: 'faqAccordion', props: { heading: 'FAQ', items: [] } },
  { type: 'fullBleedImage', props: {} },
  { type: 'fullBleedMedia', props: {} },
  { type: 'timeline', props: { heading: 'Timeline', milestones: [] } },
  { type: 'twoColumn', props: {} },
  { type: 'divider', props: { style: 'hairline' } },
  // customAi carries an html body that renders via sanitizer — safe
  // string keeps the preview path clean.
  { type: 'customAi', props: { html: '<p>Custom block.</p>' } },
]

test.describe('preview iframe smoke', () => {
  test('every block type mounts without console errors', async ({ page }) => {
    const errors: string[] = []
    page.on('console', (msg) => {
      if (msg.type() !== 'error') return
      if (isAllowedConsoleMessage(msg)) return
      errors.push(msg.text())
    })
    page.on('pageerror', (err) => { errors.push(err.message) })

    await page.goto('/preview.html')
    // Wait for the Vue app to mount.
    await page.waitForSelector('#preview-root')

    // Build the layout — give each block a deterministic id so we can
    // assert on it below.
    const blocks = BLOCKS_SPEC.map((spec, i) => ({
      id: `smoke-${i}-${spec.type}`,
      type: spec.type,
      props: spec.props,
    }))

    // Post theme + context so blocks render against a realistic
    // environment, then the layout.
    await page.evaluate(({ tag, blocks }) => {
      window.postMessage({
        kind: 'theme',
        origin: tag,
        brandPrimary: '#2563EB',
      }, '*')
      window.postMessage({
        kind: 'context',
        origin: tag,
        context: {
          brandPrimary: '#2563EB',
          clubId: 1,
          clubSlug: 'smoke-club',
          clubSubdomain: 'smoke-club',
          events: [],
          honourEntries: [],
          membershipTiers: [],
          cadence: 'annual',
          firstYearDiscount: false,
          contact: null,
          hours: [],
          customFacets: [],
          joinFormSections: [],
        },
      }, '*')
      window.postMessage({
        kind: 'layout',
        origin: tag,
        blocks,
        selectedBlockId: null,
      }, '*')
    }, { tag: PREVIEW_ORIGIN_TAG, blocks })

    // Give Vue a beat to render everything.
    await page.waitForLoadState('networkidle')

    // Assert every block rendered a wrapper.
    for (const block of blocks) {
      const wrapper = await page.$(`[data-preview-block="${block.id}"]`)
      expect(wrapper, `block ${block.type} (${block.id}) should render a wrapper`).not.toBeNull()
    }

    // No console errors from the preview or any of the mounted blocks.
    expect(errors, `console errors in the preview:\n${errors.join('\n')}`).toEqual([])
  })
})
