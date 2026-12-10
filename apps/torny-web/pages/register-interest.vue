<script setup lang="ts">
/**
 * torny.co/register-interest — temporary signup gate (brief 162).
 *
 * The real signup wizard (brief 88) is paused while the CRM is still
 * being readied for live clubs. Every CTA that used to land on /signup
 * or /register now redirects here. The form POSTs directly to the
 * TornyLeadsStack `POST /public/leads` endpoint (brief 162 FE spec).
 */

const runtimeConfig = useRuntimeConfig()
const LEADS_URL = runtimeConfig.public.platformLeadsUrl

const route = useRoute()

// `titleTemplate` in app.vue appends " — Torny" to every page title,
// so this chunk stays "Torny"-free.
useSeoMeta({
  title: 'Register your interest',
  description:
    "Torny is opening to new clubs soon. Leave your details and we'll be in touch when your club can sign up.",
})

type MembersBucket = '' | 'under_50' | '50_to_150' | '150_to_500' | '500_plus'

interface LeadForm {
  club_name: string
  contact_name: string
  email: string
  phone: string
  region: string
  members_estimate: MembersBucket
  notes: string
  source: string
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
  source: typeof route.query.src === 'string' ? route.query.src : 'direct',
})

const state = ref<SubmitState>({ kind: 'idle' })
const fieldErrors = ref<FieldErrors>({})

function isValidEmail(v: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)
}

const canSubmit = computed(() =>
  form.value.club_name.trim().length >= 2 &&
  form.value.contact_name.trim().length >= 2 &&
  isValidEmail(form.value.email.trim()),
)

// Human-readable copy for the field-level codes the backend returns.
const FIELD_CODE_COPY: Record<string, string> = {
  required: 'This field is required.',
  too_short: 'This is a bit too short.',
  too_long: 'This is too long.',
  invalid_format: 'This doesn\'t look like a valid email.',
  invalid_enum: 'Pick one of the listed options.',
}

function describeFieldError(code: string): string {
  return FIELD_CODE_COPY[code] ?? code
}

// Clear the stale error on a field when the visitor edits it.
watch(
  () => form.value.club_name,
  () => { delete fieldErrors.value.club_name },
)
watch(
  () => form.value.contact_name,
  () => { delete fieldErrors.value.contact_name },
)
watch(
  () => form.value.email,
  () => { delete fieldErrors.value.email },
)
watch(
  () => form.value.members_estimate,
  () => { delete fieldErrors.value.members_estimate },
)

/** Count down the rate-limit window on the Submit button. */
function startRateLimitCountdown(seconds: number) {
  state.value = { kind: 'rate_limited', secondsRemaining: seconds }
  const interval = setInterval(() => {
    if (state.value.kind !== 'rate_limited') {
      clearInterval(interval)
      return
    }
    if (state.value.secondsRemaining <= 1) {
      clearInterval(interval)
      state.value = { kind: 'idle' }
      return
    }
    state.value = { kind: 'rate_limited', secondsRemaining: state.value.secondsRemaining - 1 }
  }, 1000)
}

interface SuccessPayload {
  status: 'success'
  data: { id: number; deduplicated?: boolean }
}

interface ValidationErrorPayload {
  status: 'error'
  code: 'validation_failed'
  message: string
  fields: Record<string, string>
}

interface RateLimitPayload {
  status: 'error'
  code: 'rate_limited'
  message: string
  retry_after: number
}

interface GenericErrorPayload {
  status: 'error'
  code: 'bad_json' | 'internal' | string
  message: string
}

type ApiPayload = SuccessPayload | ValidationErrorPayload | RateLimitPayload | GenericErrorPayload

async function submit() {
  if (!canSubmit.value) return
  if (state.value.kind === 'submitting' || state.value.kind === 'rate_limited') return

  fieldErrors.value = {}
  state.value = { kind: 'submitting' }

  // Build the payload. Normalise email on the way out (backend does
  // this too, but keeps our local state tidy for the dedupe case).
  const body = {
    club_name: form.value.club_name.trim(),
    contact_name: form.value.contact_name.trim(),
    email: form.value.email.trim().toLowerCase(),
    phone: form.value.phone.trim() || undefined,
    region: form.value.region.trim() || undefined,
    members_estimate: form.value.members_estimate || undefined,
    notes: form.value.notes.trim() || undefined,
    source: form.value.source || 'direct',
  }

  let res: Response
  try {
    res = await fetch(LEADS_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch (err) {
    state.value = {
      kind: 'error',
      message: 'Network error — please check your connection and try again.',
    }
    return
  }

  let payload: ApiPayload | null = null
  try {
    payload = (await res.json()) as ApiPayload
  } catch {
    state.value = {
      kind: 'error',
      message: 'Unexpected response from the server — please try again.',
    }
    return
  }

  if (res.ok && payload?.status === 'success') {
    state.value = { kind: 'success' }
    return
  }

  if (res.status === 429 && payload?.status === 'error' && payload.code === 'rate_limited') {
    const seconds = typeof (payload as RateLimitPayload).retry_after === 'number'
      ? (payload as RateLimitPayload).retry_after
      : 60
    startRateLimitCountdown(seconds)
    return
  }

  if (
    res.status === 400 &&
    payload?.status === 'error' &&
    payload.code === 'validation_failed'
  ) {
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
      message: (payload as ValidationErrorPayload).message
        || 'Please check the highlighted fields.',
    }
    return
  }

  // Anything else: bad_json / internal / unknown.
  state.value = {
    kind: 'error',
    message: (payload as GenericErrorPayload | null)?.message
      || 'Something went wrong — please try again.',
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
  if (state.value.kind === 'rate_limited') {
    return `Try again in ${state.value.secondsRemaining}s`
  }
  return 'Register interest →'
})
</script>

<template>
  <div class="ri">
    <header class="ri__bar">
      <a href="/" class="ri__brand">
        <span class="ri__brand-dot" />
        <span class="ri__brand-wordmark">Torny</span>
        <span class="ri__brand-tag">OS</span>
      </a>
      <div class="ri__bar-right">
        <span class="ri__bar-muted">Already a member?</span>
        <NuxtLink to="/sign-in" class="ri__bar-ghost">Sign in ↗</NuxtLink>
      </div>
    </header>

    <section v-if="state.kind !== 'success'" class="ri__step">
      <h1 class="ri__title">Register your interest.</h1>
      <p class="ri__sub">
        Torny's CRM is being finished for public release. Leave your details and
        we'll reach out the moment your club can sign up — usually within a few
        weeks of launch.
      </p>

      <form class="ri__card" @submit.prevent="submit">
        <div class="ri__row">
          <label class="ri__field" :class="{ 'is-error': fieldErrors.club_name }">
            <span class="ri__label">Club name</span>
            <input
              v-model="form.club_name"
              type="text"
              autocomplete="organization"
              placeholder="Thorndon Bowling Club"
              required
              :disabled="state.kind === 'submitting'"
            >
            <span v-if="fieldErrors.club_name" class="ri__field-error">{{ fieldErrors.club_name }}</span>
          </label>
          <label class="ri__field" :class="{ 'is-error': fieldErrors.contact_name }">
            <span class="ri__label">Your name</span>
            <input
              v-model="form.contact_name"
              type="text"
              autocomplete="name"
              placeholder="Sarah Whittaker"
              required
              :disabled="state.kind === 'submitting'"
            >
            <span v-if="fieldErrors.contact_name" class="ri__field-error">{{ fieldErrors.contact_name }}</span>
          </label>
        </div>

        <div class="ri__row">
          <label class="ri__field" :class="{ 'is-error': fieldErrors.email }">
            <span class="ri__label">Email</span>
            <input
              v-model="form.email"
              type="email"
              autocomplete="email"
              placeholder="sarah@yourclub.co.nz"
              required
              :disabled="state.kind === 'submitting'"
            >
            <span v-if="fieldErrors.email" class="ri__field-error">{{ fieldErrors.email }}</span>
          </label>
          <label class="ri__field">
            <span class="ri__label">Phone <span class="ri__opt">(optional)</span></span>
            <input
              v-model="form.phone"
              type="tel"
              autocomplete="tel"
              placeholder="021 234 5678"
              :disabled="state.kind === 'submitting'"
            >
          </label>
        </div>

        <div class="ri__row">
          <label class="ri__field">
            <span class="ri__label">Region <span class="ri__opt">(optional)</span></span>
            <input
              v-model="form.region"
              type="text"
              placeholder="Wellington"
              :disabled="state.kind === 'submitting'"
            >
          </label>
          <label class="ri__field" :class="{ 'is-error': fieldErrors.members_estimate }">
            <span class="ri__label">Members <span class="ri__opt">(optional)</span></span>
            <select v-model="form.members_estimate" :disabled="state.kind === 'submitting'">
              <option value="">Prefer not to say</option>
              <option value="under_50">Under 50</option>
              <option value="50_to_150">50 – 150</option>
              <option value="150_to_500">150 – 500</option>
              <option value="500_plus">500+</option>
            </select>
            <span v-if="fieldErrors.members_estimate" class="ri__field-error">{{ fieldErrors.members_estimate }}</span>
          </label>
        </div>

        <label class="ri__field">
          <span class="ri__label">Anything else <span class="ri__opt">(optional)</span></span>
          <textarea
            v-model="form.notes"
            rows="4"
            maxlength="1000"
            placeholder="What are you hoping Torny can help with?"
            :disabled="state.kind === 'submitting'"
          />
        </label>

        <p
          v-if="state.kind === 'error' || state.kind === 'rate_limited'"
          class="ri__error"
          :class="{ 'is-rate': state.kind === 'rate_limited' }"
        >
          <template v-if="state.kind === 'rate_limited'">
            You've just sent this — give it {{ state.secondsRemaining }}s before trying again.
          </template>
          <template v-else-if="state.kind === 'error'">
            {{ state.message }}
          </template>
        </p>

        <button class="ri__primary" type="submit" :disabled="submitDisabled">
          {{ submitLabel }}
        </button>
      </form>
    </section>

    <section v-else class="ri__step ri__step--success">
      <h1 class="ri__title">Thanks — we're on it.</h1>
      <p class="ri__sub">
        Your interest is logged. We'll email you from
        <strong>felicity@seadigital.co.nz</strong> as soon as your club can
        join Torny.
      </p>
      <div class="ri__success-actions">
        <NuxtLink to="/" class="ri__primary">Back to Torny</NuxtLink>
      </div>
    </section>

    <footer class="ri__foot">
      By registering your interest you agree to our
      <NuxtLink to="/terms">terms</NuxtLink> and
      <NuxtLink to="/privacy">privacy notice</NuxtLink>.
    </footer>
  </div>
</template>

<style scoped>
@import url("@torny/design-tokens/tokens.css");

.ri {
  min-height: 100vh;
  background: radial-gradient(1200px 600px at 20% 0%, #0E1A2F 0%, #050912 55%, #000 100%);
  color: #fff;
  font-family: var(--font-body, 'Inter', sans-serif);
  padding: 40px 80px;
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
}

.ri__bar { display: flex; justify-content: space-between; align-items: center; }
.ri__brand { display: inline-flex; align-items: center; gap: 10px; text-decoration: none; color: inherit; }
.ri__brand-dot { width: 10px; height: 10px; border-radius: 50%; background: #2563EB; }
.ri__brand-wordmark { font-family: var(--font-display, 'Space Grotesk'); font-size: 20px; font-weight: 700; letter-spacing: -0.01em; }
.ri__brand-tag { font-family: var(--font-mono, 'JetBrains Mono'); font-size: 11px; font-weight: 500; letter-spacing: 0.14em; text-transform: uppercase; color: rgba(255,255,255,0.5); padding-top: 2px; }
.ri__bar-right { display: flex; align-items: center; gap: 16px; }
.ri__bar-muted { font-size: 13px; color: rgba(255,255,255,0.55); }
.ri__bar-ghost { background: transparent; border: 1px solid rgba(255,255,255,0.15); color: rgba(255,255,255,0.9); padding: 10px 16px; border-radius: 999px; font-size: 13px; font-weight: 500; cursor: pointer; text-decoration: none; }

.ri__step { margin: 96px auto 0; max-width: 1180px; width: 100%; }
.ri__step--success { text-align: center; }
.ri__title { font-family: var(--font-display, 'Space Grotesk'); font-weight: 700; font-size: 56px; letter-spacing: -0.03em; line-height: 100%; text-align: center; margin: 0 0 20px; }
.ri__sub { text-align: center; max-width: 620px; margin: 0 auto 44px; font-size: 15px; line-height: 155%; color: rgba(255,255,255,0.6); }
.ri__sub strong { color: rgba(255,255,255,0.85); font-weight: 500; }

.ri__card { background: #fff; color: #0A0A0B; border-radius: 20px; padding: 36px; display: flex; flex-direction: column; gap: 20px; max-width: 720px; margin: 0 auto; }

.ri__row { display: flex; gap: 16px; align-items: flex-start; }
.ri__field { display: flex; flex-direction: column; gap: 8px; flex: 1; min-width: 0; }
.ri__label { font-family: var(--font-mono, 'JetBrains Mono'); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; color: #6B6B72; text-transform: uppercase; }
.ri__opt { color: #A3A39B; font-weight: 500; letter-spacing: 0.08em; text-transform: none; }
.ri__field input,
.ri__field select,
.ri__field textarea { padding: 14px 16px; border: 1px solid #E7E7E1; border-radius: 12px; font-family: inherit; font-size: 15px; color: #0A0A0B; background: #fff; outline: none; box-sizing: border-box; width: 100%; }
.ri__field textarea { resize: vertical; min-height: 96px; font-family: inherit; }
.ri__field input:focus,
.ri__field select:focus,
.ri__field textarea:focus { border-color: #0A0A0B; border-width: 1.5px; }
.ri__field input:disabled,
.ri__field select:disabled,
.ri__field textarea:disabled { background: #F5F5F2; color: #6B6B72; }
.ri__field.is-error input,
.ri__field.is-error select { border-color: #B91C1C; }
.ri__field-error { font-size: 12px; color: #B91C1C; }

.ri__error { margin: 0; padding: 12px 16px; background: #FEF2F2; color: #B91C1C; border-radius: 10px; font-size: 13px; }
.ri__error.is-rate { background: #FEF3C7; color: #92400E; }

.ri__primary { padding: 16px 20px; background: #0A0A0B; color: #fff; border: 0; border-radius: 999px; font-family: inherit; font-size: 14px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 10px; text-decoration: none; }
.ri__primary:disabled { opacity: 0.4; cursor: not-allowed; }

.ri__success-actions { display: flex; justify-content: center; gap: 12px; margin-top: 12px; }

.ri__foot { margin-top: auto; padding-top: 48px; text-align: center; font-size: 12px; color: rgba(255,255,255,0.4); }
.ri__foot a { color: rgba(255,255,255,0.6); }

@media (max-width: 720px) {
  .ri { padding: 24px; }
  .ri__step { margin-top: 48px; }
  .ri__title { font-size: 40px; }
  .ri__row { flex-direction: column; gap: 20px; }
  .ri__card { padding: 24px; }
}
</style>
