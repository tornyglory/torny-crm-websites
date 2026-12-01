<script setup lang="ts">
/**
 * Minimal footer variant — brief 129 §2.2 `minimal`.
 *
 * Desktop: single row — © + legal | socials + Powered by Torny.
 * Mobile: stacked rows but still compact (~150 px).
 *
 * Design source: Paper artboards `Footer · Desktop · Minimal` +
 * `Footer · Mobile · Minimal`.
 */
import { computed } from 'vue'
import type { SiteFooterProps } from '../../types'

const props = withDefaults(defineProps<SiteFooterProps>(), { poweredBy: true })

const displayName = computed<string>(() => {
  const override = (props.headerName ?? '').trim()
  return override || props.club.name
})
const initials = computed(() => {
  if (props.club.initials) return props.club.initials
  return displayName.value
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('')
})
const year = new Date().getFullYear()

const planTag = computed(() => {
  if (props.plan === 'pro') return 'Pro'
  if (props.plan === 'starter') return 'Starter'
  return 'OS'
})
</script>

<template>
  <footer class="minimal-footer">
    <div class="minimal-footer__row">
      <div class="minimal-footer__left">
        <span class="minimal-footer__chip">{{ initials }}</span>
        <span class="minimal-footer__copy">© {{ year }} {{ displayName }}</span>
        <span class="minimal-footer__dot">·</span>
        <template v-if="legalLinks && legalLinks.length">
          <a
            v-for="link in legalLinks"
            :key="link.label + (link.href ?? '')"
            :href="link.href"
            class="minimal-footer__link"
          >{{ link.label }}</a>
        </template>
      </div>

      <div class="minimal-footer__right">
        <div v-if="socials && socials.length" class="minimal-footer__socials">
          <a
            v-for="s in socials"
            :key="s.label"
            :href="s.href"
            :aria-label="s.label"
            target="_blank"
            rel="noopener"
            class="minimal-footer__social"
          >
            <span v-html="s.icon" />
          </a>
        </div>
        <span v-if="poweredBy" class="minimal-footer__powered">
          Powered by Torny <span class="minimal-footer__tag">{{ planTag }}</span>
        </span>
      </div>
    </div>
  </footer>
</template>

<style scoped>
.minimal-footer {
  background: var(--color-ink);
  color: var(--color-mute);
  font-family: var(--font-body);
}
.minimal-footer__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 24px max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
  min-height: 96px;
}

.minimal-footer__left {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.minimal-footer__right {
  display: flex;
  align-items: center;
  gap: 20px;
}

.minimal-footer__chip {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-xs);
  border: 1px solid var(--color-graphite);
  font-family: var(--font-display);
  font-size: 10px;
  font-weight: var(--weight-bold);
  color: var(--color-ground);
  letter-spacing: var(--track-label);
}

.minimal-footer__copy,
.minimal-footer__link {
  font-size: 14px;
  color: var(--color-mute);
  text-decoration: none;
}
.minimal-footer__link:hover { color: var(--color-ground); }
.minimal-footer__dot { color: var(--color-graphite); }

.minimal-footer__socials {
  display: flex;
  align-items: center;
  gap: 10px;
}
.minimal-footer__social {
  display: inline-flex;
  width: 24px;
  height: 24px;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--color-graphite);
  border-radius: var(--radius-xs);
  color: var(--color-mute);
  text-decoration: none;
}
.minimal-footer__social:hover { color: var(--color-ground); border-color: var(--color-mute); }
.minimal-footer__social :deep(svg) { width: 12px; height: 12px; }

.minimal-footer__powered {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: var(--weight-medium);
  letter-spacing: var(--track-label);
  text-transform: uppercase;
  color: var(--color-graphite);
}
.minimal-footer__tag {
  padding: 2px 6px;
  border-radius: var(--radius-xs);
  background: var(--color-graphite);
  color: var(--color-ground);
  font-size: 9px;
  letter-spacing: 0.08em;
}

/* Stack on mobile — brand+copy row, legal row, socials+powered row. */
@media (max-width: 767px) {
  .minimal-footer__row {
    flex-direction: column;
    align-items: flex-start;
    gap: 16px;
    padding: 24px 20px;
  }
  .minimal-footer__right {
    width: 100%;
    justify-content: space-between;
  }
}
</style>
