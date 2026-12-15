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
import { getThemePreset, ROLE_CSS_VARS, type ThemeTokens } from '@torny/design-tokens'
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
/** Darken a sRGB hex by shifting its OKLCH lightness channel. Keeps
 *  hue + chroma so a green stays a green (just deeper), a burgundy
 *  stays a burgundy. Used to auto-derive the hover / strong variant
 *  from the admin's single brand-colour pick — no more "pick two
 *  unrelated accents and get chaotic hovers" footgun. Returns the
 *  input unchanged on an un-parseable hex. */
function darkenOklch(hex: string, deltaL = 0.12): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return hex
  const int = parseInt(m[1]!, 16)
  const r = ((int >> 16) & 0xff) / 255
  const g = ((int >>  8) & 0xff) / 255
  const b = ( int        & 0xff) / 255
  // sRGB → linear
  const toLin = (c: number) => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  const rl = toLin(r), gl = toLin(g), bl = toLin(b)
  // linear sRGB → OKLab (Björn Ottosson's matrices)
  const l_ = Math.cbrt(0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl)
  const m_ = Math.cbrt(0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl)
  const s_ = Math.cbrt(0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl)
  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_
  const A = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  // Shift L down. Clamp to [0, 1].
  const Ld = Math.max(0, Math.min(1, L - deltaL))
  // OKLab → linear sRGB
  const l2 = Ld + 0.3963377774 * A + 0.2158037573 * B
  const m2 = Ld - 0.1055613458 * A - 0.0638541728 * B
  const s2 = Ld - 0.0894841775 * A - 1.2914855480 * B
  const l3 = l2 * l2 * l2
  const m3 = m2 * m2 * m2
  const s3 = s2 * s2 * s2
  const rlD =  4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3
  const glD = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3
  const blD = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3
  // linear → sRGB
  const toSrgb = (c: number) => c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
  const rC = Math.max(0, Math.min(1, toSrgb(rlD)))
  const gC = Math.max(0, Math.min(1, toSrgb(glD)))
  const bC = Math.max(0, Math.min(1, toSrgb(blD)))
  const toHex = (c: number) => Math.round(c * 255).toString(16).padStart(2, '0')
  return `#${toHex(rC)}${toHex(gC)}${toHex(bC)}`.toUpperCase()
}

// Brief 153 — resolve the club's theme (preset + overrides).
// Brief 154 — handle custom-theme chains (preset slug can reference a
// customThemes[].slug on the same club, which itself references another
// custom or a Torny preset). resolveThemeChain walks until it hits a
// Torny slug or runs out of hops.
//
// Each key is a role token; the resolved value is what we emit as a
// CSS variable INLINE on .page-blocks (higher specificity than
// useTheme's :root style tag, so blocks inside page-blocks always read
// the fully-resolved value — not whatever :root happens to say).
interface SiteTheme {
  preset?: string | null
  overrides?: Record<string, string | null | undefined> | null
}
interface SiteCustomTheme {
  slug: string
  name: string
  tokens: SiteTheme
}
const theme = computed<SiteTheme>(() => {
  const siteT = (site.value?.club as { club_theme?: SiteTheme | null } | undefined)?.club_theme
  const clubT = (club.value as { club_theme?: SiteTheme | null } | undefined)?.club_theme
  return siteT ?? clubT ?? {}
})
const customs = computed<SiteCustomTheme[]>(() => {
  const siteC = (site.value?.club as { custom_themes?: SiteCustomTheme[] | null } | undefined)?.custom_themes
  const clubC = (club.value as { custom_themes?: SiteCustomTheme[] | null } | undefined)?.custom_themes
  return siteC ?? clubC ?? []
})
const resolvedTheme = computed<ThemeTokens>(() => {
  // Walk the chain up to 8 hops with a visited-set cycle guard —
  // identical to useTheme.ts so chrome + blocks always agree.
  let currentSlug = theme.value.preset ?? null
  let mergedOverrides: Record<string, string | null | undefined> = { ...(theme.value.overrides ?? {}) }
  const visited = new Set<string>()
  const list = customs.value
  for (let i = 0; i < 8; i++) {
    if (!currentSlug || visited.has(currentSlug)) break
    const custom = list.find((t) => t.slug === currentSlug)
    if (!custom) break
    visited.add(currentSlug)
    // Parent overrides are the base; live/higher layers already in
    // mergedOverrides win on top. Mirrors useTheme's render cascade.
    mergedOverrides = { ...(custom.tokens.overrides ?? {}), ...mergedOverrides }
    currentSlug = custom.tokens.preset ?? null
  }
  const preset = getThemePreset(currentSlug)
  const out: ThemeTokens = { ...preset.tokens }
  for (const k of Object.keys(out) as (keyof ThemeTokens)[]) {
    const v = mergedOverrides[k]
    if (typeof v === 'string' && v.length > 0) out[k] = v
  }
  return out
})

const paletteStyle = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {}

  // Brief 153 — role tokens derived from the theme. Emitted whether
  // or not the club explicitly saved a theme, because every club gets
  // the "classic" preset by default.
  const rt = resolvedTheme.value
  for (const k of Object.keys(ROLE_CSS_VARS) as (keyof ThemeTokens)[]) {
    out[ROLE_CSS_VARS[k]] = rt[k]
  }

  // Theme is canonical: the theme's accent wins over legacy
  // brand_primary. Emit the legacy `--brand` + `--color-accent` + friends
  // from the theme too so the chrome (SiteHeader / Footer) and any
  // un-swept block still tints correctly. Without this, --accent is
  // navy-orange but --color-accent stays whatever brand_primary was,
  // so the nav "Join the club" button fights the theme.
  out['--brand'] = rt.accent
  out['--color-accent'] = rt.accent
  out['--color-accent-strong'] = rt.accentStrong
  out['--color-accent-ink'] = rt.accentInk

  // Legacy escape hatch — if a club has brand_primary set AND no
  // theme has been saved yet (preset absent, no overrides), honour the
  // legacy pick so pre-brief-153 clubs don't suddenly go navy. When a
  // theme IS active, the theme wins.
  const hasTheme = theme.value.preset != null || (theme.value.overrides != null && Object.keys(theme.value.overrides).length > 0)
  if (!hasTheme) {
    const bp = (site.value?.club.brand_primary ?? club.value?.brand_primary) as string | null | undefined
    if (bp) {
      out['--color-accent'] = bp
      out['--color-accent-strong'] = darkenOklch(bp, 0.12)
      out['--brand'] = bp
    }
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
  }

  // Theme is active OR legacy fallback — always sync the legacy
  // --color-* values to the role tokens so chrome + un-swept blocks
  // theme too. Role tokens already emitted above; these are the back-
  // compat alias writes.
  out['--color-ink'] = out['--color-ink'] ?? rt.surfaceInk
  out['--color-ground'] = out['--color-ground'] ?? rt.surfacePage
  out['--color-surface'] = out['--color-surface'] ?? rt.surfaceRaised
  out['--color-hairline'] = out['--color-hairline'] ?? rt.border
  out['--color-fog'] = out['--color-fog'] ?? rt.textMuted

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
  // Brief 153 — same pattern for the richer theme model.
  theme: theme.value,
  membershipTiers: site.value?.membership_tiers ?? [],
  cadence: site.value?.cadence ?? null,
  firstYearDiscount: site.value?.first_year_discount ?? false,
  contact: site.value?.contact ?? undefined,
  hours: site.value?.hours ?? [],
  // Brief 167 — named profiles the OpeningHoursBlock reads when its
  // `hoursProfile` prop is set. Empty object = club has no profiles.
  hoursProfiles: site.value?.hours_profiles ?? {},
  // Brief 155 §3 — clubhouse wall-clock tz. Always a string on live
  // sites (NOT NULL DEFAULT 'Pacific/Auckland' on clubs_data); keep
  // the ?? null on the FE so pre-migration payloads still parse.
  timezone: (site.value as { timezone?: string | null } | null)?.timezone ?? null,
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
