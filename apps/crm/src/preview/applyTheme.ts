/**
 * Preview-document theme applicator.
 *
 * Mirrors the logic in `apps/club-sites/composables/useTheme.ts` so the
 * preview iframe renders blocks against the same tokens, fonts, and
 * style preset as the live public site.
 *
 * Two surfaces touched per call:
 *   1. A single <style id="preview-theme"> tag on document.head —
 *      overwritten in full every time so stale declarations can't pile
 *      up across edits.
 *   2. A single <link id="preview-fonts"> stylesheet pointed at
 *      Google Fonts css2 for the current pair. Swapped only when the
 *      href changes so we don't retrigger font loads per edit.
 *   3. `data-image-style` body attribute (brief 79) so image-treatment
 *      CSS vars pick up the admin's chosen preset.
 */
import { getThemePreset, ROLE_CSS_VARS, type ThemeTokens } from '@torny/design-tokens'
import type {
  HostThemeMessage,
  PreviewFontsSpec,
  PreviewStyleSpec,
  PreviewColorSchemeSpec,
} from './protocol'

function googleFontsHref(fonts: PreviewFontsSpec): string {
  const seen = new Set<string>()
  const params: string[] = []
  for (const font of [fonts.heading, fonts.body, fonts.mono]) {
    if (seen.has(font.family)) continue
    seen.add(font.family)
    params.push(
      `family=${encodeURIComponent(font.family)}:wght@${font.weights.join(';')}`,
    )
  }
  return `https://fonts.googleapis.com/css2?${params.join('&')}&display=swap`
}

function cardBgVar(bg: PreviewStyleSpec['cards']['background']): string {
  return bg === 'ground' ? 'var(--color-ground)' : 'var(--color-surface)'
}
function cardBorderVar(border: PreviewStyleSpec['cards']['border']): string {
  return border === 'hairline'
    ? '1px solid var(--color-hairline)'
    : '1px solid transparent'
}
function cardShadowVar(shadow: PreviewStyleSpec['cards']['shadow']): string {
  return shadow === 'soft' ? '0 6px 16px -6px rgba(15, 23, 42, 0.15)' : 'none'
}

function styleDeclarations(style: PreviewStyleSpec): string[] {
  return [
    `--radius-xs: ${style.radius.xs}px !important;`,
    `--radius-sm: ${style.radius.sm}px !important;`,
    `--radius-md: ${style.radius.md}px !important;`,
    `--radius-lg: ${style.radius.lg}px !important;`,
    `--radius-pill: ${style.radius.pill}px !important;`,
    `--image-radius-sm: ${style.radius.sm}px !important;`,
    `--image-radius-md: ${style.radius.md}px !important;`,
    `--image-radius-lg: ${style.radius.lg}px !important;`,
    `--card-bg: ${cardBgVar(style.cards.background)} !important;`,
    `--card-border: ${cardBorderVar(style.cards.border)} !important;`,
    `--card-shadow: ${cardShadowVar(style.cards.shadow)} !important;`,
    `--btn-radius: ${style.buttons.radius}px !important;`,
  ]
}

function colorSchemeDeclarations(scheme: PreviewColorSchemeSpec): string[] {
  return Object.entries(scheme.tokens).map(
    ([key, value]) => `--color-${key}: ${value} !important;`,
  )
}

function fontDeclarations(fonts: PreviewFontsSpec): string[] {
  return [
    `--font-display: '${fonts.heading.family}', system-ui, sans-serif !important;`,
    `--font-body: '${fonts.body.family}', system-ui, sans-serif !important;`,
    `--font-mono: '${fonts.mono.family}', ui-monospace, monospace !important;`,
  ]
}

/** Darken a sRGB hex by shifting its OKLCH lightness channel. Mirrors
 *  the public site's PageRenderer so the editor preview + the live
 *  site show the same auto-derived hover colour from a single
 *  brand-primary pick. */
function darkenOklch(hex: string, deltaL = 0.12): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return hex
  const int = parseInt(m[1]!, 16)
  const r = ((int >> 16) & 0xff) / 255
  const g = ((int >>  8) & 0xff) / 255
  const b = ( int        & 0xff) / 255
  const toLin = (c: number) => c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  const rl = toLin(r), gl = toLin(g), bl = toLin(b)
  const l_ = Math.cbrt(0.4122214708 * rl + 0.5363325363 * gl + 0.0514459929 * bl)
  const m_ = Math.cbrt(0.2119034982 * rl + 0.6806995451 * gl + 0.1073969566 * bl)
  const s_ = Math.cbrt(0.0883024619 * rl + 0.2817188376 * gl + 0.6299787005 * bl)
  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_
  const A = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_
  const Ld = Math.max(0, Math.min(1, L - deltaL))
  const l2 = Ld + 0.3963377774 * A + 0.2158037573 * B
  const m2 = Ld - 0.1055613458 * A - 0.0638541728 * B
  const s2 = Ld - 0.0894841775 * A - 1.2914855480 * B
  const l3 = l2 * l2 * l2, m3 = m2 * m2 * m2, s3 = s2 * s2 * s2
  const rlD =  4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3
  const glD = -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3
  const blD = -0.0041960863 * l3 - 0.7034186147 * m3 + 1.7076147010 * s3
  const toSrgb = (c: number) => c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
  const rC = Math.max(0, Math.min(1, toSrgb(rlD)))
  const gC = Math.max(0, Math.min(1, toSrgb(glD)))
  const bC = Math.max(0, Math.min(1, toSrgb(blD)))
  const toHex = (c: number) => Math.round(c * 255).toString(16).padStart(2, '0')
  return `#${toHex(rC)}${toHex(gC)}${toHex(bC)}`.toUpperCase()
}

const STYLE_ID = 'preview-theme'
const FONT_LINK_ID = 'preview-fonts'

export function applyTheme(msg: HostThemeMessage): void {
  const declarations: string[] = []

  // Colour scheme first so per-club brand overrides below have the
  // final say — mirrors the ordering in useTheme.
  if (msg.colorScheme) declarations.push(...colorSchemeDeclarations(msg.colorScheme))
  if (msg.fonts) declarations.push(...fontDeclarations(msg.fonts))
  if (msg.style) declarations.push(...styleDeclarations(msg.style))
  if (msg.brandPrimary) {
    declarations.push(`--color-accent: ${msg.brandPrimary} !important;`)
    // Auto-derive the hover / strong variant by shifting the primary
    // 12% darker in OKLCH. Hue-faithful so hovers stay the same colour
    // family. If a club has a historical `brand_accent` override set,
    // the branch below replaces this value — the Accent picker is
    // hidden from the UI but the stored value still wins when present.
    declarations.push(`--color-accent-strong: ${darkenOklch(msg.brandPrimary, 0.12)} !important;`)
  }
  if (msg.brandAccent) {
    declarations.push(`--color-accent-strong: ${msg.brandAccent} !important;`)
  }
  // Brief 152 — site palette. Only emit a declaration for keys with a
  // real hex string; null / absent falls through to the design-tokens
  // default. Keeps the editor preview visually in lockstep with the
  // public site's cascade order.
  if (msg.palette) {
    const keys = ['ground', 'surface', 'ink', 'hairline', 'fog'] as const
    for (const k of keys) {
      const v = msg.palette[k]
      if (typeof v === 'string' && v.length > 0) {
        declarations.push(`--color-${k}: ${v} !important;`)
      }
    }
  }
  // Brief 153 — resolve the richer theme (preset + overrides) to role
  // tokens + emit each one. Always emits something because an absent
  // theme message still falls back to the "classic" preset.
  //
  // The theme wins over legacy brand_primary / brand_accent above:
  // when the admin picks Navy, --color-accent should be Navy's amber,
  // not whatever brand_primary was. So we ALSO re-write the legacy
  // --color-accent + --color-ink / --color-ground aliases here so
  // chrome + un-swept blocks follow the theme too.
  if (msg.theme) {
    const preset = getThemePreset(msg.theme.preset ?? null)
    const overrides = msg.theme.overrides ?? {}
    const resolved: ThemeTokens = { ...preset.tokens }
    for (const k of Object.keys(resolved) as (keyof ThemeTokens)[]) {
      const v = overrides[k]
      if (typeof v === 'string' && v.length > 0) resolved[k] = v
    }
    for (const k of Object.keys(ROLE_CSS_VARS) as (keyof ThemeTokens)[]) {
      declarations.push(`${ROLE_CSS_VARS[k]}: ${resolved[k]} !important;`)
    }
    // Back-compat aliases — chrome + un-swept blocks still read the
    // legacy --color-* / --brand variables. Re-point them at the theme
    // so the whole surface themes consistently.
    declarations.push(`--color-accent: ${resolved.accent} !important;`)
    declarations.push(`--color-accent-strong: ${resolved.accentStrong} !important;`)
    declarations.push(`--color-accent-ink: ${resolved.accentInk} !important;`)
    declarations.push(`--brand: ${resolved.accent} !important;`)
    declarations.push(`--color-ground: ${resolved.surfacePage} !important;`)
    declarations.push(`--color-surface: ${resolved.surfaceRaised} !important;`)
    declarations.push(`--color-ink: ${resolved.surfaceInk} !important;`)
    declarations.push(`--color-hairline: ${resolved.border} !important;`)
    declarations.push(`--color-fog: ${resolved.textMuted} !important;`)
  }

  // Style tag — overwrite in full. Previous editors would accumulate
  // overrides across edits; one tag kills that risk.
  let styleTag = document.getElementById(STYLE_ID) as HTMLStyleElement | null
  if (!styleTag) {
    styleTag = document.createElement('style')
    styleTag.id = STYLE_ID
    document.head.appendChild(styleTag)
  }
  styleTag.textContent = declarations.length
    ? `:root { ${declarations.join(' ')} }`
    : ''

  // Fonts link — only swap href when it changes so we don't restart
  // the font fetch per edit.
  if (msg.fonts) {
    const href = googleFontsHref(msg.fonts)
    let linkTag = document.getElementById(FONT_LINK_ID) as HTMLLinkElement | null
    if (!linkTag) {
      linkTag = document.createElement('link')
      linkTag.id = FONT_LINK_ID
      linkTag.rel = 'stylesheet'
      document.head.appendChild(linkTag)
    }
    if (linkTag.href !== href) linkTag.href = href
  }

  // Image-style body attribute — brief 79. Drives the design-tokens
  // image vars via a single attribute selector in design-tokens/tokens.css.
  if (msg.imageStyle) {
    document.body.setAttribute('data-image-style', msg.imageStyle)
  } else {
    document.body.removeAttribute('data-image-style')
  }
}
