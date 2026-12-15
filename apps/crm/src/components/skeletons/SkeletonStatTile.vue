<script setup lang="ts">
/**
 * One stat-tile skeleton. Matches the dimensions of the live
 * `.ana__tot` tiles used on the dashboard (padding 14/16, radius 12,
 * label 11px + big value ~28px + optional sub 11px) so the real tile
 * can slot in without any layout shift.
 */
import Skeleton from '@/components/Skeleton.vue'

withDefaults(defineProps<{
  /** `solid` = painted surface tile (default). `headline` adds a tint +
   *  border to match the hero tile. `ghost` = transparent wrapper, used
   *  when the host grid already provides the background. */
  variant?: 'solid' | 'headline' | 'ghost'
  /** Show a second sub-caption line under the big value. */
  showSub?: boolean
}>(), {
  variant: 'solid',
  showSub: false,
})
</script>

<template>
  <div class="sk-tile" :class="`sk-tile--${variant}`" aria-busy="true">
    <Skeleton width="48%" height="11px" radius="sm" />
    <Skeleton width="68%" height="28px" radius="sm" style="margin-top: 6px;" />
    <Skeleton v-if="showSub" width="80%" height="11px" radius="sm" style="margin-top: 6px;" />
  </div>
</template>

<style scoped>
.sk-tile {
  padding: 14px 16px;
  background: var(--color-surface);
  border-radius: 12px;
}
.sk-tile--headline {
  background: color-mix(in srgb, var(--color-feature-mint, #16A34A) 8%, var(--color-surface));
  border: 1px solid color-mix(in srgb, var(--color-feature-mint, #16A34A) 25%, transparent);
}
.sk-tile--ghost {
  background: transparent;
  padding: 0;
}
</style>
