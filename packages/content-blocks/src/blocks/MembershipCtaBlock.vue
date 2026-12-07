<script setup lang="ts">
import type { MembershipCtaProps } from '../types'
withDefaults(defineProps<MembershipCtaProps>(), { ctaLabel: 'Join the club', ctaHref: '/membership' })
</script>

<template>
  <section class="mc" :data-block-tone="tone">
    <div class="mc__inner">
      <h2 class="mc__heading" :data-sh="headingSize">{{ heading }}</h2>
      <p v-if="body" class="mc__body">{{ body }}</p>
      <a :href="ctaHref" class="mc__cta">{{ ctaLabel }}</a>
    </div>
  </section>
</template>

<style scoped>
.mc { padding: 32px 0; }
.mc__inner { background: var(--accent-soft); border-radius: var(--radius-lg); padding: 40px; }
.mc__heading { font-family: var(--font-display); font-size: 32px; font-weight: var(--weight-semibold, 600); letter-spacing: -0.02em; margin: 0 0 12px; color: var(--text-primary); }
.mc__body { font-family: var(--font-body); font-size: 16px; color: var(--color-graphite); margin: 0 0 20px; max-width: 60ch; }
.mc__cta { display: inline-block; padding: 12px 22px; background: var(--accent, var(--color-accent)); color: #fff; border-radius: var(--radius-pill, 999px); font-family: var(--font-body); font-size: 14px; font-weight: 600; text-decoration: none; transition: background 120ms; }
.mc__cta:hover { background: var(--accent-strong, var(--color-accent-strong, var(--color-graphite))); }
</style>
