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
    declarations.push(`--color-accent-strong: ${msg.brandPrimary} !important;`)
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
