<script setup lang="ts">
/**
 * Reviews block — member / visitor testimonials with an aggregate star
 * score at the top. Two layouts share the data shape:
 *
 *   - `full`:    editorial header + 3-card grid + CTA row.
 *                Paper artboard "Reviews · Desktop".
 *   - `compact`: eyebrow/heading strip + "See all" link + inverted
 *                score panel + 2 mini cards. Paper artboard
 *                "Reviews · Compact".
 *
 * Admins author reviews inline today (ReviewItem[]). The aggregate
 * score + count can be set explicitly or derived from the list — see
 * `displayAverage` + `displayCount` below. Future brief (138) adds a
 * "Leave a review" public form + persistence; the data shape stays the
 * same so the block continues to render regardless of source.
 */
import { computed } from 'vue'
import type { SectionHeadingSize } from '../types'

// Props are duplicated locally because Vue 3.5's SFC compiler-sfc
// partial AST resolver fails to walk `ReviewsProps` out of the
// 1000+ line `types.ts`. `vue-tsc` is fine with the import; Vite's
// runtime compiler isn't. Keep this shape structurally identical to
// `ReviewsProps` / `ReviewItem` in types.ts — the Block union still
// uses the canonical types, so TypeScript catches drift.
interface ReviewItem {
  author: string
  authorRole?: string
  authorAvatarUrl?: string
  authorInitials?: string
  authorAvatarColor?: string
  pullQuote?: string
  body: string
  rating?: number
  dateLabel?: string
  source?: string
}

interface Props {
  /** Brief 154 — per-block light/dark mode. */
  tone?: 'light' | 'dark'
  variant?: 'full' | 'compact'
  eyebrow?: string
  heading?: string
  headingSize?: SectionHeadingSize
  description?: string
  averageRating?: number
  reviewCount?: number
  sources?: string
  seeAllLabel?: string
  seeAllHref?: string
  leaveReviewLabel?: string
  leaveReviewHref?: string
  ctaCopy?: string
  reviews: ReviewItem[]
}

const props = withDefaults(defineProps<Props>(), {
  variant: 'full',
  reviews: () => [],
})

function deriveInitials(name: string, override?: string): string {
  if (override) return override
  if (!name) return ''
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('')
}

/** Average rating used for the big score. Prefers the explicit prop
 *  value; falls back to the mean of ratings on the review items. When
 *  neither is available the score stat is hidden. */
const displayAverage = computed<number | null>(() => {
  if (typeof props.averageRating === 'number' && !Number.isNaN(props.averageRating)) {
    return props.averageRating
  }
  const rated = props.reviews.filter((r) => typeof r.rating === 'number')
  if (rated.length === 0) return null
  const sum = rated.reduce((acc, r) => acc + (r.rating ?? 0), 0)
  return sum / rated.length
})

const displayAverageLabel = computed<string>(() => {
  if (displayAverage.value == null) return ''
  // One decimal always — "4.8" not "4.80", "5.0" not "5".
  return displayAverage.value.toFixed(1)
})

const displayCount = computed<number>(() => {
  if (typeof props.reviewCount === 'number') return props.reviewCount
  return props.reviews.length
})

const countLabel = computed<string>(() => {
  if (displayCount.value <= 0) return ''
  return `Based on ${displayCount.value} ${displayCount.value === 1 ? 'review' : 'reviews'}`
})

/** 5-slot array marking each star as full / half / empty. Half is
 *  computed by comparing the rating's fractional part against 0.25
 *  (round down) and 0.75 (round up). */
function starStates(rating: number | null | undefined): Array<'full' | 'half' | 'empty'> {
  const r = Math.max(0, Math.min(5, rating ?? 0))
  return Array.from({ length: 5 }, (_, i) => {
    const slot = i + 1
    if (r >= slot) return 'full'
    if (r >= slot - 0.5) return 'half'
    return 'empty'
  })
}

const aggregateStars = computed(() => starStates(displayAverage.value))

function itemStars(item: ReviewItem): Array<'full' | 'half' | 'empty'> {
  return starStates(item.rating ?? 5)
}

const showSources = computed(() => Boolean(props.sources && props.sources.trim().length > 0))
const showSeeAll = computed(() => Boolean(props.seeAllLabel && props.seeAllHref))
const showLeaveReview = computed(() => Boolean(props.leaveReviewLabel && props.leaveReviewHref))
const showAggregate = computed(() => displayAverage.value != null || displayCount.value > 0)
</script>

<template>
  <section class="reviews" :class="`reviews--${variant}`" :data-block-tone="tone">
    <div class="reviews__inner">
      <!-- ── Editorial header ───────────────────────────────────── -->
      <header v-if="variant === 'full'" class="reviews__head reviews__head--full">
        <div class="reviews__head-copy">
          <div v-if="eyebrow" class="reviews__eyebrow">{{ eyebrow }}</div>
          <h2 v-if="heading" class="reviews__heading" :data-sh="headingSize">{{ heading }}</h2>
          <p v-if="description" class="reviews__desc">{{ description }}</p>
        </div>
        <div v-if="showAggregate" class="reviews__aggregate">
          <div v-if="displayAverageLabel" class="reviews__score">{{ displayAverageLabel }}</div>
          <div class="reviews__stars reviews__stars--lg" :aria-label="displayAverageLabel ? `${displayAverageLabel} out of 5` : undefined">
            <span
              v-for="(state, i) in aggregateStars"
              :key="i"
              class="reviews__star"
              :class="`reviews__star--${state}`"
              aria-hidden="true"
            >
              <svg class="reviews__star-svg reviews__star-svg--bg" viewBox="0 0 24 24"><path d="M12 2.5l2.9 6.4 7 .7-5.3 4.7 1.6 6.9L12 17.6l-6.2 3.6 1.6-6.9L2.1 9.6l7-.7L12 2.5z" /></svg>
              <svg v-if="state === 'half'" class="reviews__star-svg reviews__star-svg--fg" viewBox="0 0 24 24"><path d="M12 2.5l2.9 6.4 7 .7-5.3 4.7 1.6 6.9L12 17.6l-6.2 3.6 1.6-6.9L2.1 9.6l7-.7L12 2.5z" /></svg>
            </span>
          </div>
          <div v-if="countLabel" class="reviews__count">{{ countLabel }}</div>
          <div v-if="showSources" class="reviews__sources">{{ sources }}</div>
        </div>
      </header>

      <!-- ── Compact header strip ───────────────────────────────── -->
      <header v-else class="reviews__head reviews__head--compact">
        <div class="reviews__head-copy">
          <div v-if="eyebrow" class="reviews__eyebrow">{{ eyebrow }}</div>
          <h2 v-if="heading" class="reviews__heading reviews__heading--compact" :data-sh="headingSize">{{ heading }}</h2>
        </div>
        <a v-if="showSeeAll" :href="seeAllHref" class="reviews__see-all">
          <span>{{ seeAllLabel }}</span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M5 12h14M13 5l7 7-7 7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </a>
      </header>

      <!-- ── Full grid ──────────────────────────────────────────── -->
      <ul v-if="variant === 'full' && reviews.length > 0" class="reviews__grid reviews__grid--full">
        <li v-for="(r, i) in reviews" :key="i" class="reviews__card">
          <div
            v-if="r.rating != null || true"
            class="reviews__stars reviews__stars--md"
            :aria-label="`${r.rating ?? 5} out of 5`"
          >
            <span
              v-for="(state, si) in itemStars(r)"
              :key="si"
              class="reviews__star"
              :class="`reviews__star--${state}`"
              aria-hidden="true"
            >
              <svg class="reviews__star-svg reviews__star-svg--bg" viewBox="0 0 24 24"><path d="M12 2.5l2.9 6.4 7 .7-5.3 4.7 1.6 6.9L12 17.6l-6.2 3.6 1.6-6.9L2.1 9.6l7-.7L12 2.5z" /></svg>
              <svg v-if="state === 'half'" class="reviews__star-svg reviews__star-svg--fg" viewBox="0 0 24 24"><path d="M12 2.5l2.9 6.4 7 .7-5.3 4.7 1.6 6.9L12 17.6l-6.2 3.6 1.6-6.9L2.1 9.6l7-.7L12 2.5z" /></svg>
            </span>
          </div>
          <div v-if="r.pullQuote" class="reviews__pull">{{ r.pullQuote }}</div>
          <p v-if="r.body" class="reviews__body">{{ r.body }}</p>
          <div class="reviews__author">
            <span
              class="reviews__avatar"
              :style="r.authorAvatarUrl ? undefined : { background: r.authorAvatarColor ?? 'var(--surface-ink)' }"
            >
              <img v-if="r.authorAvatarUrl" :src="r.authorAvatarUrl" alt="" />
              <span v-else>{{ deriveInitials(r.author, r.authorInitials) }}</span>
            </span>
            <div class="reviews__author-meta">
              <div class="reviews__author-name">{{ r.author }}</div>
              <div v-if="r.authorRole || r.dateLabel" class="reviews__author-sub">
                <template v-if="r.authorRole">{{ r.authorRole }}</template>
                <template v-if="r.authorRole && r.dateLabel"> · </template>
                <template v-if="r.dateLabel">{{ r.dateLabel }}</template>
              </div>
            </div>
            <span v-if="r.source" class="reviews__chip">{{ r.source }}</span>
          </div>
        </li>
      </ul>

      <!-- ── Compact strip ──────────────────────────────────────── -->
      <div v-else-if="variant === 'compact'" class="reviews__grid reviews__grid--compact">
        <div v-if="showAggregate" class="reviews__score-panel">
          <div class="reviews__score-panel-top">
            <div v-if="eyebrow" class="reviews__eyebrow reviews__eyebrow--on-dark">{{ eyebrow }}</div>
            <div class="reviews__score-row">
              <div v-if="displayAverageLabel" class="reviews__score reviews__score--md">{{ displayAverageLabel }}</div>
              <div class="reviews__score-meta">
                <div class="reviews__stars reviews__stars--sm">
                  <span
                    v-for="(state, i) in aggregateStars"
                    :key="i"
                    class="reviews__star"
                    :class="`reviews__star--${state}`"
                    aria-hidden="true"
                  >
                    <svg class="reviews__star-svg reviews__star-svg--bg" viewBox="0 0 24 24"><path d="M12 2.5l2.9 6.4 7 .7-5.3 4.7 1.6 6.9L12 17.6l-6.2 3.6 1.6-6.9L2.1 9.6l7-.7L12 2.5z" /></svg>
                    <svg v-if="state === 'half'" class="reviews__star-svg reviews__star-svg--fg" viewBox="0 0 24 24"><path d="M12 2.5l2.9 6.4 7 .7-5.3 4.7 1.6 6.9L12 17.6l-6.2 3.6 1.6-6.9L2.1 9.6l7-.7L12 2.5z" /></svg>
                  </span>
                </div>
                <div v-if="countLabel" class="reviews__count reviews__count--on-dark">{{ countLabel }}</div>
              </div>
            </div>
          </div>
          <a v-if="showLeaveReview" :href="leaveReviewHref" class="reviews__cta-link">
            <span>{{ leaveReviewLabel }}</span>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M5 12h14M13 5l7 7-7 7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </a>
        </div>

        <!-- Up to 2 mini cards in the compact strip. If the admin
             added more they stay hidden here; they'd render fully in
             the `full` variant. -->
        <article v-for="(r, i) in reviews.slice(0, 2)" :key="i" class="reviews__card reviews__card--mini">
          <div class="reviews__stars reviews__stars--xs" :aria-label="`${r.rating ?? 5} out of 5`">
            <span
              v-for="(state, si) in itemStars(r)"
              :key="si"
              class="reviews__star"
              :class="`reviews__star--${state}`"
              aria-hidden="true"
            >
              <svg class="reviews__star-svg reviews__star-svg--bg" viewBox="0 0 24 24"><path d="M12 2.5l2.9 6.4 7 .7-5.3 4.7 1.6 6.9L12 17.6l-6.2 3.6 1.6-6.9L2.1 9.6l7-.7L12 2.5z" /></svg>
              <svg v-if="state === 'half'" class="reviews__star-svg reviews__star-svg--fg" viewBox="0 0 24 24"><path d="M12 2.5l2.9 6.4 7 .7-5.3 4.7 1.6 6.9L12 17.6l-6.2 3.6 1.6-6.9L2.1 9.6l7-.7L12 2.5z" /></svg>
            </span>
          </div>
          <div v-if="r.pullQuote" class="reviews__pull reviews__pull--sm">{{ r.pullQuote }}</div>
          <div class="reviews__author reviews__author--mini">
            <span
              class="reviews__avatar reviews__avatar--sm"
              :style="r.authorAvatarUrl ? undefined : { background: r.authorAvatarColor ?? 'var(--surface-ink)' }"
            >
              <img v-if="r.authorAvatarUrl" :src="r.authorAvatarUrl" alt="" />
              <span v-else>{{ deriveInitials(r.author, r.authorInitials) }}</span>
            </span>
            <div class="reviews__author-meta">
              <div class="reviews__author-name">{{ r.author }}</div>
              <div v-if="r.dateLabel" class="reviews__author-sub">{{ r.dateLabel }}</div>
            </div>
            <span v-if="r.source" class="reviews__chip">{{ r.source }}</span>
          </div>
        </article>
      </div>

      <!-- ── Full variant CTA row ───────────────────────────────── -->
      <footer v-if="variant === 'full' && (ctaCopy || showSeeAll || showLeaveReview)" class="reviews__cta-row">
        <div v-if="ctaCopy" class="reviews__cta-copy">{{ ctaCopy }}</div>
        <div class="reviews__cta-buttons">
          <a v-if="showSeeAll" :href="seeAllHref" class="reviews__btn reviews__btn--ghost">{{ seeAllLabel }}</a>
          <a v-if="showLeaveReview" :href="leaveReviewHref" class="reviews__btn reviews__btn--solid">
            <span>{{ leaveReviewLabel }}</span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M5 12h14M13 5l7 7-7 7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
            </svg>
          </a>
        </div>
      </footer>

      <!-- ── Empty state ────────────────────────────────────────── -->
      <div v-if="variant === 'full' && reviews.length === 0" class="reviews__empty">
        <div class="reviews__empty-title">No reviews yet</div>
        <p>Add reviews in the block editor — each tile takes a quote, body, author, optional rating, and an optional source badge.</p>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* Rating star hue + empty-slot colour. Empty slots stay in the amber
   family (diluted) rather than fading to grey — so a 4-of-5 review
   still reads as "five amber stars, one dim" instead of "four amber
   + one grey", which looked off-palette. On the dark score panel we
   bump the alpha a touch so the empty halves stay readable against
   the ink. Brief 138 §6 promotes `--reviews-star` to a design-tokens
   var. */
.reviews {
  --reviews-star: #F59E0B;
  --reviews-star-empty: rgba(245, 158, 11, 0.28);
}

/* Full-bleed escape matches every other editorial block. */
.reviews {
  width: 100vw;
  margin-left: calc(50% - 50vw);
  margin-right: calc(50% - 50vw);
  padding: 96px max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
  box-sizing: border-box;
  background: var(--surface-page);
  color: var(--text-primary);
}
.reviews--compact { padding: 48px max(48px, calc((100vw - var(--container-content, 1280px)) / 2)); }

.reviews__inner {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 72px;
  box-sizing: border-box;
}
.reviews--compact .reviews__inner { gap: 28px; }

/* ── Head ─────────────────────────────────────────────────────── */
.reviews__head--full {
  display: flex;
  flex-direction: row;
  align-items: flex-start;
  justify-content: space-between;
  gap: 96px;
}
.reviews__head--compact {
  display: flex;
  flex-direction: row;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
}
.reviews__head-copy {
  display: flex;
  flex-direction: column;
  gap: 24px;
  max-width: 620px;
  flex: 1 1 0;
}
.reviews__head--compact .reviews__head-copy { gap: 8px; }

.reviews__eyebrow {
  font-family: var(--font-body);
  font-size: 11px;
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-label);
  text-transform: uppercase;
  color: var(--text-muted);
}
.reviews__eyebrow--on-dark { color: var(--text-muted); font-family: var(--font-mono); }

.reviews__heading {
  margin: 0;
  font-family: var(--font-display);
  font-size: clamp(40px, 5vw, 56px);
  font-weight: var(--weight-bold);
  line-height: 105%;
  letter-spacing: var(--track-tight);
  color: var(--text-primary);
}
.reviews__heading--compact { font-size: clamp(24px, 3vw, 32px); line-height: 110%; }

.reviews__desc {
  margin: 0;
  font-family: var(--font-body);
  font-size: 18px;
  line-height: 150%;
  color: var(--color-graphite);
  max-width: 540px;
}

.reviews__see-all {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--color-ink);
  font-family: var(--font-body);
  font-size: 14px;
  font-weight: var(--weight-semibold);
  color: var(--text-primary);
  text-decoration: none;
  flex-shrink: 0;
  white-space: nowrap;
  transition: opacity 120ms ease;
}
.reviews__see-all:hover { opacity: 0.72; }

/* ── Aggregate score (full variant) ──────────────────────────── */
.reviews__aggregate {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 16px;
  min-width: 320px;
  flex-shrink: 0;
}
.reviews__score {
  font-family: var(--font-display);
  font-size: 120px;
  font-weight: var(--weight-bold);
  line-height: 100%;
  letter-spacing: -0.03em;
  color: var(--text-primary);
}
.reviews__score--md { font-size: 72px; color: var(--surface-page); }

.reviews__count {
  font-family: var(--font-body);
  font-size: 14px;
  font-weight: var(--weight-medium);
  color: var(--color-graphite);
}
.reviews__count--on-dark { color: var(--text-muted); font-size: 12px; }

.reviews__sources {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: var(--weight-medium);
  letter-spacing: var(--track-label);
  text-transform: uppercase;
  color: var(--text-muted);
}

/* ── Stars ──────────────────────────────────────────────────── */
/* Each star is a span holding two stacked SVGs: a background in the
 * empty colour, and (for half stars) a foreground in the fill
 * colour clipped to the left 50% via `clip-path`. Full stars skip
 * the overlay and set `color` on the span so the background SVG
 * inherits the fill. */
.reviews__stars { display: inline-flex; align-items: center; }
.reviews__stars--lg { gap: 6px; --star-size: 24px; }
.reviews__stars--md { gap: 4px; --star-size: 18px; }
.reviews__stars--sm { gap: 4px; --star-size: 16px; }
.reviews__stars--xs { gap: 3px; --star-size: 14px; }

.reviews__star {
  position: relative;
  display: inline-block;
  width: var(--star-size, 18px);
  height: var(--star-size, 18px);
  color: var(--reviews-star-empty);
  flex-shrink: 0;
  line-height: 0;
}
.reviews__star--full { color: var(--reviews-star); }
/* Half: background SVG carries the empty (dim amber) colour via the
 * span's `color`, foreground SVG overrides to full amber and clips
 * to the left half. */
.reviews__star--half { color: var(--reviews-star-empty); }

.reviews__star-svg {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  fill: currentColor;
  pointer-events: none;
}
.reviews__star-svg--fg {
  color: var(--reviews-star);
  clip-path: inset(0 50% 0 0);
}

/* ── Full card grid ──────────────────────────────────────────── */
.reviews__grid--full {
  list-style: none;
  padding: 0;
  margin: 0;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 24px;
}
.reviews__card {
  display: flex;
  flex-direction: column;
  gap: 24px;
  padding: 32px;
  background: var(--surface-raised);
  border: 1px solid var(--border);
  border-radius: var(--radius-md, 12px);
  min-width: 0;
}
.reviews__pull {
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: var(--weight-semibold);
  line-height: 130%;
  letter-spacing: -0.01em;
  color: var(--text-primary);
}
.reviews__pull--sm { font-size: 18px; line-height: 135%; }

.reviews__body {
  margin: 0;
  font-family: var(--font-body);
  font-size: 15px;
  line-height: 155%;
  color: var(--color-graphite);
  flex: 1;
}

.reviews__author {
  display: flex;
  flex-direction: row;
  gap: 12px;
  align-items: center;
  padding-top: 20px;
  border-top: 1px solid var(--border);
}
.reviews__author--mini { padding-top: 0; border-top: none; gap: 10px; }

.reviews__avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border-radius: var(--radius-pill);
  background: var(--surface-ink);
  color: var(--surface-page);
  font-family: var(--font-body);
  font-size: 14px;
  font-weight: var(--weight-semibold);
  letter-spacing: 0.02em;
  overflow: hidden;
  flex-shrink: 0;
}
.reviews__avatar--sm { width: 32px; height: 32px; font-size: 12px; }
.reviews__avatar img { width: 100%; height: 100%; object-fit: cover; }

.reviews__author-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1;
  min-width: 0;
}
.reviews__author-name {
  font-family: var(--font-body);
  font-size: 14px;
  font-weight: var(--weight-semibold);
  color: var(--text-primary);
}
.reviews__author-sub {
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: var(--weight-regular);
  color: var(--text-muted);
}

.reviews__chip {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: var(--radius-pill);
  background: var(--surface-page);
  border: 1px solid var(--border);
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-label);
  text-transform: uppercase;
  color: var(--color-graphite);
  flex-shrink: 0;
}

/* ── Compact grid ────────────────────────────────────────────── */
.reviews__grid--compact {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 24px;
  align-items: stretch;
}
.reviews__score-panel {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 20px;
  padding: 28px 32px;
  background: var(--surface-ink);
  color: var(--surface-page);
  border-radius: var(--radius-md, 12px);
  /* Bump the empty-star alpha on the dark panel so the dim amber
     halves stay readable against the ink background. */
  --reviews-star-empty: rgba(245, 158, 11, 0.45);
}
.reviews__score-panel-top { display: flex; flex-direction: column; gap: 14px; }
.reviews__score-row {
  display: flex;
  flex-direction: row;
  gap: 16px;
  align-items: flex-end;
}
.reviews__score-meta {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: 8px;
}

.reviews__cta-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: var(--font-body);
  font-size: 13px;
  font-weight: var(--weight-semibold);
  color: var(--surface-page);
  text-decoration: none;
  transition: opacity 120ms ease;
}
.reviews__cta-link:hover { opacity: 0.82; }

.reviews__card--mini {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 16px;
  padding: 28px 32px;
}

/* ── Full variant CTA row ───────────────────────────────────── */
.reviews__cta-row {
  display: flex;
  flex-direction: row;
  gap: 24px;
  align-items: center;
  justify-content: space-between;
  padding-top: 16px;
}
.reviews__cta-copy {
  font-family: var(--font-display);
  font-size: 20px;
  font-weight: var(--weight-semibold);
  line-height: 130%;
  letter-spacing: -0.01em;
  color: var(--text-primary);
  max-width: 520px;
}
.reviews__cta-buttons {
  display: flex;
  flex-direction: row;
  gap: 12px;
  align-items: center;
}
.reviews__btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 14px 22px;
  border-radius: var(--radius-pill);
  font-family: var(--font-body);
  font-size: 14px;
  font-weight: var(--weight-semibold);
  letter-spacing: 0.01em;
  text-decoration: none;
  white-space: nowrap;
  transition: opacity 120ms ease, transform 120ms ease;
}
.reviews__btn--ghost {
  background: var(--surface-page);
  border: 1px solid var(--color-ink);
  color: var(--text-primary);
}
.reviews__btn--solid {
  background: var(--surface-ink);
  color: var(--surface-page);
}
.reviews__btn:hover { opacity: 0.88; }

/* ── Empty state ─────────────────────────────────────────────── */
.reviews__empty {
  padding: 48px 32px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-md, 16px);
  text-align: center;
  font-family: var(--font-body);
  color: var(--text-muted);
}
.reviews__empty-title {
  font-family: var(--font-display);
  font-size: 18px;
  font-weight: var(--weight-bold);
  color: var(--text-primary);
  margin-bottom: 6px;
}
.reviews__empty p { margin: 0; max-width: 460px; margin-left: auto; margin-right: auto; }

/* ── Tablet ──────────────────────────────────────────────────── */
@media (max-width: 1023px) {
  .reviews { padding: 72px 32px; }
  .reviews--compact { padding: 40px 32px; }
  .reviews__inner { gap: 48px; }
  .reviews--compact .reviews__inner { gap: 20px; }
  .reviews__head--full {
    flex-direction: column;
    gap: 36px;
  }
  .reviews__aggregate {
    align-items: flex-start;
    min-width: 0;
  }
  .reviews__score { font-size: 88px; }
  .reviews__grid--full { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .reviews__grid--compact { grid-template-columns: repeat(1, minmax(0, 1fr)); }
}

/* ── Mobile ──────────────────────────────────────────────────── */
@media (max-width: 640px) {
  .reviews { padding: 56px 20px; overflow-x: hidden; }
  .reviews--compact { padding: 32px 20px; }
  .reviews__inner { gap: 32px; }
  .reviews__head--full { gap: 28px; }
  .reviews__head--compact { flex-direction: column; align-items: flex-start; gap: 12px; }
  .reviews__heading { font-size: 36px; }
  .reviews__desc { font-size: 15px; }
  .reviews__score { font-size: 72px; }
  .reviews__grid--full { grid-template-columns: 1fr; gap: 16px; }
  .reviews__card { padding: 24px; gap: 20px; }
  .reviews__pull { font-size: 18px; }
  .reviews__cta-row { flex-direction: column; align-items: stretch; gap: 20px; }
  .reviews__cta-buttons { flex-direction: column; align-items: stretch; }
  .reviews__btn { width: 100%; }
}
</style>
