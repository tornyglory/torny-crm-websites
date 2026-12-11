<script setup lang="ts">
/**
 * CRM /register — paused while the CRM is being readied for public
 * clubs (brief 162). Serves the "register your interest" form in
 * place of the real signup wizard (apps/crm/src/views/auth/RegisterView.vue).
 *
 * Router swaps this view in for RegisterView unless
 * `VITE_SIGNUP_ENABLED=true` is set — local dev escape hatch for
 * iterating on the real wizard.
 *
 * Submits direct to the TornyLeadsStack `POST /public/leads` endpoint
 * (brief 162 FE spec) — same backend as torny.co/register-interest.
 */

import { computed, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import CrmSpinner from '@/components/CrmSpinner.vue'

const LEADS_URL =
  (import.meta.env.VITE_PLATFORM_LEADS_URL as string | undefined)
  ?? 'https://5sfsdtjhn2.execute-api.ap-southeast-2.amazonaws.com/Prod/public/leads'

type MembersBucket = '' | 'under_50' | '50_to_150' | '150_to_500' | '500_plus'

interface LeadForm {
  club_name: string
  contact_name: string
  email: string
  phone: string
  region: string
  members_estimate: MembersBucket
  notes: string
}

type FieldKey = keyof LeadForm
type FieldErrors = Partial<Record<FieldKey, string>>

type SubmitState =
  | { kind: 'idle' }
  | { kind: 'submitting' }
  | { kind: 'rate_limited'; secondsRemaining: number }
  | { kind: 'error'; message: string }
  | { kind: 'success' }

const form = ref<LeadForm>({
  club_name: '',
  contact_name: '',
  email: '',
  phone: '',
  region: '',
  members_estimate: '',
  notes: '',
})

const state = ref<SubmitState>({ kind: 'idle' })
const fieldErrors = ref<FieldErrors>({})

function isValidEmail(v: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)
}

const canSubmit = computed(
  () =>
    form.value.club_name.trim().length >= 2 &&
    form.value.contact_name.trim().length >= 2 &&
    isValidEmail(form.value.email.trim()),
)

const FIELD_CODE_COPY: Record<string, string> = {
  required: 'This field is required.',
  too_short: 'This is a bit too short.',
  too_long: 'This is too long.',
  invalid_format: "This doesn't look like a valid email.",
  invalid_enum: 'Pick one of the listed options.',
}
function describeFieldError(code: string): string {
  return FIELD_CODE_COPY[code] ?? code
}

watch(() => form.value.club_name, () => { delete fieldErrors.value.club_name })
watch(() => form.value.contact_name, () => { delete fieldErrors.value.contact_name })
watch(() => form.value.email, () => { delete fieldErrors.value.email })
watch(() => form.value.members_estimate, () => { delete fieldErrors.value.members_estimate })

function startRateLimitCountdown(seconds: number) {
  state.value = { kind: 'rate_limited', secondsRemaining: seconds }
  const interval = window.setInterval(() => {
    if (state.value.kind !== 'rate_limited') {
      window.clearInterval(interval)
      return
    }
    if (state.value.secondsRemaining <= 1) {
      window.clearInterval(interval)
      state.value = { kind: 'idle' }
      return
    }
    state.value = { kind: 'rate_limited', secondsRemaining: state.value.secondsRemaining - 1 }
  }, 1000)
}

interface SuccessPayload { status: 'success'; data: { id: number; deduplicated?: boolean } }
interface ValidationErrorPayload {
  status: 'error'; code: 'validation_failed'; message: string; fields: Record<string, string>
}
interface RateLimitPayload { status: 'error'; code: 'rate_limited'; message: string; retry_after: number }
interface GenericErrorPayload { status: 'error'; code: string; message: string }
type ApiPayload = SuccessPayload | ValidationErrorPayload | RateLimitPayload | GenericErrorPayload

async function submit(e: Event) {
  e.preventDefault()
  if (!canSubmit.value) return
  if (state.value.kind === 'submitting' || state.value.kind === 'rate_limited') return

  fieldErrors.value = {}
  state.value = { kind: 'submitting' }

  const body = {
    club_name: form.value.club_name.trim(),
    contact_name: form.value.contact_name.trim(),
    email: form.value.email.trim().toLowerCase(),
    phone: form.value.phone.trim() || undefined,
    region: form.value.region.trim() || undefined,
    members_estimate: form.value.members_estimate || undefined,
    notes: form.value.notes.trim() || undefined,
    source: 'app-register',
  }

  let res: Response
  try {
    res = await fetch(LEADS_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    state.value = { kind: 'error', message: 'Network error — please check your connection and try again.' }
    return
  }

  let payload: ApiPayload
  try {
    payload = (await res.json()) as ApiPayload
  } catch {
    state.value = { kind: 'error', message: 'Unexpected response from the server — please try again.' }
    return
  }

  if (res.ok && payload.status === 'success') {
    state.value = { kind: 'success' }
    return
  }

  if (res.status === 429 && payload.status === 'error' && payload.code === 'rate_limited') {
    const seconds = typeof (payload as RateLimitPayload).retry_after === 'number'
      ? (payload as RateLimitPayload).retry_after
      : 60
    startRateLimitCountdown(seconds)
    return
  }

  if (res.status === 400 && payload.status === 'error' && payload.code === 'validation_failed') {
    const fields = (payload as ValidationErrorPayload).fields ?? {}
    const nextErrors: FieldErrors = {}
    for (const [key, code] of Object.entries(fields)) {
      if (key in form.value) {
        nextErrors[key as FieldKey] = describeFieldError(code)
      }
    }
    fieldErrors.value = nextErrors
    state.value = {
      kind: 'error',
      message: (payload as ValidationErrorPayload).message || 'Please check the highlighted fields.',
    }
    return
  }

  state.value = {
    kind: 'error',
    message: (payload as GenericErrorPayload).message || 'Something went wrong — please try again.',
  }
}

const submitDisabled = computed(() => {
  if (!canSubmit.value) return true
  if (state.value.kind === 'submitting') return true
  if (state.value.kind === 'rate_limited') return true
  return false
})

const submitLabel = computed(() => {
  if (state.value.kind === 'submitting') return 'Sending…'
  if (state.value.kind === 'rate_limited') return `Try again in ${state.value.secondsRemaining}s`
  return 'Register interest'
})

const alertText = computed(() => {
  if (state.value.kind === 'rate_limited') {
    return `You've just sent this — give it ${state.value.secondsRemaining}s before trying again.`
  }
  if (state.value.kind === 'error') return state.value.message
  return null
})
</script>

<template>
  <div class="auth-page auth-page--wide">
    <template v-if="state.kind !== 'success'">
      <header class="auth-page__header">
        <h1 class="auth-page__title">Register your interest.</h1>
        <p class="auth-page__sub">
          Torny's CRM is being finished for public release. Leave your details and
          we'll reach out the moment your club can sign up.
        </p>
      </header>

      <form class="auth-page__card" @submit="submit" novalidate>
        <div class="auth-row">
          <div class="auth-field" :class="{ 'is-error': fieldErrors.club_name }">
            <label for="ri-club" class="auth-field__label">Club name</label>
            <div class="auth-field__wrap">
              <input
                id="ri-club"
                v-model="form.club_name"
                class="auth-field__input"
                type="text"
                required
                autocomplete="organization"
                placeholder="Thorndon Bowling Club"
                :disabled="state.kind === 'submitting'"
              >
            </div>
            <span v-if="fieldErrors.club_name" class="auth-field__error">{{ fieldErrors.club_name }}</span>
          </div>
          <div class="auth-field" :class="{ 'is-error': fieldErrors.contact_name }">
            <label for="ri-name" class="auth-field__label">Your name</label>
            <div class="auth-field__wrap">
              <input
                id="ri-name"
                v-model="form.contact_name"
                class="auth-field__input"
                type="text"
                required
                autocomplete="name"
                placeholder="Sarah Whittaker"
                :disabled="state.kind === 'submitting'"
              >
            </div>
            <span v-if="fieldErrors.contact_name" class="auth-field__error">{{ fieldErrors.contact_name }}</span>
          </div>
        </div>

        <div class="auth-row">
          <div class="auth-field" :class="{ 'is-error': fieldErrors.email }">
            <label for="ri-email" class="auth-field__label">Email</label>
            <div class="auth-field__wrap">
              <input
                id="ri-email"
                v-model="form.email"
                class="auth-field__input"
                type="email"
                required
                autocomplete="email"
                placeholder="you@yourclub.co.nz"
                :disabled="state.kind === 'submitting'"
              >
            </div>
            <span v-if="fieldErrors.email" class="auth-field__error">{{ fieldErrors.email }}</span>
          </div>
          <div class="auth-field">
            <label for="ri-phone" class="auth-field__label">Phone <span class="auth-field__opt">(optional)</span></label>
            <div class="auth-field__wrap">
              <input
                id="ri-phone"
                v-model="form.phone"
                class="auth-field__input"
                type="tel"
                autocomplete="tel"
                placeholder="021 234 5678"
                :disabled="state.kind === 'submitting'"
              >
            </div>
          </div>
        </div>

        <div class="auth-row">
          <div class="auth-field">
            <label for="ri-region" class="auth-field__label">Region <span class="auth-field__opt">(optional)</span></label>
            <div class="auth-field__wrap">
              <input
                id="ri-region"
                v-model="form.region"
                class="auth-field__input"
                type="text"
                placeholder="Wellington"
                :disabled="state.kind === 'submitting'"
              >
            </div>
          </div>
          <div class="auth-field" :class="{ 'is-error': fieldErrors.members_estimate }">
            <label for="ri-members" class="auth-field__label">Members <span class="auth-field__opt">(optional)</span></label>
            <div class="auth-field__wrap">
              <select
                id="ri-members"
                v-model="form.members_estimate"
                class="auth-field__input auth-field__input--select"
                :disabled="state.kind === 'submitting'"
              >
                <option value="">Prefer not to say</option>
                <option value="under_50">Under 50</option>
                <option value="50_to_150">50 – 150</option>
                <option value="150_to_500">150 – 500</option>
                <option value="500_plus">500+</option>
              </select>
            </div>
            <span v-if="fieldErrors.members_estimate" class="auth-field__error">{{ fieldErrors.members_estimate }}</span>
          </div>
        </div>

        <div class="auth-field">
          <label for="ri-notes" class="auth-field__label">Anything else <span class="auth-field__opt">(optional)</span></label>
          <div class="auth-field__wrap">
            <textarea
              id="ri-notes"
              v-model="form.notes"
              class="auth-field__input auth-field__input--textarea"
              rows="4"
              maxlength="1000"
              placeholder="What are you hoping Torny can help with?"
              :disabled="state.kind === 'submitting'"
            />
          </div>
        </div>

        <div
          v-if="alertText"
          class="auth-alert"
          :class="{ 'auth-alert--warn': state.kind === 'rate_limited' }"
          role="alert"
          aria-live="assertive"
        >{{ alertText }}</div>

        <button type="submit" class="auth-btn" :disabled="submitDisabled">
          <span>{{ submitLabel }}</span>
          <CrmSpinner v-if="state.kind === 'submitting'" size="sm" label="Sending" />
          <svg v-else-if="state.kind === 'idle' && canSubmit" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M5 12h14" />
            <path d="m12 5 7 7-7 7" />
          </svg>
        </button>

        <div class="auth-switch">
          Already a member? <RouterLink to="/">Sign in →</RouterLink>
        </div>
      </form>
    </template>

    <template v-else>
      <header class="auth-page__header">
        <h1 class="auth-page__title">Thanks — we're on it.</h1>
        <p class="auth-page__sub">
          Your interest is logged. We'll email you from
          <strong>felicity@seadigital.co.nz</strong> as soon as your club can
          join Torny.
        </p>
      </header>
      <a href="https://torny.pro" class="auth-btn auth-btn--standalone">
        <span>Back to torny.pro</span>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M5 12h14" />
          <path d="m12 5 7 7-7 7" />
        </svg>
      </a>
    </template>
  </div>
</template>

<style scoped>
/* Base `.auth-page` caps width at 440px — right for sign-in's single
 * column but too tight for this two-column form: the title wraps mid-word
 * and the inputs crush together. Widen the whole shell so the title sits
 * on one line and both columns breathe. */
.auth-page--wide {
  max-width: 760px;
}
.auth-row {
  display: flex;
  gap: 16px;
  align-items: flex-start;
}
.auth-row > .auth-field { flex: 1; min-width: 0; }

.auth-field__opt {
  color: var(--color-fog);
  font-weight: 500;
  letter-spacing: 0.08em;
  text-transform: none;
}

.auth-field__input--select {
  appearance: none;
  -webkit-appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8' viewBox='0 0 12 8' fill='none'%3E%3Cpath d='M1 1l5 5 5-5' stroke='%23888' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 14px center;
  padding-right: 36px;
}
.auth-field__input--textarea {
  resize: vertical;
  /* Undo the base `.auth-field__input` fixed `height: 50px` + zero
   * vertical `padding: 0 16px` — fine for single-line inputs where the
   * text gets centred by the line-box, wrong for a multi-line textarea
   * (placeholder ends up flush with the top edge). */
  height: auto;
  min-height: 112px;
  padding: 14px 16px;
  line-height: 1.5;
  font-family: inherit;
}

.auth-field.is-error .auth-field__input {
  border-color: #B91C1C;
}
.auth-field__error {
  font-size: 12px;
  color: #FCA5A5;
  margin-top: 2px;
}

.auth-alert--warn {
  background: rgba(251, 191, 36, 0.12);
  color: #FDE68A;
  border-color: rgba(251, 191, 36, 0.3);
}

.auth-page__card--centred {
  align-items: center;
}

/* Thanks-state only: the "Back to torny.pro" CTA stands on its own
 * — no surrounding card, centred under the title, auto-width so the
 * pill hugs its label instead of spanning the full container. */
.auth-btn--standalone {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  width: auto;
  align-self: center;
  margin: 24px auto 0;
  text-decoration: none;
}

.auth-switch strong {
  color: rgba(255, 255, 255, 0.85);
  font-weight: 500;
}

@media (max-width: 640px) {
  .auth-row { flex-direction: column; gap: 20px; }
}
</style>
