<script setup lang="ts">
/**
 * PreviewPane — Shopify-style live preview iframe for the Website editor.
 *
 * Hosts an iframe pointing at /preview.html (a separate Vite entry that
 * mounts BlockRenderer with the current draft layout). Talks to the
 * child document via postMessage — see src/preview/protocol.ts for the
 * contract.
 *
 * Interaction model (mirrors Shopify's Theme Editor + Framer's canvas):
 *   - Any change to the layout debounces for ~150ms then posts the new
 *     blocks across. Preview re-renders.
 *   - Admin clicks a block in the preview → child posts `block-click`
 *     back → this component emits `select` so the host editor can scroll
 *     the inspector + highlight that block.
 *   - Device-frame buttons (Desktop / Tablet / Mobile) swap the iframe
 *     width. Because the iframe owns its own viewport, media queries
 *     inside the blocks actually fire — a 390px iframe really IS
 *     mobile, not a scaled-down desktop.
 *
 * Deliberately left for day 2:
 *   - Token + font injection (tenant-specific theming inside the frame)
 *   - BlockContext with real club data for data-hydrated blocks
 *   - Scroll preservation across re-renders
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Block, BlockContext } from '@torny/content-blocks'
import { CRM_BASE, publicFetch, venuePackages as venuePackagesApi } from '@torny/api-client'
import {
  PREVIEW_ORIGIN_TAG,
  isTornyPreviewMessage,
  type HostLayoutMessage,
  type HostScrollMessage,
  type HostThemeMessage,
  type HostContextMessage,
  type PreviewMessage,
} from '@/preview/protocol'
import { useClubStore } from '@/stores/club'

const props = defineProps<{
  blocks: Block[]
  selectedBlockId: string | null
}>()

const emit = defineEmits<{
  (e: 'select', blockId: string): void
}>()

// ── Shared helpers ────────────────────────────────────────────────

/** Deep-strip Vue reactivity before shipping across the postMessage
 *  wire. The structured-clone algorithm handles plain-object Proxies
 *  fine, but trips on edge cases Vue 3.4+ can introduce (nested array
 *  proxies, computed-wrapped values, class instances leaked from a
 *  store's defaults). JSON round-trip guarantees only JSON-safe data
 *  crosses — our Block layout, theme, and context payloads are pure
 *  JSON by contract, so we lose nothing. */
function toPlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

// ── Device-frame toggle ───────────────────────────────────────────

type DeviceSize = 'desktop' | 'tablet' | 'mobile'
const DEVICE_WIDTHS: Record<DeviceSize, number> = {
  desktop: 1280,
  tablet: 768,
  mobile: 390,
}
const device = ref<DeviceSize>('desktop')

const frameStyle = computed(() => ({
  width: `${DEVICE_WIDTHS[device.value]}px`,
  // Desktop: fill the pane. Smaller devices: stay fixed so the frame
  // reads as the actual device width.
  maxWidth: '100%',
}))

// ── iframe mount + message plumbing ───────────────────────────────

const frameEl = ref<HTMLIFrameElement | null>(null)
const previewReady = ref(false)

/** Serialize the current draft into a layout message. Pulled out so
 *  we can post it both on edit AND on preview-ready (the preview may
 *  mount after the first few keystrokes, so we need to catch it up). */
// ── Theme wiring ──────────────────────────────────────────────────

/** Serialize the current club's tokens / fonts / style preset into the
 *  theme shape the preview iframe expects. Returns `null` when the
 *  store hasn't hydrated any of them yet — in that case the preview
 *  keeps its design-tokens defaults. */
const clubStore = useClubStore()
function buildTheme(): HostThemeMessage | null {
  const c = clubStore.current
  if (!c) return null
  const msg: HostThemeMessage = {
    kind: 'theme',
    origin: PREVIEW_ORIGIN_TAG,
    brandPrimary: c.brandPrimary ?? null,
    brandAccent: c.brandAccent ?? null,
    // The store holds these as resolved objects already — mirror shape
    // directly. Null-coalescing keeps the "partial theme" shape valid
    // for first-paint before the full hydrate lands.
    fonts: c.fonts
      ? {
          heading: { family: c.fonts.heading.family, weights: [...c.fonts.heading.weights] },
          body: { family: c.fonts.body.family, weights: [...c.fonts.body.weights] },
          mono: { family: c.fonts.mono.family, weights: [...c.fonts.mono.weights] },
        }
      : null,
    style: c.style
      ? {
          radius: { ...c.style.radius },
          cards: { ...c.style.cards },
          buttons: { ...c.style.buttons },
        }
      : null,
    colorScheme: c.colorScheme ? { tokens: { ...c.colorScheme.tokens } } : null,
    imageStyle: c.imageStyle ?? null,
    // Brief 152 — site palette. Shallow-copy so preview iframe gets a
    // plain object across postMessage (deep-reactive Proxies trip the
    // structured clone). Null-coalescing leaves it absent when the
    // club hasn't overridden anything.
    palette: c.brandPalette
      ? { ...c.brandPalette }
      : null,
    // Brief 153 — richer theme model. Same shallow-copy trick to
    // dodge Proxy structured-clone fails.
    theme: c.clubTheme
      ? {
          preset: c.clubTheme.preset ?? null,
          overrides: c.clubTheme.overrides ? { ...c.clubTheme.overrides } : null,
        }
      : null,
  }
  return msg
}

function postTheme() {
  const win = frameEl.value?.contentWindow
  if (!win || !previewReady.value) return
  const theme = buildTheme()
  if (!theme) return
  // Same structured-clone gotcha as postLayout — reactive proxies and
  // class instances leaked from the store trip postMessage. JSON
  // round-trip is the cheap universal fix.
  win.postMessage(toPlain(theme), '*')
}

/** Re-post whenever the admin edits brand or picks a new font/colour
 *  scheme/style preset. The theme is tiny JSON so this is cheap. */
watch(
  () => [
    clubStore.current?.brandPrimary,
    clubStore.current?.brandAccent,
    clubStore.current?.fonts?.slug,
    clubStore.current?.style?.slug,
    clubStore.current?.colorScheme?.slug,
    clubStore.current?.imageStyle,
    clubStore.current?.brandPalette,
    clubStore.current?.clubTheme,
  ],
  postTheme,
  { deep: true },
)

// ── BlockContext wiring ───────────────────────────────────────────

/** Minimal public-site payload shape — just the pieces BlockContext
 *  consumes. The real response is bigger; we read only what we need
 *  so a schema addition on the backend doesn't force a FE change. */
interface PublicSitePayload {
  club?: { id?: number; slug?: string; subdomain?: string; brand_primary?: string | null }
  events_upcoming?: BlockContext['events']
  honour_board_recent?: BlockContext['honourEntries']
  membership_tiers?: BlockContext['membershipTiers']
  cadence?: BlockContext['cadence']
  first_year_discount?: boolean
  contact?: BlockContext['contact']
  hours?: BlockContext['hours']
  /** Brief 167 — map of named weekly-hours profiles keyed by slug.
   *  OpeningHoursBlock reads this when its `hoursProfile` prop is set. */
  hours_profiles?: BlockContext['hoursProfiles']
}

const sitePayload = ref<PublicSitePayload | null>(null)
const sitePayloadLoading = ref(false)
/** Venue packages carry hero images that VenueSpacesBlock can use as a
 *  fallback when a space's own `imageUrl` is empty. Fetched off the
 *  Venue stack (brief 110 — keys on canonical slug). */
const venuePkgs = ref<NonNullable<BlockContext['venuePackages']>>([])

/** Fetch the public /site payload for the current club. Called on mount
 *  + whenever the subdomain changes. Silent on failure — the preview
 *  still works with an empty context, just data-hydrated blocks will
 *  render empty states. */
async function fetchSitePayload(): Promise<void> {
  const subdomain = clubStore.current?.subdomain ?? clubStore.current?.slug ?? null
  if (!subdomain) { sitePayload.value = null; return }
  sitePayloadLoading.value = true
  try {
    type Envelope<T> = { status: 'success'; data: T }
    const res = await publicFetch<Envelope<PublicSitePayload>>(
      `${CRM_BASE}/public/clubs/${encodeURIComponent(subdomain)}/site`,
    )
    sitePayload.value = res.data ?? null
  } catch {
    sitePayload.value = null
  } finally {
    sitePayloadLoading.value = false
  }
}

/** Fetch the public venue-packages list for the current club. Fires in
 *  parallel with the /site fetch. Silent on failure — empty list just
 *  means VenueSpacesBlock renders the gradient fallback. */
async function fetchVenuePackages(): Promise<void> {
  const slug = clubStore.current?.slug ?? clubStore.current?.subdomain ?? null
  if (!slug) { venuePkgs.value = []; return }
  try {
    const res = await venuePackagesApi.listPublic(slug)
    // listPublic returns { packages }; we only need the summary fields.
    venuePkgs.value = (res.packages ?? []).map((p) => ({
      id: p.id,
      slug: p.slug,
      name: p.name,
      hero_image_url: p.hero_image_url ?? null,
      hero_image_alt: p.hero_image_alt ?? null,
    }))
  } catch {
    venuePkgs.value = []
  }
}

/** Build the BlockContext the preview expects. Mirrors
 *  apps/club-sites/components/PageRenderer.vue — same keys, same
 *  fallback chain. */
function buildContext(): HostContextMessage | null {
  const club = clubStore.current
  if (!club) return null
  const site = sitePayload.value
  const context: BlockContext = {
    brandPrimary: club.brandPrimary ?? '#2563EB',
    clubId: club.id ?? site?.club?.id ?? null,
    // Brief 110 — slug is the Venue-stack key; subdomain is the SAM
    // key. Pre-brief-110 these match for every club.
    clubSlug: club.slug ?? site?.club?.slug ?? null,
    clubSubdomain: club.subdomain ?? club.slug ?? site?.club?.subdomain ?? null,
    events: site?.events_upcoming ?? [],
    honourEntries: site?.honour_board_recent ?? [],
    membershipTiers: site?.membership_tiers ?? [],
    cadence: site?.cadence ?? null,
    firstYearDiscount: site?.first_year_discount ?? false,
    contact: site?.contact,
    hours: site?.hours ?? [],
    hoursProfiles: site?.hours_profiles ?? {},
    customFacets: [],
    joinFormSections: [],
    venuePackages: venuePkgs.value,
  }
  return { kind: 'context', origin: PREVIEW_ORIGIN_TAG, context }
}

function postContext() {
  const win = frameEl.value?.contentWindow
  if (!win || !previewReady.value) return
  const msg = buildContext()
  if (!msg) return
  // Same reactivity-strip as postLayout + postTheme. The site payload
  // (events, honour entries, membership tiers) often holds date
  // strings + optional objects that clone fine on their own, but the
  // whole message is reactive-wrapped once we build it from the
  // store, so run everything through toPlain.
  win.postMessage(toPlain(msg), '*')
}

/** Re-fetch + repost whenever the active club changes. The /site
 *  response is small + cheap; one fetch per club swap keeps the
 *  preview showing real tenant data. */
watch(
  () => clubStore.current?.subdomain ?? clubStore.current?.slug ?? null,
  async () => {
    // Both fetches are independent — fire in parallel and post context
    // after both settle so blocks get the full picture in one update.
    await Promise.all([fetchSitePayload(), fetchVenuePackages()])
    postContext()
  },
  { immediate: true },
)

function postLayout() {
  const win = frameEl.value?.contentWindow
  if (!win || !previewReady.value) return
  const msg: HostLayoutMessage = {
    kind: 'layout',
    origin: PREVIEW_ORIGIN_TAG,
    blocks: toPlain(props.blocks),
    selectedBlockId: props.selectedBlockId,
  }
  // Same-origin iframe, so `*` is safe for now. Day-3 polish: pin to
  // our origin so a hijacked iframe (unlikely but cheap defence) can't
  // tamper by relaying.
  win.postMessage(msg, '*')
}

/** Ask the preview to scroll a block into view. Fires when the admin
 *  clicks a block in the sidebar list. */
function scrollToBlock(blockId: string) {
  const win = frameEl.value?.contentWindow
  if (!win || !previewReady.value) return
  const msg: HostScrollMessage = {
    kind: 'scroll-to-block',
    origin: PREVIEW_ORIGIN_TAG,
    blockId,
  }
  win.postMessage(msg, '*')
}

defineExpose({ scrollToBlock })

// Debounce layout posts so a flurry of keystrokes in a text field
// doesn't thrash the iframe. 150ms matches the "feels instant" threshold
// — fast enough that admins see their edit, slow enough that typing in
// a long description doesn't re-render per character.
let postTimer: ReturnType<typeof setTimeout> | null = null
function schedulePost() {
  if (postTimer) clearTimeout(postTimer)
  postTimer = setTimeout(() => {
    postTimer = null
    postLayout()
  }, 150)
}

// Watch the draft deeply so prop changes inside a block (text fields,
// nested arrays) trigger the post. The debounce absorbs the chatter.
watch(() => [props.blocks, props.selectedBlockId], schedulePost, { deep: true })

// ── Child → host messages ─────────────────────────────────────────

function onChildMessage(event: MessageEvent<unknown>) {
  // Only accept messages from our own iframe window. Noise from other
  // frames (devtools, extensions, same-origin ad iframes) gets ignored.
  if (event.source !== frameEl.value?.contentWindow) return
  if (!isTornyPreviewMessage(event.data)) return
  const msg = event.data as PreviewMessage
  switch (msg.kind) {
    case 'ready':
      previewReady.value = true
      // Theme first so blocks paint against the right tokens on first
      // render, then context so data-hydrated blocks pick up real
      // tenant data, then the layout. The admin may have edited
      // before the iframe finished mounting.
      postTheme()
      postContext()
      postLayout()
      break
    case 'block-click':
      emit('select', msg.blockId)
      break
  }
}

onMounted(() => {
  window.addEventListener('message', onChildMessage)
})

onBeforeUnmount(() => {
  window.removeEventListener('message', onChildMessage)
  if (postTimer) clearTimeout(postTimer)
})

// ── UI helpers ────────────────────────────────────────────────────

const deviceOptions: Array<{ value: DeviceSize; label: string; width: number }> = [
  { value: 'desktop', label: 'Desktop', width: DEVICE_WIDTHS.desktop },
  { value: 'tablet',  label: 'Tablet',  width: DEVICE_WIDTHS.tablet },
  { value: 'mobile',  label: 'Mobile',  width: DEVICE_WIDTHS.mobile },
]
</script>

<template>
  <div class="preview-pane">
    <!-- Device toggle. Three fixed widths; no custom input today — the
         goal is "pick the viewport your reader's on" not "show me every
         size in existence". Framer + Shopify both do the same. -->
    <div class="preview-pane__toolbar">
      <div class="preview-pane__devices" role="radiogroup" aria-label="Preview device">
        <button
          v-for="opt in deviceOptions"
          :key="opt.value"
          type="button"
          class="preview-pane__device"
          :class="{ 'is-active': device === opt.value }"
          role="radio"
          :aria-checked="device === opt.value"
          @click="device = opt.value"
        >
          <span class="preview-pane__device-label">{{ opt.label }}</span>
          <span class="preview-pane__device-sub">{{ opt.width }}px</span>
        </button>
      </div>

      <div v-if="!previewReady" class="preview-pane__status">Loading preview…</div>
    </div>

    <!-- Frame surround. The outer scroll holds the iframe so mobile +
         tablet widths stay their actual size and the extra space becomes
         a dark stage around them. Mimics the Framer canvas chrome. -->
    <div class="preview-pane__stage">
      <iframe
        ref="frameEl"
        src="/preview.html"
        class="preview-pane__frame"
        :style="frameStyle"
        title="Live preview"
      />
    </div>
  </div>
</template>

<style scoped>
.preview-pane {
  display: flex;
  flex-direction: column;
  background: var(--color-surface, #f5f5f2);
  border-left: 1px solid var(--color-hairline, #e7e7e1);
  height: 100%;
  min-height: 0;
}

.preview-pane__toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  background: var(--color-ground, #ffffff);
  border-bottom: 1px solid var(--color-hairline, #e7e7e1);
  flex-shrink: 0;
}

.preview-pane__devices {
  display: inline-flex;
  gap: 4px;
  padding: 2px;
  background: var(--color-surface, #f5f5f2);
  border-radius: var(--radius-sm, 8px);
}
.preview-pane__device {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  padding: 6px 12px;
  background: transparent;
  border: 0;
  border-radius: 6px;
  color: var(--color-fog, #6b6b72);
  cursor: pointer;
  text-align: left;
  font-family: var(--font-body, system-ui, sans-serif);
  transition: background-color 120ms ease, color 120ms ease;
}
.preview-pane__device:hover:not(.is-active) {
  color: var(--color-ink, #0a0a0b);
}
.preview-pane__device.is-active {
  background: var(--color-ink, #0a0a0b);
  color: #ffffff;
}
.preview-pane__device-label {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.01em;
}
.preview-pane__device-sub {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 9px;
  opacity: 0.72;
}

.preview-pane__status {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 11px;
  color: var(--color-fog, #6b6b72);
  letter-spacing: 0.08em;
  text-transform: uppercase;
}

.preview-pane__stage {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 24px;
  display: flex;
  justify-content: center;
  align-items: flex-start;
  background: var(--color-surface, #f5f5f2);
}

.preview-pane__frame {
  display: block;
  height: calc(100vh - 160px);
  min-height: 600px;
  border: 1px solid var(--color-hairline, #e7e7e1);
  border-radius: var(--radius-md, 12px);
  background: #ffffff;
  box-shadow: 0 10px 30px -15px rgba(0, 0, 0, 0.12);
  transition: width 200ms ease;
}
</style>
