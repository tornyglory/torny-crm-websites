<script setup lang="ts">
/**
 * Address footer variant — brief 129 §2.2 `address`.
 *
 * Desktop: three-card grid — Visit / Hours / Contact — divided by
 * vertical hairlines, with a "Green open now" status chip + a bottom
 * legal row.
 *
 * Mobile: three stacked cards with horizontal dividers.
 *
 * Design source: Paper artboards `Footer · Desktop · Address` +
 * `Footer · Mobile · Address`.
 */
import { computed } from 'vue'
import type { SiteFooterProps } from '../../types'

const props = withDefaults(defineProps<SiteFooterProps>(), { poweredBy: true })

const displayName = computed<string>(() => {
  const override = (props.headerName ?? '').trim()
  return override || props.club.name
})
const year = new Date().getFullYear()
const planTag = computed(() => {
  if (props.plan === 'pro') return 'Pro'
  if (props.plan === 'starter') return 'Starter'
  return 'OS'
})

/** Address block prefers the footer-config contact (brief 115) and
 *  falls back to nothing. The club's stored opening hours are read
 *  the same way. */
const addressLines = computed(() => props.contact?.addressLines ?? [])
const directionsHref = computed(() => props.contact?.directionsUrl ?? null)
const email = computed(() => props.contact?.email ?? null)
const phone = computed(() => props.contact?.phone ?? null)
const hours = computed(() => props.contact?.hours ?? [])
</script>

<template>
  <footer class="address-footer">
    <div class="address-footer__grid">
      <!-- ── Visit ────────────────────────────────────────────── -->
      <div v-if="addressLines.length || directionsHref" class="address-footer__card">
        <div class="address-footer__eyebrow">Visit the club</div>
        <div class="address-footer__address">
          <div v-for="(line, i) in addressLines" :key="i">{{ line }}</div>
        </div>
        <a v-if="directionsHref" :href="directionsHref" target="_blank" rel="noopener" class="address-footer__dir">
          Get directions →
        </a>
      </div>

      <!-- ── Hours ────────────────────────────────────────────── -->
      <div v-if="hours.length" class="address-footer__card">
        <div class="address-footer__eyebrow">Clubhouse hours</div>
        <div class="address-footer__hours">
          <div v-for="h in hours" :key="h.label" class="address-footer__hours-row">
            <span>{{ h.label }}</span>
            <span class="address-footer__hours-time">{{ h.time }}</span>
          </div>
        </div>
      </div>

      <!-- ── Contact ──────────────────────────────────────────── -->
      <div v-if="email || phone" class="address-footer__card">
        <div class="address-footer__eyebrow">Get in touch</div>
        <div class="address-footer__contact">
          <a v-if="email" :href="`mailto:${email}`">{{ email }}</a>
          <a v-if="phone" :href="`tel:${phone.replace(/\s+/g, '')}`">{{ phone }}</a>
        </div>
        <div class="address-footer__status">
          <span class="address-footer__dot" />
          <span>Green open now</span>
        </div>
      </div>
    </div>

    <!-- ── Bottom legal row ──────────────────────────────────── -->
    <div class="address-footer__bottom">
      <div class="address-footer__bottom-inner">
        <span class="address-footer__legal-copy">© {{ year }} {{ displayName }}</span>
        <div class="address-footer__legal-right">
          <a
            v-for="link in legalLinks ?? []"
            :key="link.label + (link.href ?? '')"
            :href="link.href"
            class="address-footer__legal-link"
          >{{ link.label }}</a>
          <span v-if="poweredBy" class="address-footer__powered">
            <span class="address-footer__powered-label">Powered by</span>
            <span class="address-footer__powered-mark">
              <span class="address-footer__powered-dot" />
              <span class="address-footer__powered-wordmark">Torny</span>
              <span class="address-footer__tag">{{ planTag }}</span>
            </span>
          </span>
        </div>
      </div>
    </div>
  </footer>
</template>

<style scoped>
.address-footer {
  background: var(--color-ink);
  color: var(--color-mute);
  font-family: var(--font-body);
}

.address-footer__grid {
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  gap: 48px;
  padding: 56px max(48px, calc((100vw - var(--container-content, 1280px)) / 2)) 32px;
  position: relative;
}
.address-footer__grid::before,
.address-footer__grid::after {
  content: '';
  position: absolute;
  top: 56px;
  bottom: 32px;
  width: 1px;
  background: var(--color-graphite);
}
.address-footer__grid::before { left: 33.33%; }
.address-footer__grid::after { left: 66.66%; }

.address-footer__card {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.address-footer__eyebrow {
  font-size: 11px;
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-label);
  text-transform: uppercase;
  color: var(--color-mute);
}

.address-footer__address {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-tight);
  line-height: 110%;
  color: var(--color-ground);
}
.address-footer__dir {
  font-size: 14px;
  font-weight: var(--weight-medium);
  color: var(--color-ground);
  text-decoration: underline;
  text-decoration-color: var(--color-graphite);
  text-underline-offset: 4px;
}

.address-footer__hours {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 2px;
}
.address-footer__hours-row {
  display: flex;
  justify-content: space-between;
  font-size: 15px;
  color: var(--color-ground);
}
.address-footer__hours-time { color: var(--color-mute); }

.address-footer__contact {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.address-footer__contact a {
  font-size: 15px;
  color: var(--color-ground);
  text-decoration: none;
}
.address-footer__contact a:hover { text-decoration: underline; text-underline-offset: 3px; }

.address-footer__status {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-radius: var(--radius-pill);
  background: color-mix(in srgb, var(--color-success) 25%, transparent);
  color: var(--color-ground);
  font-size: 11px;
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-label);
  text-transform: uppercase;
  margin-top: 8px;
  align-self: flex-start;
}
.address-footer__dot {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-pill);
  background: var(--color-success);
}

.address-footer__bottom {
  border-top: 1px solid var(--color-graphite);
}
.address-footer__bottom-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 24px max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
}
.address-footer__legal-copy { font-size: 14px; color: var(--color-mute); }
.address-footer__legal-right {
  display: flex;
  align-items: center;
  gap: 24px;
}
.address-footer__legal-link {
  font-size: 14px;
  color: var(--color-mute);
  text-decoration: none;
}
.address-footer__legal-link:hover { color: var(--color-ground); }

.address-footer__powered {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.address-footer__powered-label {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: var(--weight-medium);
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: var(--color-graphite);
}
.address-footer__powered-mark {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  color: var(--color-ground);
}
/* Torny-brand blue — hardcoded per the original SiteFooter rationale:
 * club accents can be black on a dark footer, which would hide the dot.
 * This mark is Torny's, not the club's. */
.address-footer__powered-dot {
  width: 7px;
  height: 7px;
  border-radius: var(--radius-pill);
  background: #2563EB;
  align-self: center;
}
.address-footer__powered-wordmark {
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: var(--weight-bold);
  letter-spacing: var(--track-tight);
  color: var(--color-ground);
}
.address-footer__tag {
  padding: 2px 6px;
  border-radius: var(--radius-xs);
  background: var(--color-graphite);
  color: var(--color-ground);
  font-family: var(--font-body);
  font-size: 9px;
  letter-spacing: 0.08em;
  font-weight: var(--weight-semibold);
  text-transform: uppercase;
  margin-left: 2px;
}

/* Mobile: stack the cards with horizontal rules instead of vertical ones. */
@media (max-width: 767px) {
  .address-footer__grid {
    grid-template-columns: 1fr;
    gap: 24px;
    padding: 32px 20px 20px;
  }
  .address-footer__grid::before,
  .address-footer__grid::after { display: none; }
  .address-footer__card + .address-footer__card {
    padding-top: 24px;
    border-top: 1px solid var(--color-graphite);
  }
  .address-footer__bottom-inner {
    flex-direction: column;
    gap: 10px;
    align-items: center;
    padding: 20px;
  }
  .address-footer__legal-right { flex-wrap: wrap; justify-content: center; gap: 16px; }
}
</style>
