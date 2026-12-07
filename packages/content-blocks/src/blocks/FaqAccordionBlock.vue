<script setup lang="ts">
import { ref } from 'vue'
import type { FaqAccordionProps } from '../types'

defineProps<FaqAccordionProps>()

// First item is open by default.
const openIndex = ref<number | null>(0)

function toggle(i: number) {
  openIndex.value = openIndex.value === i ? null : i
}

function pad(n: number): string {
  return n.toString().padStart(2, '0')
}
</script>

<template>
  <section class="faq" :data-block-tone="tone">
    <div class="faq__left">
      <div v-if="eyebrow" class="faq__eyebrow">
        <span class="faq__eyebrow-dot" />
        <span>{{ eyebrow }}</span>
      </div>
      <h2 v-if="heading" class="faq__heading" :data-sh="headingSize">{{ heading }}</h2>
      <p v-if="supportText" class="faq__support">{{ supportText }}</p>
      <a v-if="cta" :href="cta.href" class="faq__cta">
        <span>{{ cta.label }}</span>
        <span aria-hidden="true">→</span>
      </a>
    </div>

    <div class="faq__list">
      <div
        v-for="(item, i) in items"
        :key="i"
        class="faq__item"
        :class="{
          'faq__item--open': openIndex === i,
          'faq__item--closed': openIndex !== i,
        }"
      >
        <button
          type="button"
          class="faq__row"
          :aria-expanded="openIndex === i ? 'true' : 'false'"
          @click="toggle(i)"
        >
          <span class="faq__row-left">
            <span class="faq__num" :class="{ 'faq__num--active': openIndex === i }">{{ pad(i + 1) }}</span>
            <span class="faq__question">{{ item.question }}</span>
          </span>
          <span class="faq__toggle">{{ openIndex === i ? '−' : '+' }}</span>
        </button>
        <div v-if="openIndex === i" class="faq__answer">{{ item.answer }}</div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.faq {
  display: flex;
  gap: 80px;
  width: 100vw;
  margin-left: calc(50% - 50vw);
  margin-right: calc(50% - 50vw);
  padding: 96px max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
  box-sizing: border-box;
  background: var(--surface-raised);
}

.faq__left {
  flex-shrink: 0;
  width: 400px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.faq__eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-family: var(--font-mono);
  font-size: var(--text-caption);
  font-weight: var(--weight-medium);
  letter-spacing: var(--track-label);
  line-height: 16px;
  text-transform: uppercase;
  color: var(--text-muted);
}
.faq__eyebrow-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--accent);
  flex-shrink: 0;
}
.faq__heading {
  margin: 0;
  font-family: var(--font-display);
  font-size: 44px;
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-tight);
  line-height: var(--leading-heading);
  color: var(--text-primary);
}
.faq__support {
  margin: 0;
  font-family: var(--font-body);
  font-size: 15px;
  line-height: 155%;
  color: var(--text-muted);
}
.faq__cta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  align-self: flex-start;
  margin-top: 8px;
  padding: 12px 20px;
  background: var(--accent, var(--color-accent));
  color: #FFFFFF;
  border-radius: var(--btn-radius);
  font-family: var(--font-body);
  font-size: 14px;
  font-weight: var(--weight-semibold);
  line-height: 18px;
  text-decoration: none;
  transition: background 120ms;
}
.faq__cta:hover { filter: brightness(0.92); }

.faq__list {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.faq__item {
  margin-bottom: 8px;
  background: var(--surface-page);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  overflow: hidden;
}
.faq__item:last-child { margin-bottom: 0; }
.faq__item--open {
  margin-bottom: 12px;
  box-shadow: var(--card-shadow);
}

.faq__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 20px;
  width: 100%;
  padding: 24px 28px;
  background: transparent;
  border: 0;
  cursor: pointer;
  font-family: inherit;
  text-align: left;
}
.faq__row-left {
  display: inline-flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}
.faq__num {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-raised);
  color: var(--text-muted);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: var(--weight-semibold);
  line-height: 14px;
  flex-shrink: 0;
}
.faq__num--active {
  background: var(--accent);
  color: var(--accent-ink);
}
.faq__question {
  font-family: var(--font-display);
  font-size: 19px;
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-tight);
  line-height: 24px;
  color: var(--text-primary);
}
.faq__toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border-radius: var(--radius-pill);
  background: var(--surface-raised);
  color: var(--text-muted);
  font-family: var(--font-body);
  font-size: 20px;
  line-height: 1;
  flex-shrink: 0;
}
.faq__item--open .faq__toggle {
  color: var(--text-primary);
}

.faq__answer {
  padding: 0 28px 24px 66px;
  font-family: var(--font-body);
  font-size: 15px;
  line-height: 165%;
  color: var(--color-graphite);
}

@media (max-width: 1023px) {
  .faq { flex-direction: column; padding: 64px 32px; gap: 40px; }
  .faq__left { width: 100%; }
  .faq__heading { font-size: 36px; }
}

/* Mobile (≤640px). One consolidated block — the old file carried both
 * a `max-width: 639px` and a `max-width: 640px` rule; the latter
 * overrode the former's answer indent and left the mobile answer flush
 * with the card edge, which read as a visual stumble below the deeply
 * indented desktop layout. */
@media (max-width: 640px) {
  .faq {
    padding: 48px 20px;
    gap: 28px;
    overflow-x: hidden;
  }
  .faq__heading { font-size: 28px; line-height: 108%; }
  .faq__support { font-size: 14px; }
  .faq__cta { padding: 11px 18px; font-size: 13px; }
  .faq__row {
    padding: 18px 18px 18px 16px;
    gap: 12px;
    align-items: flex-start;
  }
  .faq__row-left { gap: 12px; align-items: flex-start; }
  .faq__num {
    width: 22px;
    height: 22px;
    font-size: 10px;
    /* Nudge down to baseline-match the question's first line. */
    margin-top: 2px;
  }
  .faq__question {
    font-size: 16px;
    line-height: 1.35;
  }
  .faq__toggle {
    width: 28px;
    height: 28px;
    font-size: 18px;
    margin-top: 1px;
  }
  /* Answer sits under the question text, not under the number lane —
     keeps the reading column tight on narrow screens while staying
     visually connected to the question above. */
  .faq__answer {
    padding: 0 18px 18px 50px;
    font-size: 14px;
    line-height: 1.6;
  }
}
</style>
