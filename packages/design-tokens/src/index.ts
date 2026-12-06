export const color = {
  ground: '#FFFFFF',
  white: '#FFFFFF',
  surface: '#F5F5F2',
  hairline: '#E7E7E1',
  ink: '#0A0A0B',
  graphite: '#2E2E33',
  fog: '#6B6B72',
  mute: '#A3A39B',

  accent: '#2563EB',
  accentInk: '#FFFFFF',
  accentStrong: '#1E40AF',
  accentSoft: '#DBEAFE',

  sky1: '#87CEEB',
  sky2: '#98D8E8',
  sky3: '#B0E0E6',
  sky4: '#E0F6FF',

  featureMint: '#16A34A',
  featureTangerine: '#EA580C',
  featureViolet: '#7C3AED',

  success: '#2E5D3C',
  danger: '#DC2F3B',
} as const

export const font = {
  display: "'Space Grotesk', system-ui, sans-serif",
  body: "'Inter', system-ui, sans-serif",
  mono: "'JetBrains Mono', ui-monospace, monospace",
} as const

export const text = {
  label: '11px',
  caption: '12px',
  bodySm: '14px',
  body: '16px',
  titleSm: '20px',
  title: '24px',
  displaySm: '32px',
  display: '44px',
  displayLg: '56px',
  hero: '88px',
} as const

export const weight = {
  regular: 400,
  medium: 500,
  semibold: 600,
  bold: 700,
} as const

export const bp = {
  sm: 390,
  md: 768,
  lg: 1024,
  xl: 1440,
} as const

export const space = {
  1: '4px',
  2: '8px',
  3: '12px',
  4: '16px',
  5: '20px',
  6: '24px',
  8: '32px',
  10: '40px',
  12: '48px',
  16: '64px',
} as const

export const radius = {
  none: '0px',
  xs: '4px',
  sm: '8px',
  md: '12px',
  lg: '20px',
  pill: '999px',
} as const

export type ColorToken = keyof typeof color
export type FontToken = keyof typeof font
export type RadiusToken = keyof typeof radius
export type SpaceToken = keyof typeof space

// ── Role tokens + theme presets (brief 153) ──────────────────────
//
// Blocks' CSS references `var(--surface-page)`, `var(--text-primary)`,
// etc. — the role tokens. A club picks a theme preset in Settings and
// `PageRenderer` writes the resolved hex onto `.page-blocks` as CSS
// variables, so the whole site retints via the cascade.

/** The eight role tokens a theme resolves to. The values on each
 *  theme are concrete hex strings. */
export interface ThemeTokens {
  /** Page / section bg — the "light" surface. */
  surfacePage:   string
  /** Card / subtle panel bg. Sits a shade off the page. */
  surfaceRaised: string
  /** "Dark panel" bg + the colour the site inverts to in dark tone. */
  surfaceInk:    string
  /** Headings + body text. */
  textPrimary:   string
  /** Captions + hints + meta. */
  textMuted:     string
  /** Borders, dividers, card edges. */
  border:        string
  /** Brand splash — buttons, chips, selected states, links. */
  accent:        string
  /** Hover / pressed variant — auto-derived from accent if omitted. */
  accentStrong:  string
  /** Text colour on accent-filled buttons (usually white). */
  accentInk:     string
}

export type ThemeTokenKey = keyof ThemeTokens

/** A named preset — one of the six paired palettes clubs pick from. */
export interface ThemePreset {
  slug:   string
  name:   string
  swatch: string
  tokens: ThemeTokens
}

export const THEME_PRESETS: readonly ThemePreset[] = [
  {
    slug: 'classic', name: 'Classic', swatch: '#0A0A0B',
    tokens: {
      surfacePage: '#FFFFFF', surfaceRaised: '#F5F5F2', surfaceInk: '#0A0A0B',
      textPrimary: '#0A0A0B', textMuted: '#6B6B72', border: '#E7E7E1',
      accent: '#2563EB', accentStrong: '#1E40AF', accentInk: '#FFFFFF',
    },
  },
  {
    slug: 'navy', name: 'Navy', swatch: '#0E1C3A',
    tokens: {
      surfacePage: '#FFFFFF', surfaceRaised: '#F3F5FA', surfaceInk: '#0E1C3A',
      textPrimary: '#0E1C3A', textMuted: '#4C5878', border: '#D8DCE6',
      accent: '#F59E0B', accentStrong: '#B45309', accentInk: '#FFFFFF',
    },
  },
  {
    slug: 'forest', name: 'Forest', swatch: '#152E24',
    tokens: {
      surfacePage: '#F8F9F6', surfaceRaised: '#F2F5F2', surfaceInk: '#152E24',
      textPrimary: '#152E24', textMuted: '#486057', border: '#D9E2DC',
      accent: '#D97706', accentStrong: '#B45309', accentInk: '#FFFFFF',
    },
  },
  {
    slug: 'burgundy', name: 'Burgundy', swatch: '#4B1220',
    tokens: {
      surfacePage: '#FAF4F4', surfaceRaised: '#F4EBEB', surfaceInk: '#4B1220',
      textPrimary: '#4B1220', textMuted: '#7A5058', border: '#E9D8DB',
      accent: '#C2410C', accentStrong: '#9A3412', accentInk: '#FFFFFF',
    },
  },
  {
    slug: 'sand', name: 'Sand', swatch: '#2C1F10',
    tokens: {
      surfacePage: '#FDF9F2', surfaceRaised: '#F3EBDC', surfaceInk: '#2C1F10',
      textPrimary: '#2C1F10', textMuted: '#6F5A3A', border: '#E4D6BA',
      accent: '#B45309', accentStrong: '#92400E', accentInk: '#FFFFFF',
    },
  },
  {
    slug: 'graphite', name: 'Graphite', swatch: '#25272B',
    tokens: {
      surfacePage: '#FAFAFA', surfaceRaised: '#F0F1F3', surfaceInk: '#25272B',
      textPrimary: '#25272B', textMuted: '#5E6268', border: '#DADCE0',
      accent: '#059669', accentStrong: '#047857', accentInk: '#FFFFFF',
    },
  },
]

/** Look up a preset by slug; falls back to `classic` for unknown slugs
 *  so a saved theme that references a future preset doesn't crash. */
export function getThemePreset(slug: string | null | undefined): ThemePreset {
  return THEME_PRESETS.find((p) => p.slug === slug) ?? THEME_PRESETS[0]!
}

/** Map each role token to its emitted CSS variable name. Single source
 *  of truth — used by PageRenderer on the public site + applyTheme in
 *  the CRM preview iframe. */
export const ROLE_CSS_VARS: Readonly<Record<ThemeTokenKey, string>> = {
  surfacePage:   '--surface-page',
  surfaceRaised: '--surface-raised',
  surfaceInk:    '--surface-ink',
  textPrimary:   '--text-primary',
  textMuted:     '--text-muted',
  border:        '--border',
  accent:        '--accent',
  accentStrong:  '--accent-strong',
  accentInk:     '--accent-ink',
}
