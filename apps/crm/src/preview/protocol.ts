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

import type { Block } from '@torny/content-blocks'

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

export type HostMessage = HostLayoutMessage | HostScrollMessage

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
