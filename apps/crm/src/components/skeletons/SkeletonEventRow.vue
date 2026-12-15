<script setup lang="ts">
/**
 * One event-row skeleton — leading date square (44×44 with
 * day-of-week + day number stacked) + title/meta + trailing status
 * pill. Matches the dashboard's `.event` layout.
 */
import Skeleton from '@/components/Skeleton.vue'

withDefaults(defineProps<{
  divider?: boolean
}>(), {
  divider: true,
})
</script>

<template>
  <div
    class="sk-event"
    :class="{ 'sk-event--divider': divider }"
    aria-busy="true"
  >
    <div class="sk-event__date">
      <Skeleton width="60%" height="8px" radius="sm" />
      <Skeleton width="42%" height="14px" radius="sm" style="margin-top: 4px;" />
    </div>
    <div class="sk-event__body">
      <Skeleton width="65%" height="14px" radius="sm" />
      <Skeleton width="45%" height="12px" radius="sm" style="margin-top: 6px;" />
    </div>
    <Skeleton width="64px" height="18px" radius="pill" />
  </div>
</template>

<style scoped>
.sk-event {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 14px 4px;
}
.sk-event--divider { border-bottom: 1px solid var(--color-hairline); }
.sk-event__date {
  width: 44px;
  height: 44px;
  border-radius: 10px;
  border: 1px solid var(--color-hairline);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  padding: 4px;
  box-sizing: border-box;
}
.sk-event__body { flex: 1; min-width: 0; }
</style>
