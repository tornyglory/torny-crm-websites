/**
 * postMessage protocol between the CRM (host) and the preview iframe.
 *
 * Shared file so both sides agree on the shape. Both files import from
 * here — no second source of truth.
 *
 * Rules enforced by design:
 *   - Payloads MUST be structured-cloneable (plain JSON, no Files, no
 *     Promises, no Vue refs). The serialization layer swallows anything
 *     else silently, so callers must pre-unwrap reactive state.
 *   - Every message carries a `kind` discriminant so a `switch` in the
 *     receiver stays exhaustive.
 *   - An origin string accompanies every post so each side can filter
 *     out stray messages from devtools, extensions, or ad frames.
 */

import type { Block, BlockContext } from '@torny/content-blocks'

export const PREVIEW_ORIGIN_TAG = 'torny.preview'

// ── Host (CRM) → Preview (iframe) ─────────────────────────────────

/** Sent on first connection + every layout edit. The preview swaps its
 *  reactive blocks ref and Vue re-renders. */
export interface HostLayoutMessage {
  kind: 'layout'
  origin: typeof PREVIEW_ORIGIN_TAG
  blocks: Block[]
  /** Block id currently selected in the inspector. Preview uses it to
   *  draw the stronger ring. Null when nothing is selected (initial
   *  load, or admin clicked the page shell). */
  selectedBlockId: string | null
}

/** Asks the preview to scroll a specific block into view. Fires when
 *  the admin clicks a block in the editor's sidebar list. */
export interface HostScrollMessage {
  kind: 'scroll-to-block'
  origin: typeof PREVIEW_ORIGIN_TAG
  blockId: string
}

/** A single Google Fonts family + the weights the admin's pair uses. */
export interface PreviewFontSpec {
  family: string
  weights: number[]
}

/** Resolved typography trio for the tenant. Mirrors `SiteFonts` in
 *  apps/club-sites/server/utils/tornyApi.ts. */
export interface PreviewFontsSpec {
  heading: PreviewFontSpec
  body: PreviewFontSpec
  mono: PreviewFontSpec
}

/** Resolved Style preset (radii + card + button treatments). Mirrors
 *  the same shape the public site uses. */
export interface PreviewStyleSpec {
  radius: { xs: number; sm: number; md: number; lg: number; pill: number }
  cards: {
    background: 'surface' | 'ground'
    border: 'hairline' | 'none'
    shadow: 'none' | 'soft'
  }
  buttons: { radius: number }
}

/** Resolved colour scheme tokens (hex per token slot). */
export interface PreviewColorSchemeSpec {
  tokens: Record<string, string>
}

/** Theme payload posted to the iframe. Any field may be omitted — the
 *  preview treats missing pieces as "fall back to design-tokens
 *  defaults". The preview writes everything into one `<style>:root>`
 *  tag so it applies the same way the public site's inline overrides
 *  do. */
export interface HostThemeMessage {
  kind: 'theme'
  origin: typeof PREVIEW_ORIGIN_TAG
  /** Primary brand accent hex (`#RRGGBB`). Null clears the override. */
  brandPrimary?: string | null
  /** Secondary accent (brief 81). Null clears. */
  brandAccent?: string | null
  fonts?: PreviewFontsSpec | null
  style?: PreviewStyleSpec | null
  colorScheme?: PreviewColorSchemeSpec | null
  /** Image treatment preset (brief 79). Written as a body attribute so
   *  the preview-wide image CSS vars resolve. */
  imageStyle?: 'soft' | 'studio' | 'archive' | null
  /** Brief 152 — site palette overrides. Any non-null value emits a
   *  `--color-<key>` CSS variable at the preview root so every block
   *  themes via the cascade. Matches the brand_palette shape on the
   *  wire. */
  palette?: {
    ground?: string | null
    surface?: string | null
    ink?: string | null
    hairline?: string | null
    fog?: string | null
    [key: string]: string | null | undefined
  } | null
  /** Brief 153 — richer theme (preset slug + per-role overrides). The
   *  preview resolves the preset to concrete hex, applies overrides,
   *  and emits each role as a `--surface-*` / `--text-*` / `--accent`
   *  CSS variable at :root so every block themes via the cascade. */
  theme?: {
    preset?: string | null
    overrides?: Record<string, string | null | undefined> | null
  } | null
}

/** Context payload carrying everything the public-site PageRenderer
 *  normally provides via BLOCK_CONTEXT_KEY — club ids/slug/subdomain,
 *  events, honour entries, membership tiers, contact, hours, custom
 *  facets, join-form sections. Data-hydrated blocks (EventList,
 *  HonourBoard, MembersSearch, TournamentSearch, Join form) pick this
 *  up via provide/inject and render real tenant data instead of empty
 *  states.
 *
 *  `BlockContext` already has every field optional, so partial posts
 *  are fine. The preview reads whichever fields are populated and
 *  hands the rest back as undefined — matches the public site's
 *  gradual-hydration shape. */
export interface HostContextMessage {
  kind: 'context'
  origin: typeof PREVIEW_ORIGIN_TAG
  context: BlockContext
}

export type HostMessage =
  | HostLayoutMessage
  | HostScrollMessage
  | HostThemeMessage
  | HostContextMessage

// ── Preview (iframe) → Host (CRM) ─────────────────────────────────

/** Preview announces it has mounted and is ready to receive a layout.
 *  The host should buffer any layout messages fired before this lands
 *  and replay the latest one. */
export interface PreviewReadyMessage {
  kind: 'ready'
  origin: typeof PREVIEW_ORIGIN_TAG
}

/** Admin clicked a block inside the preview. The host selects it in
 *  the inspector and scrolls the right sidebar to the matching
 *  controls. */
export interface PreviewBlockClickMessage {
  kind: 'block-click'
  origin: typeof PREVIEW_ORIGIN_TAG
  blockId: string
}

export type PreviewMessage = PreviewReadyMessage | PreviewBlockClickMessage

// ── Type guards ───────────────────────────────────────────────────

/** True when the message looks like one of ours. Every receiver should
 *  gate on this before trusting the payload — the iframe + CRM share
 *  an origin in dev (same-origin iframe) so the event bus is noisy. */
export function isTornyPreviewMessage(
  data: unknown,
): data is HostMessage | PreviewMessage {
  if (!data || typeof data !== 'object') return false
  const obj = data as Record<string, unknown>
  return obj.origin === PREVIEW_ORIGIN_TAG && typeof obj.kind === 'string'
}
