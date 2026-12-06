// Injects the current club's brand accent, font pair, and style preset
// as CSS custom properties, and loads the pair's Google Fonts stylesheet
// in <head>.
//
// Reads `brand_primary` from the tenant-resolve club (synchronous in SSR)
// and `fonts` + `style` from the richer `/site` payload. Awaits `useSite()`
// so the head is populated before Nuxt serializes the SSR document.

import type { SiteColorScheme, SiteFonts, SiteStyle } from '~/server/utils/tornyApi'
import { getThemePreset, ROLE_CSS_VARS, type ThemeTokens } from '@torny/design-tokens'

interface SiteTheme {
  preset?: string | null
  overrides?: Record<string, string | null | undefined> | null
}

/** Brief 153 — resolve club_theme (preset + overrides) to the full
 *  set of CSS variable declarations. Role tokens come first; legacy
 *  `--color-*` + `--brand` aliases are re-pointed at the resolved
 *  theme so chrome (SiteHeader / SiteFooter / SiteMobileDrawer) and
 *  any un-swept block tints consistently. */
function themeDeclarations(theme: SiteTheme): string[] {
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
  return `https://fonts.googleapis.com/css2?${params.join('&')}&display=swap`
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

  // Synchronous first pass — emits the admin's `brand_primary` as the
  // accent override from the resolve payload (sync on SSR), BEFORE the
  // `useSite()` await below. Prevents the FOUC where buttons flash the
  // tokens.css default (`#2563EB`) between SSR and the client hydration
  // that resolves `/site`. The richer palette/style/fonts overrides
  // still land in the second useHead pass below once `/site` settles.
  useHead({
    style: computed(() => {
      const declarations: string[] = []
      const primary = club.value?.brand_primary
      if (primary) {
        declarations.push(`--color-accent: ${primary} !important;`)
        // Many block CTAs read `--color-accent-strong`; without an
        // override they'd cling to the tokens.css blue (`#1E40AF`).
        // Mirror the primary so the moment-of-paint uses the admin
        // pick — the brand_accent override below (if set) still
        // takes precedence when `/site` resolves.
        declarations.push(`--color-accent-strong: ${primary} !important;`)
      }
      if (declarations.length === 0) return []
      return [{ innerHTML: `:root { ${declarations.join(' ')} }` }]
    }),
  })

  // Awaiting `useSite()` here guarantees `site.value` is populated by the
  // time useHead below reads the computed on the server. Nuxt's data cache
  // dedupes by key, so the page-level `await useSite()` reuses this call.
  const { data: site } = await useSite()

  const fonts = computed<SiteFonts | undefined>(() => site.value?.club?.fonts)
  const style = computed<SiteStyle | undefined>(() => site.value?.club?.style)
  const colorScheme = computed<SiteColorScheme | undefined>(() => site.value?.club?.color_scheme)

  const favicon = computed<string | null>(() => site.value?.club?.favicon_url ?? null)

  useHead({
    link: computed(() => {
      const links: Array<Record<string, string>> = []
      const f = fonts.value
      if (f) links.push({ rel: 'stylesheet', href: googleFontsHref(f) })
      if (favicon.value) links.push({ rel: 'icon', href: favicon.value })
      return links
    }),
    style: computed(() => {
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

      // Brief 153 — theme wins over the legacy brand_primary / brand_accent.
      // If a theme is saved, emit the whole role-token + legacy-alias
      // bundle so chrome AND un-swept blocks follow the theme. When no
      // theme is set, fall back to the legacy brand_primary override.
      const theme = (site.value?.club as { club_theme?: SiteTheme | null } | undefined)?.club_theme
        ?? (club.value as { club_theme?: SiteTheme | null } | undefined)?.club_theme
        ?? null
      const hasTheme = !!theme && (
        theme.preset != null
        || (theme.overrides != null && Object.keys(theme.overrides).length > 0)
      )
      if (hasTheme) {
        declarations.push(...themeDeclarations(theme!))
      } else {
        const primary = club.value?.brand_primary
        if (primary) declarations.push(`--color-accent: ${primary} !important;`)
        // Brief 81: secondary-accent override. Lands on --color-accent-strong
        // (used by primary CTA buttons across the blocks) so admins see
        // their accent on every page's main action.
        const accent = site.value?.club?.brand_accent
        if (accent) declarations.push(`--color-accent-strong: ${accent} !important;`)
      }

      if (declarations.length === 0) return []
      return [{ innerHTML: `:root { ${declarations.join(' ')} }` }]
    }),
  })
}
