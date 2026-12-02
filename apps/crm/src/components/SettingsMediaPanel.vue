<script setup lang="ts">
/**
 * Settings → Media — wrapper over the images + videos library panels
 * (briefs 132 + 133).
 *
 * The sidebar nav shows one "Media" section; this component owns the
 * Images / Videos tab state inside the card. Deep-link via `?tab=videos`
 * so a direct URL or shared link opens the right tab.
 *
 * Each tab's body is its own panel — this file is deliberately thin so
 * image + video semantics stay isolated.
 */
import { computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import SettingsImagesPanel from '@/components/SettingsImagesPanel.vue'
import SettingsVideosPanel from '@/components/SettingsVideosPanel.vue'

type Tab = 'images' | 'videos'
const TABS: { key: Tab; label: string; hint: string }[] = [
  { key: 'images', label: 'Images', hint: 'Logos, block photos, gallery rows, venue heroes.' },
  { key: 'videos', label: 'Videos', hint: 'Block backgrounds and uploads from the editor.' },
]

const route = useRoute()
const router = useRouter()

/** Reactive view of `?tab=`. Default to images for naked `/settings/media`. */
const active = computed<Tab>(() => {
  const q = route.query.tab
  return q === 'videos' ? 'videos' : 'images'
})

function setTab(tab: Tab): void {
  if (tab === active.value) return
  void router.replace({ query: { ...route.query, tab: tab === 'images' ? undefined : tab } })
}

// Shim: if someone lands with `?tab=anything-else`, normalise the URL so
// the back button doesn't get stuck on a bogus query.
watch(() => route.query.tab, (q) => {
  if (q != null && q !== 'images' && q !== 'videos') {
    void router.replace({ query: { ...route.query, tab: undefined } })
  }
}, { immediate: true })

const activeMeta = computed(() => TABS.find((t) => t.key === active.value)!)
</script>

<template>
  <div class="media">
    <div class="card">
      <div class="card__head">
        <div>
          <div class="card__eyebrow">Media library</div>
          <h2 class="card__title">Images &amp; videos</h2>
        </div>
      </div>
      <p class="card__sub">Everything the club has uploaded. Pick from this list anywhere you upload media, or delete the ones you no longer need.</p>

      <div class="tabs" role="tablist">
        <button
          v-for="t in TABS"
          :key="t.key"
          type="button"
          role="tab"
          class="tabs__item"
          :class="{ 'tabs__item--active': active === t.key }"
          :aria-selected="active === t.key"
          @click="setTab(t.key)"
        >
          {{ t.label }}
        </button>
      </div>

      <p class="tabs__hint">{{ activeMeta.hint }}</p>

      <SettingsImagesPanel v-if="active === 'images'" />
      <SettingsVideosPanel v-else />
    </div>
  </div>
</template>

<style scoped>
.media { display: flex; flex-direction: column; gap: 20px; }

.card { padding: 24px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 16px; }
.card__head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; margin-bottom: 4px; }
.card__eyebrow { font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); font-weight: 700; }
.card__title { font-family: var(--font-display); font-size: 22px; font-weight: 500; color: var(--color-ink); margin: 2px 0 0; }
.card__sub { font-family: var(--font-body); font-size: 13px; color: var(--color-fog); margin: 0 0 16px; max-width: 640px; }

.tabs {
  display: inline-flex;
  padding: 3px;
  background: var(--color-surface);
  border: 1px solid var(--color-hairline);
  border-radius: 999px;
  align-self: flex-start;
  margin-bottom: 8px;
}
.tabs__item {
  padding: 7px 18px;
  background: transparent;
  border: 0;
  border-radius: 999px;
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: 600;
  color: var(--color-fog);
  cursor: pointer;
}
.tabs__item--active { background: #fff; color: var(--color-ink); box-shadow: 0 1px 2px rgba(0,0,0,0.04); }

.tabs__hint { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); margin: 4px 0 18px; }
</style>
