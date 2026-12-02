<script setup lang="ts">
/**
 * Image detail — lightbox-style viewer over the Settings → Images grid
 * (brief 132). Shows a full-size preview, metadata, and the "used in"
 * list; lets the owner page through the library with prev/next buttons
 * or arrow keys, and trigger delete without closing the browse context.
 *
 * Deliberately presentational — the parent (`SettingsImagesPanel`) owns
 * the list, the current selection, and wires the delete event into the
 * existing refs-aware confirm flow.
 */
import { computed, onMounted, onUnmounted, watch } from 'vue'
import type { LibraryImage } from '@torny/api-client'
import CrmModal from '@/components/modals/CrmModal.vue'

const props = defineProps<{
  open: boolean
  images: LibraryImage[]
  currentCfId: string | null
}>()

const emit = defineEmits<{
  close: []
  nav: [cloudflareImageId: string]
  delete: [image: LibraryImage]
}>()

const currentIndex = computed(() => {
  if (props.currentCfId == null) return -1
  return props.images.findIndex((img) => img.cloudflare_image_id === props.currentCfId)
})

const current = computed<LibraryImage | null>(() => {
  const i = currentIndex.value
  if (i < 0) return null
  return props.images[i] ?? null
})

const hasPrev = computed(() => currentIndex.value > 0)
const hasNext = computed(() => currentIndex.value >= 0 && currentIndex.value < props.images.length - 1)

const positionLabel = computed(() => {
  if (currentIndex.value < 0) return ''
  return `${currentIndex.value + 1} of ${props.images.length}`
})

// Prefer the uploader's filename as the headline; fall back gracefully.
const titleText = computed(() => {
  const img = current.value
  if (!img) return 'Image'
  return img.original_filename || img.alt || 'Untitled image'
})

const useCountLabel = computed(() => {
  const img = current.value
  if (!img) return ''
  if (img.use_count === 0) return 'Not used anywhere'
  if (img.use_count === 1) return 'Used in 1 place'
  return `Used in ${img.use_count} places`
})

function sourceLabel(src: LibraryImage['sources'][number]): string {
  switch (src.kind) {
    case 'block':         return `Website block (${src.page_slug} page)`
    case 'club_setting':  return src.field === 'logo_url'    ? 'Club logo'
                                : src.field === 'favicon_url' ? 'Favicon'
                                                              : `Club setting (${src.field})`
    case 'venue_package': return `Venue package #${src.package_id} hero`
    case 'tournament':    return `Tournament #${src.tournament_id}`
  }
}

function prev(): void {
  if (!hasPrev.value) return
  const nextImg = props.images[currentIndex.value - 1]
  if (nextImg) emit('nav', nextImg.cloudflare_image_id)
}

function next(): void {
  if (!hasNext.value) return
  const nextImg = props.images[currentIndex.value + 1]
  if (nextImg) emit('nav', nextImg.cloudflare_image_id)
}

function requestDelete(): void {
  if (current.value) emit('delete', current.value)
}

// Keyboard nav — left/right for prev/next. Escape is already wired into
// CrmModal's overlay close.
function onKey(e: KeyboardEvent): void {
  if (!props.open) return
  if (e.key === 'ArrowLeft')  { e.preventDefault(); prev() }
  if (e.key === 'ArrowRight') { e.preventDefault(); next() }
}

onMounted(() => window.addEventListener('keydown', onKey))
onUnmounted(() => window.removeEventListener('keydown', onKey))

// If the parent swaps the images list out from under us (e.g. search
// filter changes while the modal is open), close rather than dangle.
watch(() => props.images.length, (len) => {
  if (!props.open) return
  if (currentIndex.value < 0 || currentIndex.value >= len) emit('close')
})
</script>

<template>
  <CrmModal
    :open="open"
    eyebrow="Image library"
    :title="titleText"
    width="lg"
    @close="emit('close')"
  >
    <div v-if="current" class="detail">
      <!-- Preview with side-anchored prev/next -->
      <div class="detail__stage">
        <button
          v-if="hasPrev"
          type="button"
          class="detail__nav detail__nav--prev"
          aria-label="Previous image"
          @click="prev"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
        </button>

        <img :src="current.public_url" :alt="current.alt || titleText" class="detail__img" />

        <button
          v-if="hasNext"
          type="button"
          class="detail__nav detail__nav--next"
          aria-label="Next image"
          @click="next"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
        </button>

        <span v-if="positionLabel" class="detail__position">{{ positionLabel }}</span>
      </div>

      <!-- Metadata -->
      <dl class="detail__meta">
        <div v-if="current.alt" class="detail__row">
          <dt>Alt text</dt><dd>{{ current.alt }}</dd>
        </div>
        <div v-if="current.caption" class="detail__row">
          <dt>Caption</dt><dd>{{ current.caption }}</dd>
        </div>
        <div class="detail__row">
          <dt>Uploaded</dt><dd>{{ new Date(current.first_uploaded_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) }}</dd>
        </div>
        <div class="detail__row">
          <dt>Usage</dt><dd>{{ useCountLabel }}</dd>
        </div>
      </dl>

      <!-- "Used in" list — only render when there's at least one ref -->
      <section v-if="current.sources.length > 0" class="sources">
        <h3 class="sources__title">Where this is wired</h3>
        <ul class="sources__list">
          <li v-for="(src, i) in current.sources" :key="i" class="sources__item">
            {{ sourceLabel(src) }}
          </li>
        </ul>
      </section>
    </div>

    <template #footer>
      <button type="button" class="btn btn--outline" @click="emit('close')">Close</button>
      <button
        type="button"
        class="btn btn--primary detail__danger"
        :disabled="!current"
        @click="requestDelete"
      >
        <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M3 4h10M6 4V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1M5 4l1 9a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1l1-9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
        Delete image
      </button>
    </template>
  </CrmModal>
</template>

<style scoped>
.detail { display: flex; flex-direction: column; gap: 18px; }

.detail__stage {
  position: relative;
  background: var(--color-surface);
  border-radius: 12px;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 240px;
}
.detail__img {
  display: block;
  max-width: 100%;
  max-height: 480px;
  width: auto;
  height: auto;
  object-fit: contain;
}

.detail__nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 36px;
  height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid var(--color-hairline);
  border-radius: 999px;
  color: var(--color-ink);
  cursor: pointer;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.08);
}
.detail__nav:hover { background: #fff; }
.detail__nav:focus-visible { outline: none; box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-accent) 25%, transparent); }
.detail__nav--prev { left: 12px; }
.detail__nav--next { right: 12px; }

.detail__position {
  position: absolute;
  bottom: 10px;
  right: 12px;
  padding: 3px 10px;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  border-radius: 999px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.08em;
}

.detail__meta { display: grid; gap: 6px; margin: 0; }
.detail__row { display: grid; grid-template-columns: 110px 1fr; gap: 12px; padding: 6px 0; border-bottom: 1px solid var(--color-hairline); }
.detail__row:last-child { border-bottom: 0; }
.detail__row dt {
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-fog);
  font-weight: 700;
  padding-top: 2px;
}
.detail__row dd {
  margin: 0;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
  word-break: break-word;
}

.sources { background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 10px; padding: 14px 16px; }
.sources__title {
  margin: 0 0 8px;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  color: var(--color-fog);
  font-weight: 700;
}
.sources__list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; }
.sources__item { font-family: var(--font-body); font-size: 12px; color: var(--color-ink); }

/* Button vocab — mirrors Members Remove so the modal footer looks like
 * the house pattern. */
.btn { display: inline-flex; align-items: center; gap: 6px; padding: 8px 16px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; border: 0; white-space: nowrap; }
.btn--outline { background: #fff; color: var(--color-ink); border: 1px solid var(--color-hairline); }
.btn--outline:hover:not(:disabled) { background: var(--color-surface); }
.btn--primary { background: var(--color-ink); color: #fff; transition: background 0.15s ease; }
.btn--primary:hover:not(:disabled) { background: var(--color-graphite); }
.btn--primary:disabled { opacity: 0.5; cursor: not-allowed; }

.detail__danger { background: #991B1B; color: #fff; }
.detail__danger:not(:disabled):hover { background: #7F1D1D; }
</style>
