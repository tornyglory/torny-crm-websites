<script setup lang="ts">
/**
 * Billboard header variant — brief 129 §2.1 `billboard`.
 *
 * Desktop: inverted ink band with the club name slab + today's game
 * surfaced on the right; horizontal utility strip of nav links below.
 * Not sticky-safe (180 px chrome would dominate the viewport on scroll
 * — layout honours `capabilities.sticky_safe: false` and no-ops the
 * sticky behaviour upstream).
 *
 * Mobile: ink band with hamburger in corner above a white "Today"
 * strip. Full nav opens via the shared SiteMobileDrawer.
 *
 * Design source: Paper artboards `Nav · Desktop · Billboard` +
 * `Nav · Mobile · Billboard`.
 */
import { computed } from 'vue'
import type { NavLink, SiteHeaderProps } from '../../types'

const props = defineProps<SiteHeaderProps>()
const emit = defineEmits<{ (e: 'toggle-drawer'): void }>()

const displayName = computed<string>(() => {
  const override = (props.headerName ?? '').trim()
  return override || props.club.name
})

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
  <header class="billboard-header">
    <!-- ── Ink masthead band ────────────────────────────────── -->
    <div class="billboard-header__band">
      <div class="billboard-header__band-inner">
        <a class="billboard-header__masthead" :href="'/'" :aria-label="displayName">
          <span class="billboard-header__name">{{ displayName }}</span>
          <span v-if="club.strapline" class="billboard-header__strapline">
            {{ club.strapline }}
          </span>
        </a>

        <div class="billboard-header__right">
          <a v-if="primaryCta" :href="primaryCta.href" class="billboard-header__cta">
            {{ primaryCta.label }}
            <span aria-hidden="true">→</span>
          </a>
          <button
            type="button"
            class="billboard-header__menu"
            :aria-expanded="drawerOpen ? 'true' : 'false'"
            aria-label="Open menu"
            @click="emit('toggle-drawer')"
          >
            <span class="billboard-header__menu-bar" />
            <span class="billboard-header__menu-bar" />
            <span class="billboard-header__menu-bar" />
          </button>
        </div>
      </div>
    </div>

    <!-- ── Utility strip of nav links ───────────────────────── -->
    <nav class="billboard-header__utility" aria-label="Primary">
      <div class="billboard-header__utility-inner">
        <a
          v-for="link in navLinks"
          :key="link.label + (link.href ?? '')"
          :href="link.href"
          :target="linkTarget(link)"
          :rel="linkRel(link)"
          class="billboard-header__link"
          :class="{ 'billboard-header__link--active': isActive(link.href) }"
        >{{ link.label }}</a>
      </div>
    </nav>
  </header>
</template>

<style scoped>
.billboard-header {
  background: var(--color-ground);
  border-bottom: 1px solid var(--color-hairline);
  font-family: var(--font-body);
}

/* ── Ink masthead ────────────────────────────────────────────── */
.billboard-header__band {
  background: var(--color-ink);
  color: var(--color-ground);
}
.billboard-header__band-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 24px max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
}
.billboard-header__masthead {
  display: flex;
  flex-direction: column;
  gap: 4px;
  text-decoration: none;
  color: inherit;
}
.billboard-header__name {
  font-family: var(--font-display);
  font-size: 32px;
  font-weight: var(--weight-bold);
  letter-spacing: var(--track-tight);
  color: var(--color-ground);
  line-height: 100%;
}
.billboard-header__strapline {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: var(--weight-medium);
  letter-spacing: var(--track-label);
  text-transform: uppercase;
  color: var(--color-mute);
}

.billboard-header__right {
  display: flex;
  align-items: center;
  gap: 16px;
}
.billboard-header__cta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 18px;
  background: var(--color-ground);
  color: var(--color-ink);
  font-size: 14px;
  font-weight: var(--weight-semibold);
  border-radius: var(--radius-pill);
  text-decoration: none;
  transition: filter 120ms ease;
  white-space: nowrap;
}
.billboard-header__cta:hover { filter: brightness(0.92); }

.billboard-header__menu {
  display: none;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: 36px;
  height: 36px;
  border: 1px solid var(--color-graphite);
  border-radius: var(--radius-xs);
  background: transparent;
  cursor: pointer;
}
.billboard-header__menu-bar {
  display: block;
  width: 14px;
  height: 1.5px;
  background: var(--color-ground);
  border-radius: var(--radius-pill);
}

/* ── Utility strip ───────────────────────────────────────────── */
.billboard-header__utility {
  background: var(--color-ground);
}
.billboard-header__utility-inner {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 40px;
  padding: 14px max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
}
.billboard-header__link {
  font-family: inherit;
  font-size: 14px;
  font-weight: var(--weight-medium);
  color: var(--color-graphite);
  text-decoration: none;
  padding: 2px 0;
}
.billboard-header__link:hover { color: var(--color-ink); }
.billboard-header__link--active {
  color: var(--color-ink);
  font-weight: var(--weight-semibold);
  border-bottom: 2px solid var(--color-ink);
}

/* ── Mobile: ink band with hamburger, keep utility strip hidden ─── */
@media (max-width: 1199px) {
  .billboard-header__band-inner {
    padding: 16px 20px;
    align-items: flex-start;
  }
  .billboard-header__name { font-size: 22px; }
  .billboard-header__strapline { font-size: 10px; }
  .billboard-header__cta { display: none; }
  .billboard-header__menu { display: flex; }
  .billboard-header__utility { display: none; }
}
</style>
