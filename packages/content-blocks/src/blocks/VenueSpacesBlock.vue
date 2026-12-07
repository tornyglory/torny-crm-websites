<script setup lang="ts">
/**
 * Venue spaces — Paper "Pick your patch" design. Editorial header + a
 * grid of hire-able space cards. Each card has a coloured top slab (or
 * photo), badge chip, name, detail rows, hairline, and a price + book
 * CTA at the foot. Owner authors every field.
 */
import { computed, inject, isRef, type Ref } from 'vue'
import {
  BLOCK_CONTEXT_KEY,
  type BlockContext,
  type VenueSpaceItem,
  type VenueSpacesProps,
  type VenueTone,
} from '../types'

const props = withDefaults(defineProps<VenueSpacesProps>(), {
  eyebrow: '',
  heading: 'Pick your patch.',
  ctaLabel: '',
  ctaHref: '',
  spaces: () => [],
})

const ctxRef = inject<Ref<BlockContext> | BlockContext | null>(BLOCK_CONTEXT_KEY, null)
const ctx = computed<BlockContext | null>(() => {
  if (!ctxRef) return null
  return isRef(ctxRef) ? ctxRef.value : ctxRef
})
const brand = computed(() => ctx.value?.brandPrimary ?? 'var(--accent)')

const TONE_GRADIENTS: Record<VenueTone, string> = {
  accent:    'linear-gradient(160deg, var(--color-accent, var(--accent)), var(--color-accent-strong, var(--accent-strong)))',
  ink:       'linear-gradient(160deg, #1f2b36, var(--color-ink))',
  mint:      'linear-gradient(160deg, #22C55E, #14532D)',
  tangerine: 'linear-gradient(160deg, #F97316, #C2410C)',
  violet:    'linear-gradient(160deg, #7C3AED, #4C1D95)',
  sky:       'linear-gradient(160deg, #98D8E8, #4A90A4)',
}
const TONE_ROTATION: VenueTone[] = ['tangerine', 'mint', 'ink', 'violet', 'sky', 'accent']

/** Look up a venue package by matching the space's name (case-insensitive,
 *  trimmed). Admins who've uploaded a hero image on the Venue Packages
 *  page don't need to re-upload it into the block — if the names match,
 *  the block falls back to the package's hero_image_url. */
function matchingPackageImage(space: VenueSpaceItem): string | null {
  const packages = ctx.value?.venuePackages
  if (!packages || packages.length === 0) return null
  const norm = (s: string) => s.trim().toLowerCase()
  const name = norm(space.name)
  const match = packages.find((p) => norm(p.name) === name)
  return match?.hero_image_url ?? null
}

/** Image goes on --slab-image so it can be filtered via a ::before
 *  pseudo without affecting the slab's children. Gradient fallback
 *  stays on the element. Brief 79.
 *
 *  Resolution order: explicit `space.imageUrl` → matching Venue Package
 *  hero image (by name) → coloured tone gradient. The package fallback
 *  means admins who've already uploaded a hero on the Venue Packages
 *  page get it reflected on the website block automatically. */
function slabStyle(space: VenueSpaceItem, index: number): Record<string, string> {
  const out: Record<string, string> = {}
  const imageUrl = space.imageUrl || matchingPackageImage(space)
  if (imageUrl) {
    out['--slab-image'] = `linear-gradient(160deg, rgba(0,0,0,0.05), rgba(0,0,0,0.28)), url("${imageUrl}")`
  } else {
    const tone = space.tone ?? TONE_ROTATION[index % TONE_ROTATION.length]!
    out.background = TONE_GRADIENTS[tone] ?? TONE_GRADIENTS.tangerine!
  }
  return out
}
</script>

<template>
  <section class="vs" :data-block-tone="tone">
    <header class="vs__head">
      <div class="vs__head-copy">
        <div v-if="props.eyebrow" class="vs__eyebrow">
          <span class="vs__eyebrow-dot" />
          <span>{{ props.eyebrow }}</span>
        </div>
        <h2 v-if="props.heading" class="vs__title" :data-sh="props.headingSize">{{ props.heading }}</h2>
      </div>
      <a v-if="props.ctaLabel && props.ctaHref" :href="props.ctaHref" class="vs__cta">
        <span>{{ props.ctaLabel }}</span>
        <svg viewBox="0 0 20 20" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10h12M11 5l5 5-5 5"/></svg>
      </a>
    </header>

    <ul v-if="props.spaces.length > 0" class="vs__grid">
      <li v-for="(space, i) in props.spaces" :key="space.name + i" class="vs__card">
        <div class="vs__slab" :style="slabStyle(space, i)">
          <span v-if="space.badge" class="vs__badge">{{ space.badge }}</span>
        </div>
        <div class="vs__body">
          <h3 class="vs__name">{{ space.name }}</h3>
          <p v-if="space.description" class="vs__desc">{{ space.description }}</p>

          <dl class="vs__facts">
            <div v-if="space.capacity" class="vs__fact">
              <dt>Capacity</dt><dd>{{ space.capacity }}</dd>
            </div>
            <div v-if="space.availability" class="vs__fact">
              <dt>Availability</dt><dd>{{ space.availability }}</dd>
            </div>
            <div v-if="space.included" class="vs__fact">
              <dt>Includes now</dt><dd>{{ space.included }}</dd>
            </div>
          </dl>

          <div v-if="space.price || space.ctaLabel" class="vs__foot">
            <div v-if="space.price" class="vs__price">
              <span class="vs__price-value">{{ space.price }}</span>
              <span v-if="space.priceUnit" class="vs__price-unit">{{ space.priceUnit }}</span>
            </div>
            <a v-if="space.ctaLabel" :href="space.ctaHref || '#'" class="vs__book">
              <span>{{ space.ctaLabel }}</span>
              <svg viewBox="0 0 20 20" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 10h12M11 5l5 5-5 5"/></svg>
            </a>
          </div>
        </div>
      </li>
    </ul>

    <div v-else class="vs__empty">
      <div class="vs__empty-title">No spaces added yet</div>
      <p>Add hire-able spaces (clubhouse, greens, function room) in the block editor.</p>
    </div>
  </section>
</template>

<style scoped>
.vs {
  width: 100vw;
  margin-left: calc(50% - 50vw);
  margin-right: calc(50% - 50vw);
  padding: 96px max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
  box-sizing: border-box;
  background: var(--surface-page);
  color: var(--text-primary);
  display: flex;
  flex-direction: column;
  gap: 48px;
}

.vs__head { display: flex; align-items: flex-end; justify-content: space-between; gap: 32px; padding-bottom: 24px; border-bottom: 1px solid var(--border); }
.vs__head-copy { display: flex; flex-direction: column; gap: 12px; }
.vs__eyebrow { display: inline-flex; align-items: center; gap: 10px; font-family: var(--font-mono); font-size: 11px; font-weight: 500; letter-spacing: 0.08em; color: var(--text-muted); text-transform: uppercase; }
.vs__eyebrow-dot { width: 6px; height: 6px; border-radius: var(--radius-pill, 999px); background: var(--brand); }
.vs__title { font-family: var(--font-display); font-size: clamp(40px, 6vw, 72px); font-weight: var(--weight-semibold, 600); line-height: 1; letter-spacing: -0.02em; margin: 0; }
.vs__cta { display: inline-flex; align-items: center; gap: 6px; font-family: var(--font-mono); font-size: 11px; font-weight: 700; letter-spacing: 0.14em; color: var(--text-muted); text-transform: uppercase; text-decoration: none; white-space: nowrap; }
.vs__cta:hover { color: var(--text-primary); }

.vs__grid { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 20px; }

.vs__card { display: flex; flex-direction: column; background: #fff; border: 1px solid var(--border); border-radius: var(--radius-lg, 20px); overflow: hidden; }
.vs__slab { position: relative; aspect-ratio: 4 / 3; padding: 20px; display: flex; align-items: flex-start; justify-content: flex-end; overflow: hidden; }
/* Image layered behind the slab's children — brief 79. */
.vs__slab::before {
  content: '';
  position: absolute; inset: 0; z-index: 0;
  background-image: var(--slab-image, none);
  background-size: cover;
  background-position: center;
  filter: var(--image-filter, none);
  pointer-events: none;
}
.vs__slab::after {
  content: '';
  position: absolute; inset: 0; z-index: 0;
  background: var(--image-overlay-color, transparent);
  mix-blend-mode: color;
  opacity: var(--image-overlay-opacity, 0);
  pointer-events: none;
}
.vs__slab > * { position: relative; z-index: 1; }
.vs__badge { padding: 6px 12px; background: #fff; color: var(--text-primary); border-radius: var(--radius-pill, 999px); font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; }

.vs__body { display: flex; flex-direction: column; gap: 16px; padding: 24px; }
.vs__name { font-family: var(--font-display); font-size: 24px; font-weight: 700; letter-spacing: -0.02em; color: var(--text-primary); margin: 0; }
.vs__desc { font-family: var(--font-body); font-size: 14px; line-height: 150%; color: var(--color-graphite); margin: -4px 0 0; }

.vs__facts { display: flex; flex-direction: column; margin: 0; }
.vs__fact { display: grid; grid-template-columns: 120px 1fr; gap: 12px; padding: 8px 0; border-top: 1px solid var(--border); align-items: baseline; }
.vs__fact:first-child { border-top: 0; padding-top: 0; }
.vs__fact dt { font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.12em; color: var(--text-muted); text-transform: uppercase; margin: 0; }
.vs__fact dd { font-family: var(--font-body); font-size: 13px; color: var(--text-primary); margin: 0; }

.vs__foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding-top: 16px; border-top: 1px solid var(--border); flex-wrap: wrap; }
.vs__price { display: flex; align-items: baseline; gap: 6px; }
.vs__price-value { font-family: var(--font-display); font-size: 28px; font-weight: 700; letter-spacing: -0.02em; color: var(--text-primary); }
.vs__price-unit { font-family: var(--font-body); font-size: 12px; color: var(--text-muted); }
.vs__book { display: inline-flex; align-items: center; gap: 6px; padding: 10px 18px; background: var(--color-accent, var(--surface-ink)); color: #fff; border-radius: var(--radius-pill, 999px); font-family: var(--font-body); font-size: 13px; font-weight: 600; text-decoration: none; transition: background 120ms; }
.vs__book:hover { background: var(--accent-strong, var(--color-accent-strong, var(--color-graphite))); }

.vs__empty { padding: 48px; text-align: center; background: var(--surface-raised); border: 1px dashed var(--border); border-radius: var(--radius-md, 16px); font-family: var(--font-body); color: var(--text-muted); }
.vs__empty-title { font-family: var(--font-display); font-size: 18px; font-weight: 700; color: var(--text-primary); margin-bottom: 6px; }
.vs__empty p { margin: 0; }

@media (max-width: 1023px) {
  .vs__head { flex-direction: column; align-items: stretch; }
  .vs__grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 599px) {
  .vs__grid { grid-template-columns: 1fr; }
}

/* ─────────────────────────────────────────────────────────────────
   Mobile (≤640px).
   See Paper mobile artboard "Venue Hire · Mobile" (spaces section).
   Compact section head, cards get a wider 16:10 cover (not 4:3),
   facts become right-aligned rows (label left · value right), price
   + book button inline on the same row.
───────────────────────────────────────────────────────────────── */
@media (max-width: 640px) {
  .vs { padding: 28px 20px 24px; gap: 20px; overflow-x: hidden; }

  .vs__head { gap: 12px; padding-bottom: 0; border-bottom: 0; }
  .vs__head-copy { gap: 4px; }
  .vs__eyebrow { font-size: 10px; letter-spacing: 0.08em; }
  .vs__title { font-size: 28px; letter-spacing: -0.02em; line-height: 100%; }
  .vs__cta { align-self: flex-start; }

  .vs__grid { gap: 12px; }
  .vs__card { border-radius: var(--radius-md, 16px); }
  .vs__slab { aspect-ratio: 16 / 10; padding: 14px; }
  .vs__badge { padding: 4px 10px; font-size: 10px; letter-spacing: 0.08em; }

  .vs__body { padding: 18px 20px 20px; gap: 12px; }
  .vs__name { font-size: 22px; letter-spacing: -0.02em; line-height: 100%; }
  .vs__desc { font-size: 13px; line-height: 150%; }

  /* Facts: label left, value right, border between rows */
  .vs__facts { padding: 4px 0; border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); }
  .vs__fact {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 10px 0;
    border-top: 1px solid var(--border);
    grid-template-columns: none;
  }
  .vs__fact:first-child { border-top: 0; padding-top: 10px; }
  .vs__fact dt { font-size: 10px; letter-spacing: 0.08em; }
  .vs__fact dd { font-size: 13px; font-weight: 600; letter-spacing: -0.005em; text-align: right; }

  /* Price + book inline, no top border (facts list already divides) */
  .vs__foot { padding-top: 0; border-top: 0; flex-wrap: nowrap; }
  .vs__price-value { font-size: 26px; letter-spacing: -0.02em; line-height: 100%; }
  .vs__price-unit { font-size: 12px; }
  .vs__book { height: 40px; padding: 0 18px; font-size: 13px; }
}
</style>
