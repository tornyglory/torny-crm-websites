<script setup lang="ts">
import { computed } from 'vue'
import type { HeroProps } from '../types'

const props = defineProps<HeroProps>()

const bodyText = computed(() => props.description || props.subheading || '')
const showStats = computed(() => (props.stats?.length ?? 0) > 0)

const TONE_GRADIENTS: Record<NonNullable<HeroProps['cardTone']>, string> = {
  accent:    'linear-gradient(160deg, var(--accent-soft), var(--accent) 60%, var(--accent-strong))',
  ink:       'linear-gradient(160deg, #4B5563, #1f2b36 60%, var(--color-ink))',
  mint:      'linear-gradient(160deg, #DCFCE7, #22C55E 60%, #14532D)',
  tangerine: 'linear-gradient(160deg, #FED7AA, #F97316 60%, #C2410C)',
  violet:    'linear-gradient(160deg, #EDE9FE, #7C3AED 60%, #4C1D95)',
  sky:       'linear-gradient(160deg, #B0E0E6 0%, #87CEEB 40%, #4A90A4 100%)',
}
const mediaStyle = computed<Record<string, string>>(() => {
  const out: Record<string, string> = {}
  if (!props.imageUrl) out.background = TONE_GRADIENTS[props.cardTone ?? 'sky']
  return out
})

function initialsFor(name: string, initials?: string): string {
  if (initials) return initials.toUpperCase()
  const parts = (name ?? '').trim().split(/\s+/)
  const a = parts[0]?.[0] ?? ''
  const b = parts.length > 1 ? parts[parts.length - 1]![0] : ''
  return `${a}${b}`.toUpperCase() || '?'
}
</script>

<template>
  <section class="hero" :data-block-tone="tone">
    <div class="hero__split">
      <div class="hero__col hero__col--text">
        <div v-if="eyebrow" class="hero__eyebrow">
          <span class="hero__eyebrow-dot" />
          <span class="hero__eyebrow-text">{{ eyebrow }}</span>
        </div>

        <h1 class="hero__heading" :class="`hero__heading--${headingSize ?? 'md'}`">{{ heading }}</h1>

        <p v-if="bodyText" class="hero__body">{{ bodyText }}</p>

        <div v-if="primaryCta || secondaryCta" class="hero__ctas">
          <a v-if="primaryCta" :href="primaryCta.href" class="hero__cta-primary">
            <span>{{ primaryCta.label }}</span>
            <span aria-hidden="true">→</span>
          </a>
          <a v-if="secondaryCta" :href="secondaryCta.href" class="hero__cta-secondary">
            {{ secondaryCta.label }}
          </a>
        </div>

        <div v-if="showStats" class="hero__stats">
          <template v-for="(stat, i) in stats" :key="i">
            <div class="hero__stat">
              <div class="hero__stat-value">{{ stat.value }}</div>
              <div class="hero__stat-label">{{ stat.label }}</div>
            </div>
            <div v-if="i < (stats?.length ?? 0) - 1" class="hero__stat-divider" aria-hidden="true" />
          </template>
        </div>
      </div>

      <div
        class="hero__col hero__col--media"
        :class="{ 'hero__col--media-empty': !imageUrl }"
        :style="mediaStyle"
      >
        <img v-if="imageUrl" :src="imageUrl" alt="" class="hero__media-image" />

        <div class="hero__card-head">
          <div v-if="mediaCaption" class="hero__card-eyebrow">
            <span class="hero__card-eyebrow-dot" />
            <span>{{ mediaCaption }}</span>
          </div>
          <span v-if="cardBadge" class="hero__card-badge">{{ cardBadge }}</span>
        </div>

        <div v-if="testimonial && testimonial.quote" class="hero__quote">
          <p class="hero__quote-body">"{{ testimonial.quote }}"</p>
          <div class="hero__quote-foot">
            <div class="hero__quote-avatar">
              <img v-if="testimonial.authorAvatarUrl" :src="testimonial.authorAvatarUrl" :alt="testimonial.authorName" />
              <span v-else>{{ initialsFor(testimonial.authorName, testimonial.authorInitials) }}</span>
            </div>
            <div class="hero__quote-meta">
              <div class="hero__quote-author">{{ testimonial.authorName }}</div>
              <div v-if="testimonial.authorRole" class="hero__quote-role">{{ testimonial.authorRole }}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.hero {
  background: var(--surface-page);
  border-bottom: 1px solid var(--border);
  overflow: clip;
  /* Break out of the parent .page-blocks max-width and its 40px top padding
     so the hero spans the full viewport and sits flush under the site header. */
  width: 100vw;
  margin-left: calc(50% - 50vw);
  margin-right: calc(50% - 50vw);
  margin-top: -40px;
}

.hero__split {
  display: flex;
  align-items: stretch;
  gap: 48px;
  min-height: 480px;
  /* Same padding formula as the site nav / footer / blocks so hero
     content aligns with everything else. Outer .hero still spans 100vw
     for the full-bleed background. Top padding needs to compensate
     for the parent's -40px margin-top (used to pull the hero flush
     under the nav) — net 72px effective on desktop. */
  padding: 112px max(48px, calc((100vw - var(--container-content, 1280px)) / 2)) 72px;
  box-sizing: border-box;
}

.hero__col {
  flex: 1 1 50%;
  box-sizing: border-box;
}

.hero__col--text {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 24px;
  /* Text sits flush with the site content edge (aligned with nav wordmark).
     The grid gap above handles horizontal breathing room from the media
     card, so no per-column padding is needed here. */
  padding: 0;
}

.hero__eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}
.hero__eyebrow-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--accent);
  flex-shrink: 0;
}
.hero__eyebrow-text {
  font-family: var(--font-mono);
  font-size: var(--text-caption);
  font-weight: var(--weight-medium);
  letter-spacing: var(--track-label);
  line-height: 16px;
  text-transform: uppercase;
  color: var(--text-muted);
}

.hero__heading {
  margin: 0;
  font-family: var(--font-display);
  /* `--h` + three stepped stops drive the responsive scale; the modifier
   *  class below sets which scale (sm / md / lg / xl) is in play.
   *  Brief 154: the theme's type-scale multiplies the admin's pick via
   *  `--type-scale-factor` (compact/standard/display). Admin's choice
   *  still wins at the base — the theme just biases up or down. */
  font-size: calc(var(--h, 72px) * var(--type-scale-factor, 1));
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-tight);
  line-height: var(--leading-tight);
  color: var(--text-primary);
  max-width: 528px;
}
.hero__heading--sm { --h: 48px; --h-md: 44px; --h-sm: 40px; --h-xs: 32px; }
.hero__heading--md { --h: 72px; --h-md: 64px; --h-sm: 56px; --h-xs: 40px; }
.hero__heading--lg { --h: 88px; --h-md: 80px; --h-sm: 64px; --h-xs: 44px; }
.hero__heading--xl { --h: 112px; --h-md: 96px; --h-sm: 72px; --h-xs: 48px; }

.hero__body {
  margin: 0;
  font-family: var(--font-body);
  font-size: 19px;
  font-weight: var(--weight-regular);
  line-height: 155%;
  color: var(--color-graphite);
  max-width: 480px;
}

.hero__ctas {
  display: flex;
  align-items: center;
  gap: 20px;
  margin-top: 8px;
  flex-wrap: wrap;
}
.hero__cta-primary {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 16px 26px;
  /* Admin-overridable (brief 81) — falls back to ink. */
  background: var(--color-accent, var(--surface-ink));
  color: var(--surface-page);
  border-radius: var(--btn-radius);
  font-family: var(--font-body);
  font-size: 15px;
  font-weight: var(--weight-semibold);
  letter-spacing: -0.005em;
  line-height: 18px;
  text-decoration: none;
  transition: background-color 0.15s ease;
}
.hero__cta-primary:hover { filter: brightness(0.95); }
.hero__cta-secondary {
  display: inline-flex;
  align-items: center;
  padding: 16px 4px;
  border-bottom: 1.5px solid var(--color-ink);
  font-family: var(--font-body);
  font-size: 15px;
  font-weight: var(--weight-medium);
  letter-spacing: -0.005em;
  line-height: 18px;
  color: var(--text-primary);
  text-decoration: none;
}

.hero__stats {
  display: flex;
  align-items: flex-end;
  gap: 40px;
  margin-top: 16px;
  padding-top: 40px;
  border-top: 1px solid var(--border);
}
.hero__stat {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.hero__stat-value {
  font-family: var(--font-display);
  font-size: 32px;
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-tight);
  line-height: var(--leading-tight);
  color: var(--text-primary);
}
.hero__stat-label {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: var(--weight-medium);
  letter-spacing: var(--track-label);
  line-height: 14px;
  text-transform: uppercase;
  color: var(--text-muted);
}
.hero__stat-divider {
  width: 1px;
  align-self: stretch;
  background: var(--border);
  flex-shrink: 0;
}

.hero__col--media {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  align-items: stretch;
  padding: 32px;
  min-height: 480px;
  border-radius: var(--radius-lg, 20px);
  overflow: hidden;
  /* Gradient is inline via mediaStyle when no imageUrl — falls back to the
     old sky gradient when no cardTone is supplied. */
}
.hero__col--media-empty { }
.hero__media-image {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  z-index: 0;
  filter: var(--image-filter, none);
}
/* Archive duotone overlay (brief 79) — invisible for Soft + Studio. */
.hero__col--media::after {
  content: '';
  position: absolute; inset: 0; z-index: 0;
  background: var(--image-overlay-color, transparent);
  mix-blend-mode: color;
  opacity: var(--image-overlay-opacity, 0);
  pointer-events: none;
}

/* Head — eyebrow chip left, badge pill right. */
.hero__card-head {
  position: relative;
  z-index: 1;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}
.hero__card-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 14px;
  background: rgba(10, 10, 11, 0.6);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: var(--radius-pill);
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: var(--weight-medium);
  letter-spacing: var(--track-label);
  line-height: 14px;
  text-transform: uppercase;
  color: #fff;
  backdrop-filter: blur(4px);
}
/* Dark tone — the translucent-black pill blends into the dark panel
 * surrounding the media card. Flip to a translucent-white pill so the
 * badge still reads as a discrete chip against the ink background. */
[data-block-tone='dark'] .hero__card-eyebrow {
  background: rgba(255, 255, 255, 0.10);
  border-color: rgba(255, 255, 255, 0.22);
}
.hero__card-eyebrow-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--color-accent, var(--accent));
  flex-shrink: 0;
}
.hero__card-badge {
  padding: 6px 14px;
  background: #fff;
  color: var(--text-primary);
  border-radius: var(--radius-pill);
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: var(--track-label);
  line-height: 14px;
  text-transform: uppercase;
}

/* Testimonial overlay — dark blur card in the bottom-right. */
.hero__quote {
  position: relative;
  z-index: 1;
  align-self: flex-end;
  max-width: 340px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 20px 22px;
  background: rgba(10, 10, 11, 0.72);
  backdrop-filter: blur(8px);
  border-radius: var(--radius-md, 14px);
}
.hero__quote-body {
  margin: 0;
  font-family: var(--font-body);
  font-size: 14px;
  line-height: 155%;
  color: #fff;
}
.hero__quote-foot { display: flex; align-items: center; gap: 12px; }
.hero__quote-avatar {
  width: 32px;
  height: 32px;
  border-radius: var(--radius-pill);
  background: var(--color-accent, var(--accent));
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: 700;
  overflow: hidden;
  flex-shrink: 0;
}
.hero__quote-avatar img { width: 100%; height: 100%; object-fit: cover; filter: var(--image-filter, none); }
.hero__quote-meta { display: flex; flex-direction: column; gap: 2px; }
.hero__quote-author { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: #fff; }
.hero__quote-role {
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: var(--track-label);
  color: rgba(255, 255, 255, 0.7);
  text-transform: uppercase;
}

/* Large tablet: keep split, tighten gap + shrink heading. */
@media (max-width: 1279px) {
  .hero__split { gap: 32px; }
  .hero__heading { font-size: calc(var(--h-md, 64px) * var(--type-scale-factor, 1)); }
}

/* Below 1024px: stack. Text is unreadable in a half-column with a big heading. */
@media (max-width: 1023px) {
  .hero__split { flex-direction: column; min-height: 0; gap: 32px; padding: 48px 40px; }
  .hero__col { flex: 1 1 auto; }
  .hero__col--media {
    order: -1;
    min-height: 320px;
    padding: 24px;
    border-radius: var(--radius-lg, 20px);
  }
  .hero__heading { font-size: calc(var(--h-sm, 56px) * var(--type-scale-factor, 1)); max-width: none; }
  .hero__body { font-size: 18px; max-width: 640px; }
}

/* Mobile: tighter padding + smaller display heading. */
@media (max-width: 639px) {
  /* Horizontal padding lives on .hero (20px, set below) — don't double up here. */
  .hero__split { padding: 32px 0; gap: 20px; }
  .hero__col--media { min-height: 240px; padding: 20px; border-radius: var(--radius-lg, 20px); }
  .hero__col--text { gap: 20px; }
  .hero__heading { font-size: calc(var(--h-xs, 40px) * var(--type-scale-factor, 1)); }
  .hero__body { font-size: 16px; }
  .hero__ctas { gap: 12px; }
  .hero__cta-primary,
  .hero__cta-secondary { padding-block: 12px; }
  .hero__cta-primary { padding-inline: 20px; }
  .hero__stats { gap: 20px; padding-top: 24px; margin-top: 8px; }
  .hero__stat-value { font-size: 24px; }
  /* Testimonial card is too chunky over the image on narrow viewports —
     drop it entirely rather than squeezing it in. */
  .hero__quote { display: none; }
}

/* Mobile (≤640px) — tighten the 48px desktop gutter so the block
   fills the viewport minus a 24px editorial padding, matching the
   Paper mobile artboards. */
@media (max-width: 640px) {
  .hero { padding-left: 20px; padding-right: 20px; overflow-x: hidden; }
}
</style>
