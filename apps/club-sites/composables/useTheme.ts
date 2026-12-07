// Injects the current club's brand accent, font pair, and style preset
// as CSS custom properties, and loads the pair's Google Fonts stylesheet
// in <head>.
//
// Reads `brand_primary` from the tenant-resolve club (synchronous in SSR)
// and `fonts` + `style` from the richer `/site` payload. Awaits `useSite()`
// so the head is populated before Nuxt serializes the SSR document.

import type { SiteColorScheme, SiteFonts, SiteStyle } from '~/server/utils/tornyApi'
import { getThemePreset, ROLE_CSS_VARS, type ThemeTokens } from '@torny/design-tokens'

interface SitePersonality {
  scale?: 'compact' | 'standard' | 'display' | null
  case?:  'sentence' | 'upper' | null
  [key: string]: string | null | undefined
}
interface SiteStructure {
  density?:        'tight' | 'standard' | 'airy' | null
  card_direction?: 'column' | 'row' | null
  [key: string]: string | null | undefined
}
interface SiteTheme {
  preset?: string | null
  overrides?: Record<string, string | null | undefined> | null
  // Brief 154 — personality + structure sub-objects.
  type_personality?: SitePersonality | null
  structure?: SiteStructure | null
}
interface SiteCustomTheme {
  slug: string
  name: string
  tokens: SiteTheme
  created_at?: string
}

/** Brief 154 — resolve a `preset` slug. If it matches a Torny preset
 *  slug (classic / navy / ...), use that directly. Otherwise, look it
 *  up in `customThemes` and unwrap to the custom theme's own token
 *  bundle. Recursive: if the unwrapped `tokens.preset` is itself a
 *  custom slug (which happens when a custom was saved while another
 *  custom was active), keep unwrapping until we hit a Torny slug. A
 *  depth guard prevents infinite loops on self-referencing cycles. */
function resolveTheme(theme: SiteTheme, customs: SiteCustomTheme[]): SiteTheme {
  const visited = new Set<string>()
  let current: SiteTheme = theme
  // Max 8 hops — far more than any admin would realistically chain.
  for (let i = 0; i < 8; i++) {
    const slug = current.preset ?? null
    if (!slug || visited.has(slug)) break
    const custom = customs.find((t) => t.slug === slug)
    if (!custom) break
    visited.add(slug)

    // Child (nested) wins at the base; current layer's own overrides
    // + personality + structure merge on top so an admin can fine-tune
    // a saved theme without having to re-save.
    const mergedOverrides: Record<string, string | null | undefined> = {
      ...(custom.tokens.overrides ?? {}),
      ...(current.overrides ?? {}),
    }
    const mergedPersonality: SitePersonality | null = (custom.tokens.type_personality || current.type_personality)
      ? { ...(custom.tokens.type_personality ?? {}), ...(current.type_personality ?? {}) }
      : null
    const mergedStructure: SiteStructure | null = (custom.tokens.structure || current.structure)
      ? { ...(custom.tokens.structure ?? {}), ...(current.structure ?? {}) }
      : null
    current = {
      preset: custom.tokens.preset ?? null,
      overrides: Object.keys(mergedOverrides).length ? mergedOverrides : null,
      type_personality: mergedPersonality,
      structure: mergedStructure,
    }
  }
  return current
}

/** Brief 154 — scale → CSS clamp() values for heading size families.
 *  Blocks reference `--heading-size-*` for responsive type; one axis
 *  controls the whole ramp. */
const TYPE_SCALE_MAP: Record<'compact' | 'standard' | 'display', { h1: string; h2: string; h3: string; h4: string; body: string }> = {
  compact:  { h1: 'clamp(28px, 4vw, 40px)', h2: 'clamp(22px, 3vw, 30px)', h3: 'clamp(18px, 2vw, 22px)', h4: '16px', body: '14px' },
  standard: { h1: 'clamp(36px, 5vw, 56px)', h2: 'clamp(26px, 3.5vw, 36px)', h3: 'clamp(20px, 2.4vw, 24px)', h4: '18px', body: '16px' },
  display:  { h1: 'clamp(48px, 7vw, 80px)', h2: 'clamp(34px, 5vw, 52px)', h3: 'clamp(24px, 3vw, 30px)', h4: '20px', body: '17px' },
}

const DENSITY_MAP: Record<'tight' | 'standard' | 'airy', string> = {
  tight:    '48px',
  standard: '72px',
  airy:     '112px',
}

/** Brief 153 — resolve club_theme (preset + overrides) to the full
 *  set of CSS variable declarations. Role tokens come first; legacy
 *  `--color-*` + `--brand` aliases are re-pointed at the resolved
 *  theme so chrome (SiteHeader / SiteFooter / SiteMobileDrawer) and
 *  any un-swept block tints consistently.
 *
 *  Brief 154 adds emission of `--type-scale-*`, `--heading-case`,
 *  `--section-density`, `--card-direction` from the shallow-merged
 *  `type_personality` + `structure` sub-objects. These are new hooks
 *  blocks can start consuming — not yet applied by every block. */
function themeDeclarations(rawTheme: SiteTheme, customs: SiteCustomTheme[]): string[] {
  const theme = resolveTheme(rawTheme, customs)
  const preset = getThemePreset(theme.preset ?? null)
  const overrides = theme.overrides ?? {}
  const resolved: ThemeTokens = { ...preset.tokens }
  for (const k of Object.keys(resolved) as (keyof ThemeTokens)[]) {
    const v = overrides[k]
    if (typeof v === 'string' && v.length > 0) resolved[k] = v
  }
  const decls: string[] = []
  for (const k of Object.keys(ROLE_CSS_VARS) as (keyof ThemeTokens)[]) {
    decls.push(`${ROLE_CSS_VARS[k]}: ${resolved[k]} !important;`)
  }
  decls.push(`--color-accent: ${resolved.accent} !important;`)
  decls.push(`--color-accent-strong: ${resolved.accentStrong} !important;`)
  decls.push(`--color-accent-ink: ${resolved.accentInk} !important;`)
  decls.push(`--brand: ${resolved.accent} !important;`)
  decls.push(`--color-ground: ${resolved.surfacePage} !important;`)
  decls.push(`--color-surface: ${resolved.surfaceRaised} !important;`)
  decls.push(`--color-ink: ${resolved.surfaceInk} !important;`)
  decls.push(`--color-hairline: ${resolved.border} !important;`)
  decls.push(`--color-fog: ${resolved.textMuted} !important;`)

  // Brief 154 — type personality.
  const scale = theme.type_personality?.scale ?? 'standard'
  const scaleMap = TYPE_SCALE_MAP[scale] ?? TYPE_SCALE_MAP.standard
  decls.push(`--heading-size-h1: ${scaleMap.h1} !important;`)
  decls.push(`--heading-size-h2: ${scaleMap.h2} !important;`)
  decls.push(`--heading-size-h3: ${scaleMap.h3} !important;`)
  decls.push(`--heading-size-h4: ${scaleMap.h4} !important;`)
  decls.push(`--body-size: ${scaleMap.body} !important;`)
  const headingCase = theme.type_personality?.case === 'upper' ? 'uppercase' : 'none'
  decls.push(`--heading-case: ${headingCase} !important;`)

  // Brief 154 — structure.
  const density = theme.structure?.density ?? 'standard'
  decls.push(`--section-density: ${DENSITY_MAP[density] ?? DENSITY_MAP.standard} !important;`)
  const cardDir = theme.structure?.card_direction === 'row' ? 'row' : 'column'
  decls.push(`--card-direction: ${cardDir} !important;`)

  return decls
}

function googleFontsHref(fonts: SiteFonts): string {
  const seen = new Set<string>()
  const params: string[] = []
  for (const font of [fonts.heading, fonts.body, fonts.mono]) {
    if (seen.has(font.family)) continue
    seen.add(font.family)
    params.push(`family=${encodeURIComponent(font.family)}:wght@${font.weights.join(';')}`)
  }
  // display=optional — see packages/design-tokens/src/fonts.css for the
  // full rationale. Short version: swap caused a visible "thin → bold"
  // FOUT on every page load; optional gives the font 100ms and either
  // uses it or stays on fallback for the whole page view (no mid-render
  // swap).
  return `https://fonts.googleapis.com/css2?${params.join('&')}&display=optional`
}

function cardBgVar(bg: SiteStyle['cards']['background']): string {
  return bg === 'ground' ? 'var(--color-ground)' : 'var(--color-surface)'
}
function cardBorderVar(border: SiteStyle['cards']['border']): string {
  return border === 'hairline' ? '1px solid var(--color-hairline)' : '1px solid transparent'
}
function cardShadowVar(shadow: SiteStyle['cards']['shadow']): string {
  return shadow === 'soft' ? '0 6px 16px -6px rgba(15, 23, 42, 0.15)' : 'none'
}

function styleDeclarations(style: SiteStyle): string[] {
  return [
    `--radius-xs: ${style.radius.xs}px !important;`,
    `--radius-sm: ${style.radius.sm}px !important;`,
    `--radius-md: ${style.radius.md}px !important;`,
    `--radius-lg: ${style.radius.lg}px !important;`,
    `--radius-pill: ${style.radius.pill}px !important;`,
    // Image radii shadow the general radii — Site Style now drives both,
    // so a preset's "sharp corners" feel applies to photos too (brief 82).
    `--image-radius-sm: ${style.radius.sm}px !important;`,
    `--image-radius-md: ${style.radius.md}px !important;`,
    `--image-radius-lg: ${style.radius.lg}px !important;`,
    `--card-bg: ${cardBgVar(style.cards.background)} !important;`,
    `--card-border: ${cardBorderVar(style.cards.border)} !important;`,
    `--card-shadow: ${cardShadowVar(style.cards.shadow)} !important;`,
    `--btn-radius: ${style.buttons.radius}px !important;`,
  ]
}

function colorSchemeDeclarations(scheme: SiteColorScheme): string[] {
  return Object.entries(scheme.tokens).map(
    ([key, value]) => `--color-${key}: ${value} !important;`,
  )
}

export async function useTheme() {
  const club = useClub()

  // Brief 153 — dropped the synchronous first-pass that emitted
  // `brand_primary` as `--color-accent`. It caused a visible clash:
  // the server + first client paint rendered buttons in the legacy
  // brand_primary (e.g. green), then the second pass resolved `/site`
  // and flipped them to the active theme (e.g. Navy amber). One
  // useHead now handles the whole resolve + theme cascade below.
  //
  // Awaiting `useSite()` here guarantees `site.value` is populated by
  // the time useHead below reads the computed on the server. Nuxt's
  // data cache dedupes by key, so the page-level `await useSite()`
  // reuses this call.
  const { data: site } = await useSite()

  // ── Latched sources ────────────────────────────────────────────
  // `useAsyncData` briefly flips `site.value` to `undefined` during
  // client-side nav even when `getCachedData` is in play (one reactive
  // tick between the previous key tearing down and the cache hit
  // replacing it). If useHead's computed reads the raw `site.value`,
  // those ticks:
  //   1. Drop fonts → <link> removed → browser evicts the webfont →
  //      text re-paints in system-ui (the "normal → bold" flash).
  //   2. Drop club_theme → themeDeclarations falls back to the
  //      "classic" preset for one tick → chrome accent flashes.
  //
  // Latching holds the last-known-good value so transient nulls can't
  // regress what's in <head>. Only overwritten when a non-nullish value
  // comes through — so a genuine theme change in the CRM still
  // propagates, but a Nuxt-cache-refresh null doesn't.
  const fonts = ref<SiteFonts | undefined>(site.value?.club?.fonts)
  const style = ref<SiteStyle | undefined>(site.value?.club?.style)
  const colorScheme = ref<SiteColorScheme | undefined>(site.value?.club?.color_scheme)
  const favicon = ref<string | null>(site.value?.club?.favicon_url ?? null)
  const latchedTheme = ref<SiteTheme | null>(
    (site.value?.club as { club_theme?: SiteTheme | null } | undefined)?.club_theme
      ?? (club.value as { club_theme?: SiteTheme | null } | undefined)?.club_theme
      ?? null,
  )
  // Brief 154 — the admin's saved theme bundles. Needed by
  // themeDeclarations to unwrap a custom-slug preset. Latched for the
  // same reason as fonts/theme.
  const latchedCustoms = ref<SiteCustomTheme[]>(
    (site.value?.club as { custom_themes?: SiteCustomTheme[] | null } | undefined)?.custom_themes
      ?? (club.value as { custom_themes?: SiteCustomTheme[] | null } | undefined)?.custom_themes
      ?? [],
  )

  watch(() => site.value?.club?.fonts, (v) => { if (v) fonts.value = v })
  watch(() => site.value?.club?.style, (v) => { if (v) style.value = v })
  watch(() => site.value?.club?.color_scheme, (v) => { if (v) colorScheme.value = v })
  watch(() => site.value?.club?.favicon_url, (v) => { if (v) favicon.value = v })
  watch(
    () => (site.value?.club as { club_theme?: SiteTheme | null } | undefined)?.club_theme
      ?? (club.value as { club_theme?: SiteTheme | null } | undefined)?.club_theme,
    (v) => { if (v) latchedTheme.value = v },
  )
  watch(
    () => (site.value?.club as { custom_themes?: SiteCustomTheme[] | null } | undefined)?.custom_themes,
    (v) => { if (v) latchedCustoms.value = v },
  )

  // Single source of truth — assembled once, consumed by both the
  // SSR useHead path below AND the layout-template body nodes.
  const themeCss = computed<string>(() => {
    const declarations: string[] = []

    const f = fonts.value
    if (f) {
      declarations.push(`--font-display: '${f.heading.family}', system-ui, sans-serif !important;`)
      declarations.push(`--font-body: '${f.body.family}', system-ui, sans-serif !important;`)
      declarations.push(`--font-mono: '${f.mono.family}', ui-monospace, monospace !important;`)
    }

    const s = style.value
    if (s) declarations.push(...styleDeclarations(s))

    // Colour scheme first (the preset palette) so per-club brand
    // overrides below have the final word. Without this order, both
    // sets of declarations used !important and the scheme — later in
    // the list — won, which is why admin-picked Primary/Accent values
    // weren't reaching the CTA buttons.
    const cs = colorScheme.value
    if (cs) declarations.push(...colorSchemeDeclarations(cs))

    // Brief 153 — ALWAYS emit the resolved theme from the latched
    // ref so every navigation renders with the theme from the first
    // paint. Latching stops the nav-change flash where the preset
    // briefly falls back to "classic" during a Nuxt data-cache
    // refresh tick.
    const theme = latchedTheme.value
    declarations.push(...themeDeclarations(theme ?? { preset: null, overrides: null }, latchedCustoms.value))

    // Legacy brand_primary override — only when NO theme is saved.
    // Lets pre-brief-153 clubs on just brand_primary keep their look
    // without having to pick a theme. When a theme IS saved, it wins.
    const hasTheme = !!theme && (
      theme.preset != null
      || (theme.overrides != null && Object.keys(theme.overrides).length > 0)
    )
    if (!hasTheme) {
      const primary = club.value?.brand_primary
      if (primary) {
        declarations.push(`--color-accent: ${primary} !important;`)
        declarations.push(`--accent: ${primary} !important;`)
        declarations.push(`--brand: ${primary} !important;`)
      }
      const accentOverride = site.value?.club?.brand_accent
      if (accentOverride) declarations.push(`--color-accent-strong: ${accentOverride} !important;`)
    }

    return `:root { ${declarations.join(' ')} }`
  })

  const fontsHref = computed<string | null>(() => {
    const f = fonts.value
    return f ? googleFontsHref(f) : null
  })

  // SSR path — populates <head> for the initial render so a hard
  // refresh paints with the correct theme. On client-side navigation,
  // the layout-template nodes (see layouts/default.vue) are the
  // source of truth; they sit in the body, outlive every route, and
  // can't be torn down by unhead's diffing.
  useHead({
    link: computed(() => {
      const links: Array<Record<string, string>> = []
      const href = fontsHref.value
      if (href) {
        links.push({ key: 'torny-fonts-preconnect', rel: 'preconnect', href: 'https://fonts.googleapis.com' })
        links.push({ key: 'torny-fonts-preconnect-gstatic', rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: 'anonymous' })
        links.push({ key: 'torny-fonts', rel: 'stylesheet', href })
      }
      if (favicon.value) links.push({ key: 'torny-favicon', rel: 'icon', href: favicon.value })
      return links
    }),
    style: computed(() => [{ key: 'torny-theme', innerHTML: themeCss.value }]),
  })

  /** Resolved `--surface-page` for the active theme, used by the layout
   *  as the <meta name="theme-color"> value. iOS Safari tints the
   *  status bar + home indicator with this — picking the rendered page
   *  background means the status bar reads as a seamless continuation
   *  of the page, not a leftover `brand_primary` value from a theme the
   *  admin already changed. */
  const themeColor = computed<string>(() => {
    const raw = latchedTheme.value ?? { preset: null, overrides: null }
    const resolved = resolveTheme(raw, latchedCustoms.value)
    const preset = getThemePreset(resolved.preset ?? null)
    const override = resolved.overrides?.surfacePage
    return (typeof override === 'string' && override.length > 0) ? override : preset.tokens.surfacePage
  })

  return { themeCss, fontsHref, themeColor }
}
