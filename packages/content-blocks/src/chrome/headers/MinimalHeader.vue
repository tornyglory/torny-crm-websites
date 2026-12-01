<script setup lang="ts">
/**
 * Minimal header variant — brief 129 §2.1 `minimal`.
 *
 * Desktop: logo lockup left, "Members sign in" link + "Menu" word-pill
 * right. Nav opens in a magazine-index drawer (shared SiteMobileDrawer).
 *
 * Mobile: logo lockup + Menu pill. Same drawer behaviour.
 *
 * Design source: Paper artboards `Nav · Desktop · Minimal` +
 * `Nav · Mobile · Minimal`.
 */
import { computed } from 'vue'
import type { SiteHeaderProps } from '../../types'

const props = defineProps<SiteHeaderProps>()
const emit = defineEmits<{ (e: 'toggle-drawer'): void }>()

const resolvedDisplay = computed<'logo' | 'name' | 'both'>(() => {
  const requested = props.headerDisplay ?? (props.logoOnly ? 'logo' : 'name')
  if (!props.club.logoUrl && requested !== 'name') return 'name'
  return requested
})
const displayName = computed<string>(() => {
  const override = (props.headerName ?? '').trim()
  return override || props.club.name
})
const showLogo = computed(() => resolvedDisplay.value !== 'name' && !!props.club.logoUrl)
const showName = computed(() => resolvedDisplay.value !== 'logo')

/** Initials for the fallback mono chip when there's no logo. */
const initials = computed(() => {
  if (props.club.initials) return props.club.initials
  return displayName.value
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('')
})
</script>

<template>
  <header class="minimal-header" :class="{ 'minimal-header--sticky': sticky }">
    <div class="minimal-header__row">
      <a class="minimal-header__brand" :href="'/'" :aria-label="displayName">
        <span v-if="showLogo" class="minimal-header__logo-wrap">
          <img :src="club.logoUrl!" :alt="`${displayName} logo`" class="minimal-header__logo" />
        </span>
        <span v-else-if="showName" class="minimal-header__chip">{{ initials }}</span>
        <span v-if="showName" class="minimal-header__name">{{ displayName }}</span>
      </a>

      <div class="minimal-header__actions">
        <a v-if="signInHref" :href="signInHref" class="minimal-header__sign-in">Members sign in</a>
        <button
          type="button"
          class="minimal-header__menu-pill"
          :aria-expanded="drawerOpen ? 'true' : 'false'"
          aria-label="Open menu"
          @click="emit('toggle-drawer')"
        >
          <span>Menu</span>
          <span class="minimal-header__menu-glyph">
            <span class="minimal-header__menu-bar" />
            <span class="minimal-header__menu-bar" />
          </span>
        </button>
      </div>
    </div>
  </header>
</template>

<style scoped>
.minimal-header {
  background: var(--color-ground);
  border-bottom: 1px solid var(--color-hairline);
  font-family: var(--font-body);
}
.minimal-header--sticky {
  position: sticky;
  top: 0;
  z-index: 20;
}

.minimal-header__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 18px max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
  min-height: 80px;
}

.minimal-header__brand {
  display: flex;
  align-items: center;
  gap: 12px;
  text-decoration: none;
  color: inherit;
}
.minimal-header__logo-wrap {
  display: inline-flex;
  width: 36px;
  height: 36px;
  flex-shrink: 0;
}
.minimal-header__logo { width: 100%; height: 100%; object-fit: contain; }
.minimal-header__chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: var(--radius-xs);
  background: var(--color-ink);
  color: var(--color-ground);
  font-family: var(--font-display);
  font-size: 11px;
  font-weight: var(--weight-bold);
  letter-spacing: var(--track-label);
  flex-shrink: 0;
}
.minimal-header__name {
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-tight);
  color: var(--color-ink);
}

.minimal-header__actions {
  display: flex;
  align-items: center;
  gap: 24px;
}
.minimal-header__sign-in {
  font-size: 15px;
  font-weight: var(--weight-medium);
  color: var(--color-graphite);
  text-decoration: none;
}
.minimal-header__sign-in:hover { color: var(--color-ink); }

.minimal-header__menu-pill {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px 10px 20px;
  border: 1px solid var(--color-ink);
  border-radius: var(--radius-pill);
  background: transparent;
  cursor: pointer;
  font-family: var(--font-body);
  font-size: 14px;
  font-weight: var(--weight-semibold);
  color: var(--color-ink);
}
.minimal-header__menu-pill:hover { background: var(--color-ink); color: var(--color-ground); }
.minimal-header__menu-pill:hover .minimal-header__menu-bar { background: var(--color-ground); }
.minimal-header__menu-glyph {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.minimal-header__menu-bar {
  display: block;
  width: 14px;
  height: 1.5px;
  background: var(--color-ink);
  border-radius: var(--radius-pill);
  transition: background 120ms ease;
}

@media (max-width: 1199px) {
  .minimal-header__row { padding: 14px 20px; min-height: 72px; }
  .minimal-header__sign-in { display: none; }
  .minimal-header__chip, .minimal-header__logo-wrap { width: 32px; height: 32px; }
  .minimal-header__name { font-size: 16px; }
}
</style>
