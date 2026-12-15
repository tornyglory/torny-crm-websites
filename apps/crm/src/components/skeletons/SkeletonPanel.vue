<script setup lang="ts">
/**
 * Surface-painted side panel skeleton — mirrors the dashboard's
 * `.ana__top-pages` aside (surface background, 12 radius, 16 padding,
 * eyebrow + body rows). Slot the row skeletons in.
 */
import Skeleton from '@/components/Skeleton.vue'

withDefaults(defineProps<{
  /** Number of placeholder rows below the eyebrow. */
  rowCount?: number
  /** Show an eyebrow label at the top (default on). */
  showEyebrow?: boolean
  /** Custom width for each row — accepts an array for a stepped
   *  look, otherwise all rows render at the same width. */
  rowWidths?: string[]
}>(), {
  rowCount: 6,
  showEyebrow: true,
  rowWidths: () => [],
})
</script>

<template>
  <aside class="sk-panel" aria-busy="true">
    <Skeleton v-if="showEyebrow" width="40%" height="11px" radius="sm" />
    <ul class="sk-panel__rows">
      <li v-for="n in rowCount" :key="n" class="sk-panel__row">
        <Skeleton
          :width="rowWidths[n - 1] ?? `${70 - (n - 1) * 6}%`"
          height="13px"
          radius="sm"
        />
        <Skeleton width="36px" height="13px" radius="sm" />
      </li>
    </ul>
  </aside>
</template>

<style scoped>
.sk-panel {
  background: var(--color-surface);
  border-radius: 12px;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sk-panel__rows { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 2px; }
.sk-panel__row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 0;
  border-bottom: 1px solid var(--color-hairline);
  gap: 12px;
}
.sk-panel__row:last-child { border-bottom: 0; }
</style>
