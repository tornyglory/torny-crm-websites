<script setup lang="ts">
/**
 * One generic list-row skeleton — leading icon/avatar (circle or
 * square) + body (title + optional meta) + optional trailing meta.
 * Fits most Torny rows (signals, member rows, notifications) by
 * tweaking the `leading` shape and `showMeta` / `showTrailing`.
 */
import Skeleton from '@/components/Skeleton.vue'

withDefaults(defineProps<{
  /** Leading glyph shape. `none` drops the leading cell entirely. */
  leading?: 'circle' | 'square' | 'none'
  /** CSS size (width = height) for the leading glyph. */
  leadingSize?: string
  /** Show a second line of lighter meta text under the title. */
  showMeta?: boolean
  /** Show a trailing right-aligned skeleton (status, time, pill). */
  showTrailing?: boolean
  /** Width of the title line. */
  titleWidth?: string
  /** Vertical padding (top+bottom) on the row. */
  padY?: string
  /** Show a hairline divider on the bottom (hide for the last row). */
  divider?: boolean
}>(), {
  leading: 'circle',
  leadingSize: '36px',
  showMeta: true,
  showTrailing: true,
  titleWidth: '55%',
  padY: '12px',
  divider: true,
})
</script>

<template>
  <div
    class="sk-list-row"
    :class="{ 'sk-list-row--divider': divider }"
    :style="{ paddingTop: padY, paddingBottom: padY }"
    aria-busy="true"
  >
    <Skeleton
      v-if="leading !== 'none'"
      :width="leadingSize"
      :height="leadingSize"
      :radius="leading === 'circle' ? 'pill' : 'md'"
    />
    <div class="sk-list-row__body">
      <Skeleton :width="titleWidth" height="14px" radius="sm" />
      <Skeleton v-if="showMeta" width="40%" height="12px" radius="sm" style="margin-top: 6px;" />
    </div>
    <Skeleton v-if="showTrailing" width="36px" height="12px" radius="sm" />
  </div>
</template>

<style scoped>
.sk-list-row {
  display: flex;
  align-items: center;
  gap: 12px;
}
.sk-list-row--divider { border-bottom: 1px solid var(--color-hairline); }
.sk-list-row__body { flex: 1; min-width: 0; }
</style>
