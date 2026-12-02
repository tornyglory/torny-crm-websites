<script setup lang="ts">
/**
 * AnalyticsHead — Brief 100 §7. Injects GA4 + GTM loaders into `<head>`
 * with Google Consent Mode v2 defaults, and (optionally) renders the
 * minimal consent bar. Reads the `analytics` block from the `/site`
 * payload — the Nuxt layout passes it through verbatim.
 *
 * Contract:
 *   - `settings` null  → render nothing, append nothing. Nuxt layout
 *     already null-checks and may skip this component entirely; we
 *     belt-and-braces here too.
 *   - `settings.cookie_banner = false` → load scripts immediately, no
 *     consent chrome, no cookies dialog.
 *   - `settings.cookie_banner = true`  → load scripts with Consent Mode
 *     v2 denied-state defaults AND render the consent bar until the
 *     visitor accepts/rejects (choice persisted in localStorage).
 *
 * Why not Vue `<Teleport>` with inline `<script>`: the compiler strips
 * side-effect tags (`<script>`, `<style>`) from any template, including
 * teleported ones. So we build the script nodes programmatically and
 * append them to `document.head` in `onMounted`. The consent bar + GTM
 * `<noscript>` iframe stay as teleported template elements — those are
 * safe DOM, not side-effect tags.
 *
 * SSR note: scripts are appended client-side only. The first few beacons
 * (hero paint + initial navigation) won't be captured. For a v1 this is
 * acceptable; migrate to Nuxt `useHead()` in the layout if we ever need
 * SSR-ed script tags. Keeping content-blocks framework-agnostic is the
 * current priority.
 */
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'

export interface AnalyticsSettingsProp {
  /** `G-` + 8–10 uppercase alphanumerics. Server validates per brief 100 §4.2. */
  ga4_measurement_id: string | null
  /** `GTM-` + 7–8 uppercase alphanumerics. */
  gtm_container_id: string | null
  /** When true, show the consent bar + default all storage denied. */
  cookie_banner: boolean
}

const props = defineProps<{
  settings: AnalyticsSettingsProp | null
}>()

const STORAGE_KEY = 'torny_consent'
type ConsentState = 'unknown' | 'granted' | 'denied'

const consent = ref<ConsentState>('unknown')

/** Marker attribute on script elements we own so we can clean them up on
 *  unmount / settings change without touching other scripts the host app
 *  put in the head. */
const OWNED_MARKER = 'data-torny-analytics'

const hasAnything = computed(() =>
  !!(props.settings && (props.settings.ga4_measurement_id || props.settings.gtm_container_id)),
)

const needsBanner = computed(
  () => hasAnything.value && props.settings?.cookie_banner === true,
)

const showBar = computed(() => needsBanner.value && consent.value === 'unknown')

const gtmNoscriptSrc = computed(() => {
  const id = props.settings?.gtm_container_id
  return id ? `https://www.googletagmanager.com/ns.html?id=${id}` : ''
})

// ── Script injection ──────────────────────────────────────────────

/** Create a Vue-owned inline script with the given source text. */
function makeInline(text: string): HTMLScriptElement {
  const el = document.createElement('script')
  el.setAttribute(OWNED_MARKER, '')
  el.text = text
  return el
}

/** Create a Vue-owned external script tag (async by default — fire-and-forget). */
function makeExternal(src: string): HTMLScriptElement {
  const el = document.createElement('script')
  el.setAttribute(OWNED_MARKER, '')
  el.async = true
  el.src = src
  return el
}

/** Remove every script we own from the head. Called on unmount AND whenever
 *  `settings` changes so we never leave stale IDs loading. */
function clearOwnedScripts(): void {
  if (typeof document === 'undefined') return
  const owned = document.head.querySelectorAll(`script[${OWNED_MARKER}]`)
  owned.forEach((el) => el.remove())
}

/** Build + append the scripts in required order:
 *    1. Consent Mode v2 defaults (only when cookie banner is on)
 *    2. GTM loader (only when gtm id set)
 *    3. GA4 loader + config (only when ga4 id set)
 *  Order matters — Google needs the consent-default call before the
 *  loaders so denied state applies to every beacon. */
function injectScripts(): void {
  if (typeof document === 'undefined') return
  if (!hasAnything.value || !props.settings) return

  const frag = document.createDocumentFragment()

  if (needsBanner.value) {
    frag.appendChild(makeInline(`
      window.dataLayer = window.dataLayer || [];
      function gtag(){dataLayer.push(arguments);}
      gtag('consent', 'default', {
        ad_storage: 'denied',
        ad_user_data: 'denied',
        ad_personalization: 'denied',
        analytics_storage: 'denied',
        functionality_storage: 'granted',
        security_storage: 'granted'
      });
    `))
  }

  const gtmId = props.settings.gtm_container_id
  if (gtmId) {
    frag.appendChild(makeInline(`
      (function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
      new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
      j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
      'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
      })(window,document,'script','dataLayer','${gtmId}');
    `))
  }

  const ga4Id = props.settings.ga4_measurement_id
  if (ga4Id) {
    frag.appendChild(makeExternal(`https://www.googletagmanager.com/gtag/js?id=${ga4Id}`))
    frag.appendChild(makeInline(`
      window.dataLayer = window.dataLayer || [];
      function gtag(){dataLayer.push(arguments);}
      gtag('js', new Date());
      gtag('config', '${ga4Id}');
    `))
  }

  document.head.appendChild(frag)
}

onMounted(() => {
  // Rehydrate consent choice before anything else so the bar doesn't
  // flash on returning visitors.
  if (typeof localStorage !== 'undefined') {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored === 'granted' || stored === 'denied') consent.value = stored
  }
  injectScripts()
})

onBeforeUnmount(() => {
  clearOwnedScripts()
})

// If settings change at runtime (e.g. live preview tweaking the CRM
// values), rip the old scripts out and inject the new set. Rare in
// prod — critical in dev.
watch(
  () => props.settings,
  () => {
    clearOwnedScripts()
    injectScripts()
  },
  { deep: true },
)

// ── Consent bar actions ──────────────────────────────────────────

function accept() {
  consent.value = 'granted'
  if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, 'granted')
  updateConsent('granted')
}
function reject() {
  consent.value = 'denied'
  if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, 'denied')
  updateConsent('denied')
}

/** Push a consent update through the already-loaded gtag. Safe no-op if
 *  gtag isn't on the page (e.g. CSP blocked the loader). */
function updateConsent(state: 'granted' | 'denied') {
  if (typeof window === 'undefined') return
  const w = window as unknown as { gtag?: (...args: unknown[]) => void }
  if (typeof w.gtag !== 'function') return
  const storage = state === 'granted' ? 'granted' : 'denied'
  w.gtag('consent', 'update', {
    ad_storage: storage,
    ad_user_data: storage,
    ad_personalization: storage,
    analytics_storage: storage,
  })
}
</script>

<template>
  <!-- Zero visible markup when nothing's configured — the script injection
       happens in onMounted, not in the template. -->
  <template v-if="hasAnything">
    <!-- GTM's noscript iframe — spec-mandated when GTM is in use.
         Safe (not a side-effect tag), so teleport to body is allowed. -->
    <Teleport v-if="gtmNoscriptSrc" to="body">
      <noscript>
        <iframe
          :src="gtmNoscriptSrc"
          height="0"
          width="0"
          style="display:none;visibility:hidden"
        />
      </noscript>
    </Teleport>

    <!-- Consent bar — minimal, bottom-anchored, two buttons. Shows only
         when `cookie_banner = true` AND the visitor hasn't picked yet. -->
    <Teleport v-if="showBar" to="body">
      <div class="consent-bar" role="dialog" aria-live="polite" aria-label="Cookie consent">
        <div class="consent-bar__copy">
          We use cookies to measure site traffic. Accept to help us improve, or reject to opt out.
        </div>
        <div class="consent-bar__actions">
          <button type="button" class="consent-bar__btn consent-bar__btn--ghost" @click="reject">
            Reject
          </button>
          <button type="button" class="consent-bar__btn consent-bar__btn--primary" @click="accept">
            Accept
          </button>
        </div>
      </div>
    </Teleport>
  </template>
</template>

<style scoped>
.consent-bar {
  position: fixed;
  left: 16px;
  right: 16px;
  bottom: 16px;
  z-index: 9999;
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 16px;
  background: #0A0A0B;
  color: #fff;
  border-radius: 12px;
  box-shadow: 0 12px 32px -8px rgba(0, 0, 0, 0.35);
  font-family: var(--font-body, system-ui, sans-serif);
}
.consent-bar__copy {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  line-height: 1.5;
}
.consent-bar__actions {
  display: inline-flex;
  gap: 8px;
  flex-shrink: 0;
}
.consent-bar__btn {
  padding: 8px 16px;
  border-radius: 999px;
  font-family: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  border: 0;
  white-space: nowrap;
}
.consent-bar__btn--ghost {
  background: transparent;
  color: rgba(255, 255, 255, 0.75);
  border: 1px solid rgba(255, 255, 255, 0.25);
}
.consent-bar__btn--ghost:hover { background: rgba(255, 255, 255, 0.08); }
.consent-bar__btn--primary {
  background: #fff;
  color: #0A0A0B;
}
.consent-bar__btn--primary:hover { background: rgba(255, 255, 255, 0.9); }

@media (max-width: 640px) {
  .consent-bar {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }
  .consent-bar__actions {
    justify-content: flex-end;
  }
}
</style>
