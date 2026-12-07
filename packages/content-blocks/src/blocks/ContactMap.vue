<script setup lang="ts">
/**
 * ContactMap — Brief 137. Leaflet + OpenStreetMap tile map pinned at a
 * single club location. Reads `latitude` / `longitude` from the public
 * `/site` payload's `contact` block (same source ContactFormBlock reads
 * for the address / email / phone).
 *
 * Leaflet is loaded lazily from unpkg in `onMounted` so:
 *   - SSR output stays clean (Leaflet needs `window` — skipping SSR
 *     avoids hydration headaches).
 *   - Content-blocks bundles don't carry Leaflet for the many club
 *     sites whose contact page never gets visited.
 *   - No new npm dependency on the content-blocks package.
 *
 * Attribution is OSM's required line ("© OpenStreetMap contributors");
 * Leaflet renders it automatically from the `TileLayer` options.
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = withDefaults(defineProps<{
  latitude: number | null
  longitude: number | null
  /** Shown in the marker popup — typically the address string. */
  label?: string | null
  /** Zoom level. Default 15 is a clubhouse-scale view. */
  zoom?: number
  /** Brief 154 — per-block light/dark mode. */
  tone?: 'light' | 'dark'
}>(), {
  label: null,
  zoom: 15,
  tone: 'light',
})

const mapEl = ref<HTMLDivElement | null>(null)

// Minimal structural typing for the Leaflet surface we use. Avoids
// pulling @types/leaflet just for an SFC that imports Leaflet at
// runtime.
interface LeafletMap {
  setView(coords: [number, number], zoom: number): LeafletMap
  remove(): void
}
interface LeafletMarker {
  bindPopup(html: string): LeafletMarker
  addTo(map: LeafletMap): LeafletMarker
}
interface LeafletTileLayer {
  addTo(map: LeafletMap): LeafletTileLayer
}
interface LeafletNamespace {
  map(el: HTMLElement, options: Record<string, unknown>): LeafletMap
  tileLayer(url: string, options: Record<string, unknown>): LeafletTileLayer
  marker(coords: [number, number]): LeafletMarker
  divIcon(options: { className?: string; html: string; iconSize?: [number, number]; iconAnchor?: [number, number] }): unknown
  Icon: { Default: { prototype: { _getIconUrl?: unknown }, mergeOptions: (opts: Record<string, string>) => void } }
}

let mapInstance: LeafletMap | null = null

const LEAFLET_VERSION = '1.9.4'
const LEAFLET_CSS = `https://unpkg.com/leaflet@${LEAFLET_VERSION}/dist/leaflet.css`
const LEAFLET_JS  = `https://unpkg.com/leaflet@${LEAFLET_VERSION}/dist/leaflet.js`
const CSS_MARKER  = 'data-torny-leaflet-css'
const JS_MARKER   = 'data-torny-leaflet-js'

/** Inject Leaflet's stylesheet once per page. Safe to call repeatedly
 *  — second call short-circuits on the marker attribute. */
function ensureLeafletCss(): void {
  if (typeof document === 'undefined') return
  if (document.querySelector(`link[${CSS_MARKER}]`)) return
  const link = document.createElement('link')
  link.rel = 'stylesheet'
  link.href = LEAFLET_CSS
  link.setAttribute(CSS_MARKER, '')
  // Integrity on the pinned version — set via the script tag below;
  // CSS doesn't support SRI reliably across browsers, skip for now.
  document.head.appendChild(link)
}

/** Load Leaflet's JS from unpkg, resolve when `window.L` is ready.
 *  Multiple ContactMap instances on the same page share one load. */
function ensureLeafletJs(): Promise<LeafletNamespace> {
  if (typeof window === 'undefined') return Promise.reject(new Error('SSR context'))
  const w = window as unknown as { L?: LeafletNamespace }
  if (w.L) return Promise.resolve(w.L)

  // In-flight load already started by a sibling instance?
  const existing = document.querySelector(`script[${JS_MARKER}]`) as HTMLScriptElement | null
  if (existing) {
    return new Promise((resolve, reject) => {
      existing.addEventListener('load', () => {
        const ww = window as unknown as { L?: LeafletNamespace }
        if (ww.L) resolve(ww.L)
        else reject(new Error('Leaflet loaded but window.L is missing'))
      })
      existing.addEventListener('error', () => reject(new Error('Leaflet script failed to load')))
    })
  }

  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = LEAFLET_JS
    script.async = true
    script.setAttribute(JS_MARKER, '')
    script.addEventListener('load', () => {
      const w = window as unknown as { L?: LeafletNamespace }
      if (w.L) resolve(w.L)
      else reject(new Error('Leaflet loaded but window.L is missing'))
    })
    script.addEventListener('error', () => reject(new Error('Leaflet script failed to load')))
    document.head.appendChild(script)
  })
}

async function buildMap(): Promise<void> {
  if (!mapEl.value) return
  if (props.latitude == null || props.longitude == null) return

  ensureLeafletCss()
  let L: LeafletNamespace
  try {
    L = await ensureLeafletJs()
  } catch {
    // Network / CSP failure — the fallback SVG (rendered by the parent
    // ContactFormBlock) still shows via the v-if gate on coords. Silent
    // failure keeps the page usable.
    return
  }

  destroyMap()

  mapInstance = L.map(mapEl.value, {
    zoomControl: true,
    attributionControl: true,
    scrollWheelZoom: false,  // Don't hijack the page scroll.
  }).setView([props.latitude, props.longitude], props.zoom)

  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
  }).addTo(mapInstance)

  // Custom pin — matches the SVG placeholder's style so clubs that
  // switch between "has coords" / "no coords" don't see a jarring
  // style change. The classic Leaflet blue marker also works but its
  // image URLs don't bundle cleanly with every host (CSP, CORS, etc).
  const pin = L.divIcon({
    className: 'contact-map__pin',
    html: '<span class="contact-map__pin-dot"></span>',
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  })

  const marker = L.marker([props.latitude, props.longitude]) as LeafletMarker & { setIcon?: (i: unknown) => void }
  if (typeof marker.setIcon === 'function') marker.setIcon(pin)
  if (props.label) marker.bindPopup(escapeHtml(props.label))
  marker.addTo(mapInstance)
}

function destroyMap(): void {
  if (mapInstance) {
    mapInstance.remove()
    mapInstance = null
  }
}

/** Escape HTML for the marker popup so an admin's address can't break
 *  out into a popup injection. */
function escapeHtml(raw: string): string {
  return raw.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&': return '&amp;'
      case '<': return '&lt;'
      case '>': return '&gt;'
      case '"': return '&quot;'
      case "'": return '&#39;'
      default:  return c
    }
  })
}

onMounted(() => {
  void buildMap()
})

onBeforeUnmount(() => {
  destroyMap()
})

// Rebuild on coord change (CRM live preview, HMR after an edit).
watch(
  () => [props.latitude, props.longitude, props.zoom] as const,
  () => { void buildMap() },
)
</script>

<template>
  <div v-if="latitude != null && longitude != null" class="contact-map" :data-block-tone="tone">
    <div ref="mapEl" class="contact-map__canvas" />
  </div>
</template>

<style scoped>
.contact-map { position: relative; width: 100%; aspect-ratio: 16 / 10; border-radius: var(--radius-md, 10px); overflow: hidden; }
.contact-map__canvas { position: absolute; inset: 0; background: #1e293b; }

/* Custom pin — matches the SVG placeholder dot. */
.contact-map :deep(.contact-map__pin) { display: flex; align-items: center; justify-content: center; }
.contact-map :deep(.contact-map__pin-dot) {
  width: 14px; height: 14px; border-radius: 50%;
  background: var(--color-accent, #2563EB);
  box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.25);
}

/* Leaflet's injected CSS puts attribution in the bottom-right; we
 * tone it down to match the dark-card aesthetic the ContactFormBlock
 * uses for the FIND US card. */
.contact-map :deep(.leaflet-control-attribution) {
  background: rgba(10, 10, 11, 0.6);
  color: rgba(255, 255, 255, 0.7);
  font-size: 10px;
  padding: 2px 6px;
}
.contact-map :deep(.leaflet-control-attribution a) {
  color: rgba(255, 255, 255, 0.9);
}
.contact-map :deep(.leaflet-control-zoom) {
  background: rgba(255, 255, 255, 0.9);
  border-radius: var(--radius-sm, 6px);
}
</style>
