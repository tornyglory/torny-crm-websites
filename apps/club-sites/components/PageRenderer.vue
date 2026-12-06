<script setup lang="ts">
/**
 * Renders a public-site page from a CRM-published block layout, or falls
 * back to the calling page's default slot when no layout is published.
 *
 * The CRM's Website editor (brief 16) writes per-page layouts into
 * `site.pages[slug].blocks`. When that map has an entry, we hand each
 * block to `<BlockRenderer>` and provide the shared BlockContext so
 * data-hydrated blocks (`eventList`, `honourBoard`) can render real
 * data. Otherwise the page's hand-written fallback runs.
 *
 * Usage:
 *   <PageRenderer slug="membership">
 *     <template #default>  <!-- fallback template --> </template>
 *   </PageRenderer>
 */
import { BlockRenderer, BLOCK_CONTEXT_KEY, type Block, type BlockContext } from '@torny/content-blocks'
import type { PageSlug } from '~/server/utils/tornyApi'

const props = defineProps<{ slug: PageSlug }>()

const club = useClub()
const { data: site } = await useSite()
// Brief 105 — public custom facets. Hydrated once per tenant and
// fed into the BlockContext so the MembershipJoinFormBlock renders
// them under the Additional questions section.
const { facets: publicFacets } = usePublicFacets()
// Brief 106 — join form section overrides. The merged variant list
// drives per-section visibility on the public MembershipJoinFormBlock
// (admins can hide About you / Address / etc. from the modal).
const { variant: publicVariant } = useVariant()
// Venue packages — surface the hero images so VenueSpacesBlock can
// fall back to a package's hero when a space's own `imageUrl` is
// empty. Avoids admins having to re-upload the same image twice.
const { packages: publicVenuePackages } = useVenuePackages()

const blocks = computed<Block[] | null>(() => {
  const raw = site.value?.pages?.[props.slug]?.blocks
  return raw && raw.length > 0 ? (raw as unknown as Block[]) : null
})

/** Full-bleed blocks render edge-to-edge via negative margins — the
 *  wrapper's top padding leaves an awkward gap between the header and
 *  the hero. When the first block is one of these, kill the top padding
 *  so the hero sits flush against the nav. */
const FULL_BLEED_TYPES = new Set<string>([
  'hero',
  'fullBleedImage',
  'fullBleedMedia',
  'venueHireHero',
  'upcomingTournamentHero',
])
const flushTop = computed<boolean>(() => {
  const first = blocks.value?.[0]
  return first != null && FULL_BLEED_TYPES.has(first.type)
})

const accent = computed(() => site.value?.club.brand_primary ?? club.value?.brand_primary ?? '#2563EB')

// Brief 152 — site palette. Grabbed from either /site.club or the
// cached useClub() reference. Null keys mean "no override", so we
// only emit a CSS variable for keys that are actual hex strings.
// Falls back to an empty palette on pre-migration backends; the
// design-tokens defaults then rule.
interface SitePalette {
  ground?: string | null
  surface?: string | null
  ink?: string | null
  hairline?: string | null
  fog?: string | null
  [key: string]: string | null | undefined
}
const palette = computed<SitePalette>(() => {
  const siteP = (site.value?.club as { brand_palette?: SitePalette | null } | undefined)?.brand_palette
  const clubP = (club.value as { brand_palette?: SitePalette | null } | undefined)?.brand_palette
  return siteP ?? clubP ?? {}
})

/** Map `--color-*` CSS custom-property names to the palette keys the
 *  server sends. Any hex value → inline CSS variable. Null / missing
 *  → not emitted (design-tokens default wins). */
const paletteStyle = computed<Record<string, string>>(() => {
  const out: Record<string, string> = { '--brand': accent.value }

  // brand_primary → also override --color-accent + --color-accent-strong
  // so EVERY design-token consumer picks it up (not just the ~8 blocks
  // that read ctx.brandPrimary as --brand). Without this, setting
  // "Primary" to green only tints a handful of accent dots; with it,
  // buttons / links / highlights across every block respect the
  // choice. Mirrors the CRM editor preview's applyTheme behaviour.
  const bp = (site.value?.club.brand_primary ?? club.value?.brand_primary) as string | null | undefined
  if (bp) {
    out['--color-accent'] = bp
    out['--color-accent-strong'] = bp
  }
  // brand_accent → hover / strong variant. Independent from brand_primary
  // so a club with "green + burnt-orange" sees both.
  const ba = (site.value?.club as { brand_accent?: string | null } | undefined)?.brand_accent
    ?? (club.value as { brand_accent?: string | null } | undefined)?.brand_accent
  if (ba) {
    out['--color-accent-strong'] = ba
  }

  const p = palette.value
  if (p.ground)   out['--color-ground']   = p.ground
  if (p.surface)  out['--color-surface']  = p.surface
  if (p.ink)      out['--color-ink']      = p.ink
  if (p.hairline) out['--color-hairline'] = p.hairline
  if (p.fog)      out['--color-fog']      = p.fog
  return out
})

// Provide the block context so data-hydrated blocks work without any
// wiring at the page level. Non-data blocks ignore this.
provide(BLOCK_CONTEXT_KEY, computed<BlockContext>(() => ({
  brandPrimary: accent.value,
  // Prefer `clubId` over slug/subdomain when a block needs to filter
  // response data by tenant — the id is stable across brief-110 slug
  // drift and every endpoint that returns a `club` object.
  clubId: club.value?.id ?? site.value?.club?.id ?? null,
  // Brief 110 — two sibling keys. clubSlug is the venue-lookup key
  // (venue-packages / venue-availability); clubSubdomain is accepted
  // by every other public endpoint. Pre-brief-110 both resolved to the
  // same value; post-fix the ~2 drift clubs flip clubSlug to the
  // canonical slug and the subdomain lives here.
  clubSlug: club.value?.slug ?? site.value?.club?.slug ?? null,
  clubSubdomain: club.value?.subdomain ?? club.value?.slug ?? site.value?.club?.slug ?? null,
  events: site.value?.events_upcoming ?? [],
  honourEntries: site.value?.honour_board_recent ?? [],
  // Brief 150 — pass undefined through (not `?? []`) so ClubPillarsBlock
  // can tell "no tournaments right now" (empty array) apart from
  // "pre-migration host" (key absent) and fall back to its own fetch
  // only in the latter case.
  upcomingTournaments: site.value?.upcoming_tournaments as BlockContext['upcomingTournaments'],
  // Brief 152 — surface the palette on the context so blocks can
  // read it directly if they ever need to (none do today — the
  // paletteStyle on .page-blocks below handles it via CSS cascade).
  palette: palette.value,
  membershipTiers: site.value?.membership_tiers ?? [],
  cadence: site.value?.cadence ?? null,
  firstYearDiscount: site.value?.first_year_discount ?? false,
  contact: site.value?.contact ?? undefined,
  hours: site.value?.hours ?? [],
  customFacets: publicFacets.value ?? [],
  joinFormSections: publicVariant.value?.join_form_sections ?? [],
  venuePackages: publicVenuePackages.value ?? [],
})))
</script>

<template>
  <div
    v-if="blocks"
    class="page-blocks"
    :class="{ 'page-blocks--flush-top': flushTop }"
    :style="paletteStyle as any"
  >
    <BlockRenderer v-for="b in blocks" :key="b.id" :block="b" />
  </div>
  <slot v-else />
</template>

<style scoped>
.page-blocks {
  display: flex;
  flex-direction: column;
  /* Blocks stack flush — each block paints its own full-width background
     via the standard width: 100vw + margin-left: calc(50% - 50vw) escape,
     so there's no visual seam between consecutive sections even when
     they have different background tokens. In-flow blocks that DON'T
     escape (RichText, etc.) get the shared horizontal gutter from the
     padding below. */
  gap: 0;
  /* Container background matches the ground token so any leftover
     vertical space (e.g. above the first block on a short page) reads
     as the theme colour rather than browser white. */
  background: var(--color-ground);
  padding: 0 max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
}
/* Top-padding is zero by default so flush-top (hero) pages work; a page
   with no hero gets its own breathing room from the first block's own
   padding. */
.page-blocks--flush-top { padding-top: 0; }
</style>
