<script setup lang="ts">
/**
 * Brief 129 FE §5.3 — pair of pickers for the header + footer layout
 * variants. Renders two grids of preview tiles; each tile has a
 * JS-drawn preview of the variant's layout + capability chips. Clicking
 * a tile PATCHes the backend and emits `update:headerSlug` /
 * `update:footerSlug` to the parent panel for autosave coalescing.
 *
 * Lives next to StylePicker / FontPicker / ColorSchemePicker in the
 * Settings → Brand panel; the shape of props + emits mirrors
 * StylePicker's exactly so the existing panel's debounce + save flow
 * works without a special case.
 */
import { computed, onMounted, ref, watch } from 'vue'
import {
  ApiError,
  chromeVariants,
  type ChromeHeaderVariant,
  type ChromeFooterVariant,
} from '@torny/api-client'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  clubId: number | null | undefined
  headerSlug: string | null | undefined
  footerSlug: string | null | undefined
}>()

const emit = defineEmits<{
  (e: 'update:headerSlug', value: string | null): void
  (e: 'update:footerSlug', value: string | null): void
}>()

const toast = useToast()

const headers = ref<ChromeHeaderVariant[]>([])
const footers = ref<ChromeFooterVariant[]>([])
const defaultHeader = ref<string>('classic')
const defaultFooter = ref<string>('columns')
const loading = ref(true)
const savingHeader = ref<string | null>(null)
const savingFooter = ref<string | null>(null)
/** Backend isn't live → PATCH silently falls through to local preview. */
const usingLocalFallback = ref(false)

/** Local mirror of the brief 129 §2 list, so the picker renders even
 *  if the backend endpoint hiccups. Same strategy StylePicker uses. */
const FALLBACK_HEADERS: ChromeHeaderVariant[] = [
  { slug: 'classic',   name: 'Classic',   description: 'Logo left, nav centre, utility right. The default.',
    height: { desktop: 87, mobile: 73 },
    capabilities: { shows_tagline: false, shows_today_game: false, sticky_safe: true },
    preview_image_url: null, is_default: true },
  { slug: 'centered',  name: 'Centered',  description: 'Logo centred as a masthead; nav splits left + right of the lockup.',
    height: { desktop: 120, mobile: 104 },
    capabilities: { shows_tagline: true, shows_today_game: false, sticky_safe: true },
    preview_image_url: null },
  { slug: 'minimal',   name: 'Minimal',   description: 'Logo lockup left, "Menu" word-pill right. Nav opens in a drawer.',
    height: { desktop: 72, mobile: 64 },
    capabilities: { shows_tagline: false, shows_today_game: false, sticky_safe: true },
    preview_image_url: null },
  { slug: 'billboard', name: 'Billboard', description: 'Inverted ink band with the club name slab + today\'s game; utility strip below.',
    height: { desktop: 180, mobile: 180 },
    capabilities: { shows_tagline: true, shows_today_game: true, sticky_safe: false },
    preview_image_url: null },
]

const FALLBACK_FOOTERS: ChromeFooterVariant[] = [
  { slug: 'columns', name: 'Columns', description: '4-column dark footer with address, nav, legal, socials.',
    height: { desktop: 403, mobile: 820 },
    capabilities: { shows_hours_table: false, shows_signup_form: false, shows_status_chip: true },
    preview_image_url: null, is_default: true },
  { slug: 'minimal', name: 'Minimal', description: 'Single row: © + socials + legal. ~96 px tall.',
    height: { desktop: 96, mobile: 128 },
    capabilities: { shows_hours_table: false, shows_signup_form: false, shows_status_chip: false },
    preview_image_url: null },
  { slug: 'address', name: 'Address', description: 'Three-card grid — visit / hours / contact — with hairline dividers.',
    height: { desktop: 360, mobile: 640 },
    capabilities: { shows_hours_table: true, shows_signup_form: false, shows_status_chip: true },
    preview_image_url: null },
  { slug: 'signup',  name: 'Signup',  description: 'Hero CTA copy + email capture pill above the legal row.',
    height: { desktop: 320, mobile: 540 },
    capabilities: { shows_hours_table: false, shows_signup_form: true, shows_status_chip: false },
    preview_image_url: null },
]

const localHeader = ref<string | null>(props.headerSlug ?? null)
const localFooter = ref<string | null>(props.footerSlug ?? null)

watch(() => props.headerSlug, (v) => { if (savingHeader.value === null) localHeader.value = v ?? null })
watch(() => props.footerSlug, (v) => { if (savingFooter.value === null) localFooter.value = v ?? null })

const effectiveHeader = computed(() => localHeader.value ?? defaultHeader.value)
const effectiveFooter = computed(() => localFooter.value ?? defaultFooter.value)

async function loadVariants() {
  loading.value = true
  try {
    const res = await chromeVariants.list()
    if (!res.headers?.length || !res.footers?.length) {
      headers.value = FALLBACK_HEADERS
      footers.value = FALLBACK_FOOTERS
      usingLocalFallback.value = true
    } else {
      headers.value = res.headers
      footers.value = res.footers
      defaultHeader.value = res.default_header_slug
      defaultFooter.value = res.default_footer_slug
      usingLocalFallback.value = false
    }
  } catch {
    headers.value = FALLBACK_HEADERS
    footers.value = FALLBACK_FOOTERS
    usingLocalFallback.value = true
  } finally {
    loading.value = false
  }
}

async function patchClub(slug: { header?: string | null; footer?: string | null }) {
  if (!props.clubId) {
    toast.error('No active club — refresh and try again.')
    return false
  }
  try {
    await chromeVariants.updateForClub(props.clubId, {
      ...(slug.header !== undefined ? { header_variant: slug.header } : {}),
      ...(slug.footer !== undefined ? { footer_variant: slug.footer } : {}),
    })
    return true
  } catch (err) {
    if (usingLocalFallback.value) {
      // Endpoint not up yet — accept the local change silently.
      return true
    }
    const msg = err instanceof ApiError ? err.message : 'Could not save chrome variant'
    toast.error(msg || 'Could not save chrome variant')
    return false
  }
}

async function pickHeader(slug: string) {
  if (slug === effectiveHeader.value) return
  const previous = localHeader.value
  localHeader.value = slug
  savingHeader.value = slug
  const name = headers.value.find((h) => h.slug === slug)?.name ?? slug
  const ok = await patchClub({ header: slug })
  if (ok) {
    emit('update:headerSlug', slug)
    if (usingLocalFallback.value) toast.info(`Header set to ${name} (local preview only).`)
    else toast.success(`Header set to ${name}.`)
  } else {
    localHeader.value = previous
  }
  savingHeader.value = null
}

async function pickFooter(slug: string) {
  if (slug === effectiveFooter.value) return
  const previous = localFooter.value
  localFooter.value = slug
  savingFooter.value = slug
  const name = footers.value.find((f) => f.slug === slug)?.name ?? slug
  const ok = await patchClub({ footer: slug })
  if (ok) {
    emit('update:footerSlug', slug)
    if (usingLocalFallback.value) toast.info(`Footer set to ${name} (local preview only).`)
    else toast.success(`Footer set to ${name}.`)
  } else {
    localFooter.value = previous
  }
  savingFooter.value = null
}

async function resetHeader() {
  if (!props.clubId || localHeader.value === null) return
  const previous = localHeader.value
  localHeader.value = null
  savingHeader.value = defaultHeader.value
  const ok = await patchClub({ header: null })
  if (ok) {
    emit('update:headerSlug', null)
    toast.success(usingLocalFallback.value ? 'Header reset (local preview only).' : 'Header reset to default.')
  } else {
    localHeader.value = previous
  }
  savingHeader.value = null
}

async function resetFooter() {
  if (!props.clubId || localFooter.value === null) return
  const previous = localFooter.value
  localFooter.value = null
  savingFooter.value = defaultFooter.value
  const ok = await patchClub({ footer: null })
  if (ok) {
    emit('update:footerSlug', null)
    toast.success(usingLocalFallback.value ? 'Footer reset (local preview only).' : 'Footer reset to default.')
  } else {
    localFooter.value = previous
  }
  savingFooter.value = null
}

onMounted(loadVariants)

/** Human-readable capability chip labels — only the "true" flags get
 *  a chip so the tiles stay quiet. Keeps the vocabulary synced with
 *  brief 129 §2.1 / §2.2. */
function headerChips(h: ChromeHeaderVariant): string[] {
  const out: string[] = []
  if (h.capabilities.shows_today_game) out.push("Today's game")
  if (h.capabilities.shows_tagline) out.push('Tagline')
  if (h.capabilities.sticky_safe === false) out.push('No sticky')
  return out
}
function footerChips(f: ChromeFooterVariant): string[] {
  const out: string[] = []
  if (f.capabilities.shows_hours_table) out.push('Hours table')
  if (f.capabilities.shows_signup_form) out.push('Signup form')
  if (f.capabilities.shows_status_chip) out.push('Status chip')
  return out
}
</script>

<template>
  <div class="cvp">
    <!-- ─── Header picker ────────────────────────────────────────── -->
    <section class="cvp__section">
      <div class="cvp__head">
        <div>
          <h3 class="cvp__title">Header layout</h3>
          <p class="cvp__hint">Where your logo + nav sit across the top of every page.</p>
        </div>
        <button
          v-if="localHeader !== null"
          type="button"
          class="cvp__reset"
          :disabled="savingHeader !== null"
          @click="resetHeader"
        >↺ Reset</button>
      </div>

      <div v-if="loading" class="cvp__loading">Loading layouts…</div>

      <div v-else class="cvp__grid">
        <button
          v-for="h in headers"
          :key="h.slug"
          type="button"
          class="cvp__card"
          :class="{
            'cvp__card--active': effectiveHeader === h.slug,
            'cvp__card--saving': savingHeader === h.slug,
          }"
          :disabled="savingHeader !== null"
          @click="pickHeader(h.slug)"
        >
          <!-- JS-drawn header preview. Each variant gets a bespoke layout
               hint so owners read the character at a glance (see css below
               for `.cvp__preview--h-*`). -->
          <div class="cvp__preview" :class="`cvp__preview--h-${h.slug}`">
            <template v-if="h.slug === 'classic'">
              <div class="cvp__p-dot" />
              <div class="cvp__p-row cvp__p-row--center">
                <div class="cvp__p-pip" /><div class="cvp__p-pip" /><div class="cvp__p-pip" />
              </div>
              <div class="cvp__p-pill" />
            </template>
            <template v-else-if="h.slug === 'centered'">
              <div class="cvp__p-row cvp__p-row--sides"><div class="cvp__p-pip" /><div class="cvp__p-pip" /></div>
              <div class="cvp__p-mast" />
              <div class="cvp__p-row cvp__p-row--sides"><div class="cvp__p-pip" /><div class="cvp__p-pip" /></div>
            </template>
            <template v-else-if="h.slug === 'minimal'">
              <div class="cvp__p-dot" />
              <div class="cvp__p-pill cvp__p-pill--ghost" />
            </template>
            <template v-else-if="h.slug === 'billboard'">
              <div class="cvp__p-band">
                <div class="cvp__p-slab" />
                <div class="cvp__p-pill cvp__p-pill--on-dark" />
              </div>
              <div class="cvp__p-row cvp__p-row--center">
                <div class="cvp__p-pip" /><div class="cvp__p-pip" /><div class="cvp__p-pip" /><div class="cvp__p-pip" />
              </div>
            </template>
          </div>

          <div class="cvp__card-head">
            <div class="cvp__card-name">{{ h.name }}</div>
            <div v-if="effectiveHeader === h.slug" class="cvp__badge">
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                <path d="M3 8.5L6.5 12L13 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              <span>{{ localHeader === null ? 'Default' : 'Selected' }}</span>
            </div>
          </div>

          <div class="cvp__card-desc">{{ h.description }}</div>

          <div v-if="headerChips(h).length" class="cvp__chips">
            <span v-for="c in headerChips(h)" :key="c" class="cvp__chip">{{ c }}</span>
          </div>
        </button>
      </div>
    </section>

    <!-- ─── Footer picker ────────────────────────────────────────── -->
    <section class="cvp__section">
      <div class="cvp__head">
        <div>
          <h3 class="cvp__title">Footer layout</h3>
          <p class="cvp__hint">How your site wraps up — tell visitors where to go next.</p>
        </div>
        <button
          v-if="localFooter !== null"
          type="button"
          class="cvp__reset"
          :disabled="savingFooter !== null"
          @click="resetFooter"
        >↺ Reset</button>
      </div>

      <div v-if="loading" class="cvp__loading">Loading layouts…</div>

      <div v-else class="cvp__grid">
        <button
          v-for="f in footers"
          :key="f.slug"
          type="button"
          class="cvp__card"
          :class="{
            'cvp__card--active': effectiveFooter === f.slug,
            'cvp__card--saving': savingFooter === f.slug,
          }"
          :disabled="savingFooter !== null"
          @click="pickFooter(f.slug)"
        >
          <div class="cvp__preview cvp__preview--dark" :class="`cvp__preview--f-${f.slug}`">
            <template v-if="f.slug === 'columns'">
              <div class="cvp__p-cols">
                <div class="cvp__p-col" />
                <div class="cvp__p-col" />
                <div class="cvp__p-col" />
                <div class="cvp__p-col" />
              </div>
            </template>
            <template v-else-if="f.slug === 'minimal'">
              <div class="cvp__p-row cvp__p-row--spread">
                <div class="cvp__p-dot" />
                <div class="cvp__p-row cvp__p-row--tight">
                  <div class="cvp__p-pip cvp__p-pip--light" />
                  <div class="cvp__p-pip cvp__p-pip--light" />
                  <div class="cvp__p-pip cvp__p-pip--light" />
                </div>
              </div>
            </template>
            <template v-else-if="f.slug === 'address'">
              <div class="cvp__p-cards">
                <div class="cvp__p-cardbox" />
                <div class="cvp__p-cardbox" />
                <div class="cvp__p-cardbox" />
              </div>
            </template>
            <template v-else-if="f.slug === 'signup'">
              <div class="cvp__p-slab cvp__p-slab--on-dark" />
              <div class="cvp__p-input" />
            </template>
          </div>

          <div class="cvp__card-head">
            <div class="cvp__card-name">{{ f.name }}</div>
            <div v-if="effectiveFooter === f.slug" class="cvp__badge">
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none">
                <path d="M3 8.5L6.5 12L13 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
              </svg>
              <span>{{ localFooter === null ? 'Default' : 'Selected' }}</span>
            </div>
          </div>

          <div class="cvp__card-desc">{{ f.description }}</div>

          <div v-if="footerChips(f).length" class="cvp__chips">
            <span v-for="c in footerChips(f)" :key="c" class="cvp__chip">{{ c }}</span>
          </div>
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.cvp { display: flex; flex-direction: column; gap: 28px; }
.cvp__section { display: flex; flex-direction: column; gap: 14px; }
.cvp__head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.cvp__title { font-family: var(--font-body); font-size: 14px; font-weight: 600; color: var(--color-ink); margin: 0; }
.cvp__hint { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); margin: 4px 0 0; max-width: 480px; line-height: 145%; }

.cvp__reset {
  padding: 6px 12px;
  background: transparent;
  border: 1px solid var(--color-hairline);
  border-radius: 6px;
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: 500;
  color: var(--color-fog);
  cursor: pointer;
  transition: color 0.12s ease, border-color 0.12s ease, background-color 0.12s ease;
}
.cvp__reset:hover:not(:disabled) { color: var(--color-ink); border-color: var(--color-ink); background: var(--color-surface); }
.cvp__reset:disabled { opacity: 0.5; cursor: not-allowed; }

.cvp__loading { padding: 40px 20px; text-align: center; color: var(--color-fog); font-family: var(--font-body); font-size: 13px; }

.cvp__grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; }

.cvp__card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  background: var(--color-ground);
  border: 1.5px solid var(--color-hairline);
  border-radius: 12px;
  text-align: left;
  cursor: pointer;
  transition: border-color 0.12s ease, box-shadow 0.12s ease, transform 0.12s ease;
}
.cvp__card:hover:not(:disabled) { border-color: var(--color-ink); transform: translateY(-1px); }
.cvp__card--active { border-color: var(--color-ink); box-shadow: 0 0 0 1px var(--color-ink) inset; }
.cvp__card--saving { opacity: 0.6; }
.cvp__card:disabled { cursor: not-allowed; }

.cvp__card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.cvp__card-name { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); }
.cvp__card-desc { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); line-height: 140%; }

.cvp__badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  background: var(--color-ink);
  color: var(--color-ground);
  font-family: var(--font-body);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.02em;
  border-radius: 999px;
  text-transform: uppercase;
}

.cvp__chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 2px; }
.cvp__chip {
  padding: 2px 7px;
  background: var(--color-surface);
  color: var(--color-fog);
  font-family: var(--font-body);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.02em;
  border-radius: 999px;
}

/* ── Preview canvas + shared bits ─────────────────────────────── */
.cvp__preview {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: stretch;
  gap: 6px;
  padding: 10px 12px;
  background: var(--color-surface);
  border-radius: 8px;
  height: 72px;
  overflow: hidden;
}
.cvp__preview--dark { background: var(--color-ink); }

.cvp__p-dot { width: 18px; height: 10px; background: var(--color-ink); border-radius: 3px; }
.cvp__preview--dark .cvp__p-dot { background: var(--color-mute); }

.cvp__p-pip { width: 14px; height: 2.5px; background: var(--color-graphite); border-radius: 999px; }
.cvp__p-pip--light { background: var(--color-mute); }

.cvp__p-row { display: flex; align-items: center; gap: 6px; }
.cvp__p-row--center { justify-content: center; }
.cvp__p-row--sides { justify-content: space-between; }
.cvp__p-row--spread { justify-content: space-between; align-items: center; }
.cvp__p-row--tight { gap: 4px; }

.cvp__p-pill { height: 10px; width: 36px; background: var(--color-ink); border-radius: 999px; }
.cvp__p-pill--ghost { background: transparent; border: 1px solid var(--color-ink); }
.cvp__p-pill--on-dark { background: var(--color-ground); }

.cvp__p-mast { height: 18px; width: 72px; background: var(--color-ink); border-radius: 3px; margin: 0 auto; }

.cvp__p-band {
  position: absolute; left: 0; right: 0; top: 0; height: 42px;
  background: var(--color-ink);
  display: flex; align-items: center; justify-content: space-between;
  padding: 0 10px;
}
.cvp__p-slab { width: 68px; height: 14px; background: var(--color-ground); border-radius: 2px; }
.cvp__p-slab--on-dark { width: 80%; height: 14px; background: var(--color-ground); border-radius: 2px; margin: 0 auto 8px; }

.cvp__preview--h-billboard { padding-top: 48px; padding-bottom: 10px; }

/* ── Footer preview specifics ─────────────────────────────────── */
.cvp__p-cols { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
.cvp__p-col { height: 32px; background: var(--color-graphite); border-radius: 3px; }

.cvp__p-cards { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
.cvp__p-cardbox { height: 36px; background: var(--color-graphite); border-radius: 4px; }

.cvp__p-input { height: 16px; width: 70%; background: var(--color-ground); border-radius: 999px; margin: 0 auto; }
</style>
