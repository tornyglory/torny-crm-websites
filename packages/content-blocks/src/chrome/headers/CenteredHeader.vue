<script setup lang="ts">
/**
 * Centered header variant — brief 129 §2.1 `centered`.
 *
 * Desktop: nav splits left + right of a centered masthead lockup
 * (club name + tagline/eyebrow). Reads as a newspaper front page.
 *
 * Mobile: menu pill (left) + centered lockup + signin pill (right).
 * Full nav opens via the shared SiteMobileDrawer on toggle-drawer.
 *
 * Design source: Paper artboards `Nav · Desktop · Centered` +
 * `Nav · Mobile · Centered`.
 */
import { computed } from 'vue'
import type { NavLink, SiteHeaderProps } from '../../types'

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

/** Centered variant splits the nav around the lockup. Half on each
 *  side (first half rounds up when odd so left has one more). Child
 *  menus are flattened — the dropdown pattern doesn't fit this layout
 *  so submenus render inline. */
const leftNav = computed<NavLink[]>(() => {
  const half = Math.ceil(props.navLinks.length / 2)
  return props.navLinks.slice(0, half)
})
const rightNav = computed<NavLink[]>(() => props.navLinks.slice(leftNav.value.length))

function isActive(href: string | undefined): boolean {
  if (!href) return false
  const path = props.currentPath
  if (!path) return false
  if (href === '/') return path === '/'
  return path === href || path.startsWith(href + '/')
}
function isExternal(link: NavLink): boolean {
  if (link.external !== undefined) return link.external
  return Boolean(link.href && /^https?:\/\//i.test(link.href))
}
function linkTarget(link: NavLink): string | undefined {
  return isExternal(link) ? '_blank' : undefined
}
function linkRel(link: NavLink): string | undefined {
  return isExternal(link) ? 'noopener' : undefined
}
</script>

<template>
  <header class="centered-header" :class="{ 'centered-header--sticky': sticky }">
    <!-- ── Desktop: nav | lockup | nav ──────────────────────── -->
    <div class="centered-header__desktop">
      <nav class="centered-header__nav centered-header__nav--left" aria-label="Primary (left)">
        <a
          v-for="link in leftNav"
          :key="link.label + (link.href ?? '')"
          :href="link.href"
          :target="linkTarget(link)"
          :rel="linkRel(link)"
          class="centered-header__link"
          :class="{ 'centered-header__link--active': isActive(link.href) }"
        >{{ link.label }}</a>
      </nav>

      <a class="centered-header__lockup" :href="'/'" :aria-label="displayName">
        <span v-if="showLogo" class="centered-header__logo-wrap">
          <img :src="club.logoUrl!" :alt="`${displayName} logo`" class="centered-header__logo" />
        </span>
        <span v-if="showName" class="centered-header__brand-text">
          <span class="centered-header__name">{{ displayName }}</span>
          <span v-if="club.strapline" class="centered-header__strapline">{{ club.strapline }}</span>
        </span>
      </a>

      <nav class="centered-header__nav centered-header__nav--right" aria-label="Primary (right)">
        <a
          v-for="link in rightNav"
          :key="link.label + (link.href ?? '')"
          :href="link.href"
          :target="linkTarget(link)"
          :rel="linkRel(link)"
          class="centered-header__link"
          :class="{ 'centered-header__link--active': isActive(link.href) }"
        >{{ link.label }}</a>
      </nav>
    </div>

    <!-- ── Mobile: menu | centered lockup | signin ──────────── -->
    <div class="centered-header__mobile">
      <button
        type="button"
        class="centered-header__icon-btn"
        :aria-expanded="drawerOpen ? 'true' : 'false'"
        aria-label="Open menu"
        @click="emit('toggle-drawer')"
      >
        <span class="centered-header__menu-bar" />
        <span class="centered-header__menu-bar" />
        <span class="centered-header__menu-bar" />
      </button>

      <a class="centered-header__lockup centered-header__lockup--mobile" :href="'/'" :aria-label="displayName">
        <span class="centered-header__name centered-header__name--mobile">{{ displayName }}</span>
        <span v-if="club.strapline" class="centered-header__strapline centered-header__strapline--mobile">
          {{ club.strapline }}
        </span>
      </a>

      <a v-if="signInHref" :href="signInHref" class="centered-header__icon-btn" aria-label="Members sign in">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
          <circle cx="12" cy="7" r="4" />
        </svg>
      </a>
      <span v-else class="centered-header__icon-spacer" aria-hidden="true" />
    </div>
  </header>
</template>

<style scoped>
.centered-header {
  background: var(--color-ground);
  border-bottom: 1px solid var(--color-hairline);
  font-family: var(--font-body);
}
.centered-header--sticky {
  position: sticky;
  top: 0;
  z-index: 20;
}

/* ── Desktop row ──────────────────────────────────────────────── */
.centered-header__desktop {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 32px;
  padding: 20px max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
}

.centered-header__nav {
  display: flex;
  align-items: center;
  gap: 32px;
}
.centered-header__nav--left { justify-content: flex-start; }
.centered-header__nav--right { justify-content: flex-end; }

.centered-header__link {
  font-family: inherit;
  font-size: 15px;
  font-weight: var(--weight-regular);
  letter-spacing: -0.005em;
  color: var(--color-graphite);
  text-decoration: none;
  white-space: nowrap;
}
.centered-header__link:hover { color: var(--color-ink); }
.centered-header__link--active {
  color: var(--color-ink);
  font-weight: var(--weight-medium);
}

/* ── Lockup ───────────────────────────────────────────────────── */
.centered-header__lockup {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  text-decoration: none;
  color: inherit;
}
.centered-header__logo-wrap {
  display: inline-flex;
  width: 44px;
  height: 44px;
  margin-bottom: 4px;
}
.centered-header__logo {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.centered-header__name {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: var(--weight-bold);
  letter-spacing: var(--track-tight);
  color: var(--color-ink);
  line-height: 100%;
  text-align: center;
}
.centered-header__strapline {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: var(--weight-medium);
  letter-spacing: var(--track-label);
  text-transform: uppercase;
  color: var(--color-fog);
  text-align: center;
}

/* ── Mobile row ───────────────────────────────────────────────── */
.centered-header__mobile {
  display: none;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 20px;
  min-height: 100px;
}
.centered-header__lockup--mobile {
  flex: 1;
  gap: 2px;
}
.centered-header__name--mobile {
  font-size: 18px;
}
.centered-header__strapline--mobile {
  font-size: 9px;
}
.centered-header__icon-btn {
  width: 40px;
  height: 40px;
  border: 1px solid var(--color-hairline);
  border-radius: var(--radius-pill);
  background: transparent;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  cursor: pointer;
  color: var(--color-ink);
  text-decoration: none;
  flex-shrink: 0;
}
.centered-header__icon-btn:hover { background: var(--color-surface); }
.centered-header__icon-spacer {
  width: 40px;
  height: 40px;
  flex-shrink: 0;
}
.centered-header__menu-bar {
  display: block;
  width: 16px;
  height: 1.5px;
  background: var(--color-ink);
  border-radius: var(--radius-pill);
}

/* ── Breakpoint — match Classic's 1199px swap point ──────────── */
@media (max-width: 1199px) {
  .centered-header__desktop { display: none; }
  .centered-header__mobile { display: flex; }
}
</style>
