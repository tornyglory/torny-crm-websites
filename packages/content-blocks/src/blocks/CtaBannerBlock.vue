<script setup lang="ts">
import type { CtaBannerProps } from '../types'
withDefaults(defineProps<CtaBannerProps>(), { background: 'accent', tone: 'light' })
</script>

<template>
  <section class="cta" :class="`cta--${background}`" :data-block-tone="tone">
    <div class="cta__body">
      <h3 class="cta__heading" :data-sh="headingSize">{{ heading }}</h3>
      <p v-if="body" class="cta__text">{{ body }}</p>
    </div>
    <a v-if="ctaHref && ctaLabel" :href="ctaHref" class="cta__btn">{{ ctaLabel }}</a>
  </section>
</template>

<style scoped>
/* Outer vertical breathing room so the colored pill doesn't butt
 * directly against the block above or the footer below (the page-blocks
 * container has zero vertical gap between blocks by design — every
 * block owns its own rhythm). Follows the theme's section-density so
 * Compact/Standard/Airy biases this card the same as everything else.
 * Fallback matches the padding most blocks use for their own vertical
 * space (72px). */
.cta {
  display: flex; align-items: center; justify-content: space-between; gap: 24px;
  padding: 24px 28px;
  border-radius: var(--radius-lg);
  flex-wrap: wrap;
  margin-block: var(--section-density, 72px);
}
.cta--accent { background: var(--accent); color: var(--color-white); }
.cta--ink { background: var(--surface-ink); color: var(--color-white); }
.cta--surface { background: var(--surface-raised); color: var(--text-primary); }
.cta__heading { font-family: var(--font-display); font-size: 20px; font-weight: 600; margin: 0 0 4px; }
.cta__text { font-family: var(--font-body); font-size: 14px; margin: 0; opacity: 0.85; }
.cta__btn { display: inline-block; padding: 10px 18px; background: var(--color-white); color: var(--text-primary); border-radius: var(--radius-full); font-family: var(--font-body); font-size: 13px; font-weight: 600; text-decoration: none; }
.cta--surface .cta__btn { background: var(--accent); color: var(--color-white); }
</style>
