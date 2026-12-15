<script setup lang="ts">
/**
 * One stat-row skeleton — mirrors the `.ana__subtot` shape (hairline-
 * bordered white row with label-left + value-right + optional trailing
 * money chip). Padding 8/14, radius 10 so the real row slots in.
 */
import Skeleton from '@/components/Skeleton.vue'

withDefaults(defineProps<{
  /** Show a trailing money/meta chip to the right of the value. */
  showMoney?: boolean
}>(), {
  showMoney: false,
})
</script>

<template>
  <div class="sk-row" aria-busy="true">
    <Skeleton width="38%" height="11px" radius="sm" />
    <Skeleton width="56px" height="18px" radius="sm" class="sk-row__value" />
    <Skeleton v-if="showMoney" width="48px" height="12px" radius="sm" />
  </div>
</template>

<style scoped>
.sk-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 8px 14px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  min-height: 42px;
}
.sk-row__value { margin-left: auto; }
</style>
