<script setup lang="ts">
/**
 * Chart skeleton — a legend strip + a flat chart rectangle + x-tick
 * row. Default height matches `AnalyticsCard`'s `.ana__svg` (240px) so
 * the real SVG can swap in without resizing the card.
 */
import Skeleton from '@/components/Skeleton.vue'

withDefaults(defineProps<{
  /** Chart SVG height — match the host's rendered chart. */
  height?: string
  /** Number of legend chips to render. */
  legendCount?: number
  /** Number of x-axis tick labels to render. */
  tickCount?: number
  /** Skip the legend row if the host doesn't show one. */
  showLegend?: boolean
  /** Skip the x-tick row for sparklines / tiny charts. */
  showTicks?: boolean
}>(), {
  height: '240px',
  legendCount: 6,
  tickCount: 6,
  showLegend: true,
  showTicks: true,
})
</script>

<template>
  <div class="sk-chart" aria-busy="true">
    <div v-if="showLegend" class="sk-chart__legend">
      <span v-for="n in legendCount" :key="n" class="sk-chart__chip">
        <Skeleton width="10px" height="10px" radius="pill" />
        <Skeleton :width="`${48 + (n % 3) * 14}px`" height="12px" radius="sm" />
      </span>
    </div>
    <Skeleton width="100%" :height="height" radius="md" />
    <div v-if="showTicks" class="sk-chart__ticks">
      <Skeleton v-for="n in tickCount" :key="n" width="36px" height="10px" radius="sm" />
    </div>
  </div>
</template>

<style scoped>
.sk-chart { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.sk-chart__legend { display: flex; flex-wrap: wrap; gap: 10px 16px; }
.sk-chart__chip { display: inline-flex; align-items: center; gap: 6px; }
.sk-chart__ticks { display: flex; justify-content: space-between; padding: 0 8px; }
</style>
