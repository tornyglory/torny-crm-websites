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

  watch(() => site.value?.club?.fonts, (v) => { if (v) fonts.value = v })
  watch(() => site.value?.club?.style, (v) => { if (v) style.value = v })
  watch(() => site.value?.club?.color_scheme, (v) => { if (v) colorScheme.value = v })
  watch(() => site.value?.club?.favicon_url, (v) => { if (v) favicon.value = v })
  watch(
    () => (site.value?.club as { club_theme?: SiteTheme | null } | undefined)?.club_theme
      ?? (club.value as { club_theme?: SiteTheme | null } | undefined)?.club_theme,
    (v) => { if (v) latchedTheme.value = v },
  )

  useHead({
    link: computed(() => {
      const links: Array<Record<string, string>> = []
      const f = fonts.value
      // Stable keys so Nuxt reuses the same <link> element across
      // client navigations instead of tearing down + recreating.
      // Teardown is what causes the FOUT where the font briefly
      // falls back to system-ui on a /events → /tournaments hop.
      if (f) {
        const href = googleFontsHref(f)
        // Preconnect + preload the Google Fonts CSS so it's requested
        // at highest priority on first paint — reduces FOUT window
        // even in dev-mode HMR scenarios where Vite re-processes the
        // page component's scoped CSS on navigation.
        links.push({ key: 'torny-fonts-preconnect', rel: 'preconnect', href: 'https://fonts.googleapis.com' })
        links.push({ key: 'torny-fonts-preconnect-gstatic', rel: 'preconnect', href: 'https://fonts.gstatic.com', crossorigin: 'anonymous' })
        links.push({ key: 'torny-fonts', rel: 'stylesheet', href })
      }
      if (favicon.value) links.push({ key: 'torny-favicon', rel: 'icon', href: favicon.value })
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

      // Brief 153 — ALWAYS emit the resolved theme (role tokens +
      // legacy aliases) so every navigation renders with the theme
      // from the first paint. Reads from `latchedTheme`, not
      // `site.value?.club?.club_theme` directly — latching stops the
      // nav-change flash where the preset briefly falls back to
      // "classic" during a Nuxt data-cache refresh tick.
      const theme = latchedTheme.value
      declarations.push(...themeDeclarations(theme ?? { preset: null, overrides: null }))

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

      // Always emit SOMETHING so the <style> tag never empties between
      // navigations — the stable `key` + non-empty innerHTML keeps
      // Nuxt from tearing it down + recreating on every route change
      // (which is what was causing the grey-flash on client navigation).
      return [{ key: 'torny-theme', innerHTML: `:root { ${declarations.join(' ')} }` }]
    }),
  })
}
