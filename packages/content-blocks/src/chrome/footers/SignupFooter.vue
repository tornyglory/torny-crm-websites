<script setup lang="ts">
/**
 * Signup footer variant — brief 129 §2.2 `signup`.
 *
 * Desktop: hero CTA copy (left) + email capture pill (right) above a
 * standard legal row. The pill is a form posting to the club's
 * configured signup inbox; FE just captures the email + calls the
 * existing submit handler (brief 115 footer-config).
 *
 * Mobile: stacked — copy on top, form below, legal row at the base.
 *
 * Design source: Paper artboards `Footer · Desktop · Signup` +
 * `Footer · Mobile · Signup`.
 */
import { computed, ref } from 'vue'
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

const email = ref('')
const submitting = ref(false)
const submitted = ref(false)

/** Wire this to the club's existing enquiry/signup endpoint once the
 *  signup-config brief lands. Until then the form just captures the
 *  email client-side and flips to a thank-you state. */
async function onSubmit(event: Event) {
  event.preventDefault()
  if (!email.value.trim()) return
  submitting.value = true
  try {
    // TODO brief 131: POST to /clubs/:id/signup-interest when shipped.
    await new Promise((r) => setTimeout(r, 400))
    submitted.value = true
    email.value = ''
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <footer class="signup-footer">
    <!-- ── CTA banner ────────────────────────────────────────── -->
    <div class="signup-footer__banner">
      <div class="signup-footer__copy">
        <span class="signup-footer__eyebrow">Join the club</span>
        <h2 class="signup-footer__headline">
          Bowls starts at <span class="signup-footer__accent">$4 a week</span>.
          First green is on us.
        </h2>
        <p class="signup-footer__lede">
          Try us out on a Friday twilight — no experience needed, bowls provided.
          Pop your email in and we'll send the sign-up details.
        </p>
      </div>

      <form class="signup-footer__form" @submit="onSubmit">
        <div v-if="!submitted" class="signup-footer__form-pill">
          <input
            v-model="email"
            type="email"
            required
            placeholder="your@email.com"
            class="signup-footer__input"
            autocomplete="email"
          />
          <button type="submit" :disabled="submitting" class="signup-footer__submit">
            {{ submitting ? 'Sending…' : 'Send me details' }}
            <span v-if="!submitting" aria-hidden="true">→</span>
          </button>
        </div>
        <div v-else class="signup-footer__thanks">
          Thanks — we'll be in touch within 24 hours.
        </div>
        <span class="signup-footer__disclaimer">
          We'll email you within 24h. No spam, no newsletter — just the sign-up pack.
        </span>
      </form>
    </div>

    <!-- ── Bottom legal row ──────────────────────────────────── -->
    <div class="signup-footer__bottom">
      <div class="signup-footer__bottom-inner">
        <div class="signup-footer__legal-left">
          <span>© {{ year }} {{ displayName }}</span>
          <span class="signup-footer__sep">·</span>
          <a
            v-for="link in legalLinks ?? []"
            :key="link.label + (link.href ?? '')"
            :href="link.href"
            class="signup-footer__legal-link"
          >{{ link.label }}</a>
        </div>
        <div class="signup-footer__legal-right">
          <div v-if="socials && socials.length" class="signup-footer__socials">
            <a
              v-for="s in socials"
              :key="s.label"
              :href="s.href"
              :aria-label="s.label"
              target="_blank"
              rel="noopener"
              class="signup-footer__social"
            >
              <span v-html="s.icon" />
            </a>
          </div>
          <span v-if="poweredBy" class="signup-footer__powered">
            <span class="signup-footer__powered-label">Powered by</span>
            <span class="signup-footer__powered-mark">
              <span class="signup-footer__powered-dot" />
              <span class="signup-footer__powered-wordmark">Torny</span>
              <span class="signup-footer__tag">{{ planTag }}</span>
            </span>
          </span>
        </div>
      </div>
    </div>
  </footer>
</template>

<style scoped>
.signup-footer {
  background: var(--color-ink);
  color: var(--color-mute);
  font-family: var(--font-body);
}

.signup-footer__banner {
  display: grid;
  grid-template-columns: 1fr minmax(340px, 480px);
  gap: 48px;
  align-items: center;
  padding: 48px max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
}

.signup-footer__copy { display: flex; flex-direction: column; gap: 10px; }
.signup-footer__eyebrow {
  font-size: 11px;
  font-weight: var(--weight-semibold);
  letter-spacing: var(--track-label);
  text-transform: uppercase;
  color: var(--color-accent);
}
.signup-footer__headline {
  font-family: var(--font-display);
  font-size: 32px;
  font-weight: var(--weight-bold);
  letter-spacing: var(--track-tight);
  color: var(--color-ground);
  line-height: 110%;
  margin: 0;
  max-width: 24ch;
}
.signup-footer__accent { color: var(--color-accent); }
.signup-footer__lede {
  font-size: 15px;
  color: var(--color-mute);
  line-height: 150%;
  margin: 0;
  max-width: 56ch;
}

.signup-footer__form { display: flex; flex-direction: column; gap: 12px; }
.signup-footer__form-pill {
  display: flex;
  align-items: center;
  background: var(--color-ground);
  border-radius: var(--radius-pill);
  padding: 6px 6px 6px 20px;
  gap: 8px;
}
.signup-footer__input {
  flex: 1;
  border: 0;
  background: transparent;
  outline: none;
  font-family: var(--font-body);
  font-size: 15px;
  color: var(--color-ink);
  padding: 10px 0;
  min-width: 0;
}
.signup-footer__submit {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 12px 22px;
  background: var(--color-ink);
  color: var(--color-ground);
  border: 0;
  border-radius: var(--radius-pill);
  font-family: var(--font-body);
  font-size: 14px;
  font-weight: var(--weight-semibold);
  cursor: pointer;
  white-space: nowrap;
}
.signup-footer__submit:disabled { opacity: 0.6; cursor: not-allowed; }

.signup-footer__thanks {
  padding: 18px 24px;
  background: color-mix(in srgb, var(--color-success) 25%, transparent);
  color: var(--color-ground);
  border-radius: var(--radius-pill);
  font-size: 14px;
  font-weight: var(--weight-semibold);
  text-align: center;
}

.signup-footer__disclaimer {
  font-size: 12px;
  color: var(--color-mute);
  padding: 0 8px;
}

.signup-footer__bottom {
  border-top: 1px solid var(--color-graphite);
}
.signup-footer__bottom-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 24px max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
  flex-wrap: wrap;
}
.signup-footer__legal-left {
  display: flex;
  align-items: center;
  gap: 20px;
  flex-wrap: wrap;
  font-size: 14px;
  color: var(--color-mute);
}
.signup-footer__sep { color: var(--color-graphite); }
.signup-footer__legal-link { color: var(--color-mute); text-decoration: none; }
.signup-footer__legal-link:hover { color: var(--color-ground); }

.signup-footer__legal-right {
  display: flex;
  align-items: center;
  gap: 20px;
}
.signup-footer__socials { display: flex; align-items: center; gap: 12px; }
.signup-footer__social {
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
.signup-footer__social:hover { color: var(--color-ground); border-color: var(--color-mute); }
.signup-footer__social :deep(svg) { width: 14px; height: 14px; }

.signup-footer__powered {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.signup-footer__powered-label {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: var(--weight-medium);
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: var(--color-graphite);
}
.signup-footer__powered-mark {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  color: var(--color-ground);
}
/* Torny-brand blue — hardcoded per the original SiteFooter rationale:
 * club accents can be black on a dark footer, which would hide the dot.
 * This mark is Torny's, not the club's. */
.signup-footer__powered-dot {
  width: 7px;
  height: 7px;
  border-radius: var(--radius-pill);
  background: #2563EB;
  align-self: center;
}
.signup-footer__powered-wordmark {
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: var(--weight-bold);
  letter-spacing: var(--track-tight);
  color: var(--color-ground);
}
.signup-footer__tag {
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

/* Mobile: stack the banner, centre the legal rows. */
@media (max-width: 767px) {
  .signup-footer__banner {
    grid-template-columns: 1fr;
    gap: 24px;
    padding: 36px 20px 24px;
  }
  .signup-footer__headline { font-size: 24px; }
  .signup-footer__form-pill {
    flex-direction: column;
    background: transparent;
    padding: 0;
    gap: 10px;
    border-radius: 0;
  }
  .signup-footer__input {
    padding: 14px 18px;
    background: var(--color-ground);
    border-radius: var(--radius-pill);
    width: 100%;
  }
  .signup-footer__submit {
    width: 100%;
    justify-content: center;
    background: var(--color-accent);
    color: var(--color-accent-ink);
  }
  .signup-footer__bottom-inner {
    flex-direction: column;
    align-items: center;
    gap: 14px;
    padding: 20px;
  }
  .signup-footer__legal-left,
  .signup-footer__legal-right { justify-content: center; }
}
</style>
