<script setup lang="ts">
/**
 * Website settings panel — the non-page-editor half of the Website section.
 *
 * Hosts every setting that isn't per-page: navigation labels/order (drives
 * the shared SiteHeader + SiteFooter chrome), brand, SEO, domain, forms,
 * analytics. Rendered inline by WebsiteEditorView when the active tab is a
 * settings section rather than a page slug.
 *
 * All state is currently local — the real API wiring lives in a follow-up
 * ticket (site-settings persistence + read-through to the Nuxt layout).
 */
import { computed, onBeforeUnmount, reactive, ref, watch } from 'vue'
import CrmModal from '@/components/modals/CrmModal.vue'
import CrmSpinner from '@/components/CrmSpinner.vue'
import Skeleton from '@/components/Skeleton.vue'
import FontPicker from '@/components/FontPicker.vue'
import StylePicker from '@/components/StylePicker.vue'
import ColorSchemePicker from '@/components/ColorSchemePicker.vue'
import ChromeVariantsPicker from '@/components/ChromeVariantsPicker.vue'
import ImagePicker from '@/components/ImagePicker.vue'
import FooterConfigEditor from '@/components/website/FooterConfigEditor.vue'
import {
  ApiError,
  clubs,
  clubOnboarding,
  customHostnames,
  navigation as navigationApi,
  type AnalyticsErrorCode,
  type AnalyticsSettings,
  type ChangeSubdomainErrorCode,
  type ClubTheme,
  type CustomHostname,
  type CustomHostnameDnsInstructions,
  type CustomHostnameHealthResponse,
  type CustomHostnameHint,
  type CustomHostnameOverallHealth,
  type CustomTheme,
  type NavItem,
  type SubdomainCheckResult,
} from '@torny/api-client'
import { useToast } from '@/composables/useToast'
import { useClubStore } from '@/stores/club'
import { useOnboardingStore } from '@/stores/onboarding'
import { usePermissions } from '@/composables/usePermissions'

// Brief 166 — `forms` removed. Per-form recipient settings live on
// Settings → Enquiries now; /crm/website/forms redirects there.
export type WebsiteSettingsSection =
  | 'navigation'
  | 'brand'
  | 'themes'
  | 'domain'
  | 'analytics'

const props = defineProps<{
  section: WebsiteSettingsSection
}>()

const toast = useToast()
const clubStore = useClubStore()
// Panel-wide hydration signal. The settings cards all read from
// `clubStore.current` (brand, themes, navigation, analytics) — when it's
// null we're still booting, so swap the whole panel for a skeleton.
// Deliberately NOT gating on per-section fetches (hostnames, analytics)
// because each has its own in-card progress UI already, and the
// `ssl_status`/health pill rule at line 287 means we must never render
// a skeleton pill that could read as a legitimate "healthy" state.
const clubHydrating = computed<boolean>(() => clubStore.current == null)
// Reactive so refresh + hydrateFull both light up the correct card.
const fontSlug = computed<string | null>(() => clubStore.current?.fonts?.slug ?? null)
const styleSlug = computed<string | null>(() => clubStore.current?.style?.slug ?? null)
const colorSchemeSlug = computed<string | null>(() => clubStore.current?.colorScheme?.slug ?? null)
// Brief 129 — chrome variants. Pulled from the club's chrome block
// when it's been hydrated; undefined until then (picker falls back to
// its API's default_header_slug / default_footer_slug).
const headerVariantSlug = computed<string | null | undefined>(() => clubStore.current?.chrome?.header?.slug ?? undefined)
const footerVariantSlug = computed<string | null | undefined>(() => clubStore.current?.chrome?.footer?.slug ?? undefined)

function onFontSlugChange(_slug: string | null) {
  void clubStore.hydrateFull()
}
function onStyleSlugChange(_slug: string | null) {
  void clubStore.hydrateFull()
}
function onColorSchemeSlugChange(_slug: string | null) {
  void clubStore.hydrateFull()
}
function onHeaderVariantChange(_slug: string | null) {
  void clubStore.hydrateFull()
}
function onFooterVariantChange(_slug: string | null) {
  void clubStore.hydrateFull()
}

// ── Custom domain — real API wiring (brief 160) ───────────────
// Backend brief 160 is live. The admin's hostname persists in
// `club_custom_hostnames` and is auto-registered with Cloudflare
// Pages (SSL provisioning included). The CRM reads/writes via the
// customHostnames resource; the local DoH check stays as an instant
// sanity signal while the authoritative state comes from POST /verify.

/** Used only as a fallback label when the backend's dns_instructions
 *  haven't loaded yet. Real target always comes from the API response. */
const PAGES_PROJECT_HOST = 'torny-crm-websites.pages.dev'

/** Loose cleanup — admin pastes "https://www.kelburnbowls.co.nz"
 *  all the time, so we strip the scheme + trailing path. The backend
 *  validator is authoritative. */
function normaliseDomain(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
}

function isPlausibleDomain(d: string): boolean {
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d)
  && d.includes('.') && d.length <= 253
}

const customDomainInput = ref('')
const customDomainError = ref<string | null>(null)
const customDomainSaving = ref(false)
const customDomainVerifying = ref(false)
const customDomainRemoving = ref(false)

/** The currently-registered hostname row for this club. Single-domain
 *  UI for now — backend supports multiple but the common case is one
 *  (either www.club.nz or club.nz, admin's pick). Future: expand to a
 *  multi-row list when clubs ask for both apex + www. */
const hostnameRow = ref<CustomHostname | null>(null)
/** Backend's authoritative DNS instructions from create/verify.
 *  Null once ssl_status === 'issued' (nothing more for admin to do). */
const dnsInstructions = ref<CustomHostnameDnsInstructions | null>(null)

// ── Brief 163 — custom-hostname health + repair ─────────────────
// `health` endpoint rolls up four checks (DB / Cloudflare SaaS /
// Cloudflare Pages / live HTTPS probe) into one `overall_health` +
// a remediation `hint`. Replaces the single ssl_status pill with
// a traffic light. Auto-polls every 10 s while NOT healthy.

/** Latest health snapshot. Null while the first fetch is in flight
 *  or before any hostname exists on the club. */
const hostnameHealth = ref<CustomHostnameHealthResponse | null>(null)
/** Error from the latest /health call. The pill shows `unknown`
 *  instead of panicking — the backend own-error is transient. */
const hostnameHealthError = ref<string | null>(null)
/** In-flight PATCH /repair. Server rate-limits to 1 per 60 s; this
 *  flag keeps the UI from stacking clicks before the server says no. */
const repairInFlight = ref(false)
/** Countdown (seconds) until we can call /repair again after a 429.
 *  Zero = button enabled; >0 = disabled, show "Try again in Xs". */
const repairCooldown = ref(0)
let repairCooldownTimer: ReturnType<typeof setInterval> | null = null
/** Poll handle for GET /health. Kicked off whenever we mount a
 *  non-healthy row or just finished a repair. */
let healthPollTimer: ReturnType<typeof setInterval> | null = null
/** Soft deadline for how long to keep polling after a repair. We still
 *  stop as soon as we see `healthy`; this guards against a repair
 *  that silently fails to propagate. */
let healthPollDeadline = 0

const HEALTH_POLL_INTERVAL_MS = 10_000

function stopHealthPoll(): void {
  if (healthPollTimer) {
    clearInterval(healthPollTimer)
    healthPollTimer = null
  }
}

async function fetchHostnameHealth(): Promise<CustomHostnameHealthResponse | null> {
  const cid = clubStore.current?.id
  const row = hostnameRow.value
  if (typeof cid !== 'number' || !row) return null
  try {
    const res = await customHostnames.health(cid, row.id)
    hostnameHealth.value = res
    hostnameHealthError.value = null
    return res
  } catch (err) {
    // 404 means the admin just removed the row elsewhere; swallow
    // quietly so the pill flips to "unknown" rather than screaming.
    if (err instanceof ApiError && err.status === 404) {
      hostnameHealth.value = null
    } else {
      hostnameHealthError.value = err instanceof ApiError ? err.message : 'Could not load health.'
    }
    return null
  }
}

/** Kick off (or re-arm) the 10 s auto-poll. Cheap on the backend due
 *  to a 10 s in-memory cache per hostname. Stops as soon as the row
 *  is healthy. */
function ensureHealthPoll(): void {
  stopHealthPoll()
  healthPollTimer = setInterval(() => {
    const row = hostnameRow.value
    if (!row) { stopHealthPoll(); return }
    // Stop if we've been healthy for long enough + we're past our
    // deadline — prevents post-repair polling from running forever.
    if (
      hostnameHealth.value?.overall_health === 'healthy'
      && Date.now() > healthPollDeadline
    ) {
      stopHealthPoll()
      return
    }
    void fetchHostnameHealth()
  }, HEALTH_POLL_INTERVAL_MS)
}

/** First-mount / on-hostname-change hydration: fetch health once and
 *  kick off the poll if the result isn't healthy. */
async function hydrateHostnameHealth(): Promise<void> {
  stopHealthPoll()
  hostnameHealth.value = null
  hostnameHealthError.value = null
  const res = await fetchHostnameHealth()
  if (res && res.overall_health !== 'healthy') ensureHealthPoll()
}

watch(hostnameRow, (row, prev) => {
  if (!row) { stopHealthPoll(); hostnameHealth.value = null; return }
  if (prev?.id === row.id) return
  void hydrateHostnameHealth()
})

// ── Repair ─────────────────────────────────────────────────────

async function repairHostname(): Promise<void> {
  const cid = clubStore.current?.id
  const row = hostnameRow.value
  if (
    typeof cid !== 'number'
    || !row
    || repairInFlight.value
    || repairCooldown.value > 0
  ) return
  repairInFlight.value = true
  try {
    const res = await customHostnames.repair(cid, row.id)
    toast.success(res.message)
    // Open a polling window long enough to catch the cert (saas ~3 min)
    // or the Pages reregistration (~30 s). Still stops early when
    // overall_health flips to healthy.
    const windowMs = res.action === 'saas_reregistered'
      ? 5 * 60_000
      : 90_000
    healthPollDeadline = Date.now() + windowMs
    // Fire an immediate re-fetch so the breakdown reflects the new
    // state quickly; the poll handles everything after that.
    void fetchHostnameHealth()
    ensureHealthPoll()
  } catch (err) {
    if (err instanceof ApiError && err.code === 'nothing_to_repair') {
      toast.info("This custom domain doesn't need repairing.")
      void fetchHostnameHealth()
    } else if (err instanceof ApiError && err.code === 'rate_limited') {
      const after = customHostnames.parseRetryAfter(err) ?? 60
      startRepairCooldown(after)
      toast.info(`Repair was attempted recently. Try again in ${after}s.`)
    } else if (err instanceof ApiError && err.code === 'provision_failed') {
      toast.error('Could not reset the Pages registration — try again in a moment.')
    } else {
      toast.error(err instanceof ApiError ? err.message : 'Repair failed.')
    }
  } finally {
    repairInFlight.value = false
  }
}

function startRepairCooldown(seconds: number): void {
  if (repairCooldownTimer) clearInterval(repairCooldownTimer)
  repairCooldown.value = seconds
  repairCooldownTimer = setInterval(() => {
    repairCooldown.value = Math.max(0, repairCooldown.value - 1)
    if (repairCooldown.value === 0 && repairCooldownTimer) {
      clearInterval(repairCooldownTimer)
      repairCooldownTimer = null
    }
  }, 1000)
}

onBeforeUnmount(() => {
  stopHealthPoll()
  if (repairCooldownTimer) clearInterval(repairCooldownTimer)
})

// ── Derived display state ─────────────────────────────────────

/** Rolled-up status for the pill label. Falls back to the DB-level
 *  `ssl_status` while health is still loading so the pill never shows
 *  blank on a fresh mount. */
const overallHealth = computed<CustomHostnameOverallHealth>(() => {
  const h = hostnameHealth.value
  if (h) return h.overall_health
  const row = hostnameRow.value
  if (!row) return 'unknown'
  if (row.ssl_status === 'issued') return 'healthy'
  if (row.ssl_status === 'failed') return 'broken'
  return 'unknown'
})

const healthPillClass = computed(() => {
  switch (overallHealth.value) {
    case 'healthy':  return 'ws-domain-badge ws-domain-badge--ok'
    case 'degraded': return 'ws-domain-badge ws-domain-badge--warn'
    case 'broken':   return 'ws-domain-badge ws-domain-badge--fail'
    default:         return 'ws-domain-badge ws-domain-badge--pending'
  }
})

const healthPillLabel = computed(() => {
  switch (overallHealth.value) {
    case 'healthy':  return 'Live'
    case 'degraded': return 'Live · needs attention'
    case 'broken':   return 'Not reachable'
    default:         return 'Checking…'
  }
})

const hostnameHint = computed<CustomHostnameHint | null>(() => hostnameHealth.value?.hint ?? null)

/** Brief 163 §4.3 — one-button repairs cover retry_pages and retry_saas.
 *  `check_dns` / `delete_and_readd` / `wait_for_cert` only show the
 *  message; no button. */
const repairAvailable = computed(() => {
  const hint = hostnameHint.value
  if (!hint) return false
  if (hint.action !== 'retry_pages' && hint.action !== 'retry_saas') return false
  return Boolean(hint.action_label)
})

/** Lines for the breakdown tooltip. One per check; cheaper than a
 *  grid, easier to keep legible on mobile. */
interface HealthCheckLine {
  key: 'db' | 'saas' | 'pages' | 'live'
  label: string
  icon: 'ok' | 'warn' | 'fail' | 'pending'
  detail: string
}

const healthCheckLines = computed<HealthCheckLine[]>(() => {
  const h = hostnameHealth.value
  if (!h) return []
  const { db, saas, pages, live } = h.checks
  const dateFmt = (iso: string | null): string => {
    if (!iso) return ''
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    return d.toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' })
  }
  const statusIcon = (s: 'pass' | 'fail' | 'pending' | 'unknown' | 'timeout'): HealthCheckLine['icon'] => {
    if (s === 'pass') return 'ok'
    if (s === 'pending') return 'pending'
    if (s === 'unknown') return 'pending'
    return 'fail'
  }
  return [
    {
      key: 'db',
      label: 'Database',
      icon: statusIcon(db.status),
      detail: db.ssl_status ? db.ssl_status : (db.status === 'pass' ? 'present' : 'row missing'),
    },
    {
      key: 'saas',
      label: 'Cloudflare SaaS',
      icon: statusIcon(saas.status),
      detail: (() => {
        const bits: string[] = []
        if (saas.cloudflare_ssl_status) bits.push(saas.cloudflare_ssl_status.replace(/_/g, ' '))
        if (saas.cert_expires_on) bits.push(`expires ${dateFmt(saas.cert_expires_on)}`)
        return bits.join(' · ') || saas.status
      })(),
    },
    {
      key: 'pages',
      label: 'Cloudflare Pages',
      icon: statusIcon(pages.status),
      detail: (() => {
        const bits: string[] = []
        if (pages.cloudflare_status) bits.push(pages.cloudflare_status)
        if (pages.certificate_authority) bits.push(`${pages.certificate_authority}-issued cert`)
        return bits.join(' · ') || pages.status
      })(),
    },
    {
      key: 'live',
      label: 'Live probe',
      icon: statusIcon(live.status),
      detail: (() => {
        if (live.status === 'pass') {
          const latency = typeof live.latency_ms === 'number' ? ` · ${live.latency_ms}ms` : ''
          return `${live.http_status ?? 'OK'}${latency}`
        }
        if (live.error_code) return live.error_code.replace(/_/g, ' ')
        if (live.http_status) return `HTTP ${live.http_status}`
        return live.status
      })(),
    },
  ]
})

async function loadHostnames(): Promise<void> {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number') return
  try {
    const rows = await customHostnames.list(cid)
    const row = rows[0] ?? null
    hostnameRow.value = row
    // Pending rows: re-verify on mount so the DNS instructions re-hydrate
    // without the admin clicking Check DNS again.
    if (row && row.ssl_status !== 'issued') {
      try {
        const res = await customHostnames.verify(cid, row.id)
        hostnameRow.value = {
          id: res.id, hostname: res.hostname, ssl_status: res.ssl_status,
          added_at: res.added_at, verified_at: res.verified_at,
        }
        dnsInstructions.value = res.dns_instructions
      } catch { /* Cloudflare can be flaky — admin can retry via Check DNS */ }
    }
  } catch {
    // No rows / fetch failed — admin can still attempt to add one.
    hostnameRow.value = null
  }
}
loadHostnames()
watch(() => clubStore.current?.id, loadHostnames)

function customHostnameErrorMessage(code: string | undefined, fallback: string): string {
  switch (code) {
    case 'hostname_required': return 'Enter a domain first.'
    case 'hostname_invalid':  return 'That doesn\'t look like a valid domain.'
    case 'hostname_reserved': return 'That\'s a Torny-reserved domain — pick your own.'
    case 'hostname_taken':    return 'Another club already uses that domain.'
    case 'provision_failed':  return 'Couldn\'t register with Cloudflare — try again in a minute.'
    case 'forbidden':         return 'Only the club owner can set up a custom domain.'
    case 'not_found':         return 'Club record no longer exists on the backend.'
    default:                  return fallback || 'Could not register domain.'
  }
}

async function saveCustomDomain(): Promise<void> {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number' || customDomainSaving.value) return
  const cleaned = normaliseDomain(customDomainInput.value)
  if (!isPlausibleDomain(cleaned)) {
    customDomainError.value = "That doesn't look like a domain — try something like `www.yourclub.co.nz`."
    return
  }
  // Brief 99 §4.2 — www is the safe default. If the admin typed a
  // bare apex (no dot in the leftmost label beyond the TLD pattern)
  // AND hasn't explicitly ticked the apex option, prefix with www so
  // the registered hostname works at every registrar. Admins on
  // Cloudflare DNS can tick the toggle to register the apex directly.
  const hostname = (cleaned.startsWith('www.') || useApexCname.value) ? cleaned : `www.${cleaned}`
  customDomainError.value = null
  customDomainSaving.value = true
  try {
    const res = await customHostnames.create(cid, { hostname })
    hostnameRow.value = {
      id: res.id, hostname: res.hostname, ssl_status: res.ssl_status,
      added_at: res.added_at, verified_at: res.verified_at,
    }
    dnsInstructions.value = res.dns_instructions
    customDomainInput.value = ''
    toast.success(`${res.hostname} registered — add the CNAME at your registrar.`)
  } catch (err) {
    const code = err instanceof ApiError ? err.code : undefined
    const fallback = err instanceof Error ? err.message : 'Could not register domain.'
    customDomainError.value = customHostnameErrorMessage(code, fallback)
  } finally {
    customDomainSaving.value = false
  }
}

async function clearCustomDomain(): Promise<void> {
  const cid = clubStore.current?.id
  const row = hostnameRow.value
  if (typeof cid !== 'number' || !row || customDomainRemoving.value) return
  // On-brand modal in place of window.confirm — the native dialog
  // ignored the design tokens + read as a browser-level error.
  const ok = await askConfirm({
    eyebrow: 'Custom domain',
    title: `Remove ${row.hostname}?`,
    message: `Your site will stop serving at this address within a few seconds. The fallback ${currentHost.value ? '(' + currentHost.value + ')' : 'subdomain'} keeps working — only the custom domain stops resolving.`,
    confirmLabel: 'Remove domain',
    cancelLabel: 'Keep it',
    variant: 'danger',
  })
  if (!ok) return
  customDomainRemoving.value = true
  try {
    await customHostnames.remove(cid, row.id)
    hostnameRow.value = null
    dnsInstructions.value = null
    resetDnsChecks()
    toast.success(`${row.hostname} removed.`)
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : 'Could not remove domain.')
  } finally {
    customDomainRemoving.value = false
  }
}

/** Opt-in: register the bare apex instead of www. Only safe for admins
 *  on Cloudflare DNS (or any registrar supporting CNAME flattening /
 *  ALIAS). Default off — brief 99 §4.2. */
const useApexCname = ref(false)

/** DNS records table — rendered from the backend's authoritative
 *  dns_instructions block, not client-computed. Keeps the FE honest
 *  if the backend ever changes the target (e.g. a Pages project
 *  rename). */
interface DnsRecord {
  key: string
  type: 'CNAME'
  host: string
  value: string
  note?: string
}
const requiredDnsRecords = computed<DnsRecord[]>(() => {
  const instr = dnsInstructions.value
  if (!instr) return []
  return [{ key: 'primary', type: instr.type, host: instr.name, value: instr.target }]
})

type DnsCheckStatus =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'ok'; actual: string }
  | { kind: 'mismatch'; actual: string }
  | { kind: 'missing' }
  | { kind: 'error'; message: string }

const dnsChecks = ref<Record<string, DnsCheckStatus>>({})
const dnsChecking = ref(false)

function resetDnsChecks() {
  dnsChecks.value = {}
}

/** Cloudflare DNS-over-HTTPS resolver — instant sanity check so admins
 *  don't have to wait for the backend verify round-trip to see whether
 *  their CNAME is published. */
async function lookupCname(host: string): Promise<string[]> {
  const url = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=CNAME`
  const res = await fetch(url, { headers: { Accept: 'application/dns-json' } })
  if (!res.ok) throw new Error(`DoH ${res.status}`)
  const body = (await res.json()) as { Answer?: Array<{ type: number; data: string }> }
  return (body.Answer ?? [])
    .filter((a) => a.type === 5)
    .map((a) => a.data.replace(/\.$/, '').toLowerCase())
}

async function checkRecord(rec: DnsRecord): Promise<void> {
  dnsChecks.value = { ...dnsChecks.value, [rec.key]: { kind: 'checking' } }
  try {
    const answers = await lookupCname(rec.host)
    if (answers.length === 0) {
      dnsChecks.value = { ...dnsChecks.value, [rec.key]: { kind: 'missing' } }
      return
    }
    const expected = rec.value.toLowerCase()
    if (answers.some((a) => a === expected)) {
      dnsChecks.value = { ...dnsChecks.value, [rec.key]: { kind: 'ok', actual: answers[0]! } }
    } else {
      dnsChecks.value = { ...dnsChecks.value, [rec.key]: { kind: 'mismatch', actual: answers[0]! } }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'lookup failed'
    dnsChecks.value = { ...dnsChecks.value, [rec.key]: { kind: 'error', message } }
  }
}

async function checkAllDns(): Promise<void> {
  const cid = clubStore.current?.id
  const row = hostnameRow.value
  if (typeof cid !== 'number' || !row || customDomainVerifying.value) return
  customDomainVerifying.value = true
  dnsChecking.value = true
  // Run both: DoH (instant visible feedback) + backend verify
  // (authoritative — re-polls Cloudflare for the SSL status).
  const dohPromise = requiredDnsRecords.value.length > 0
    ? Promise.all(requiredDnsRecords.value.map(checkRecord))
    : Promise.resolve()
  try {
    const [verifyRes] = await Promise.all([customHostnames.verify(cid, row.id), dohPromise])
    hostnameRow.value = {
      id: verifyRes.id, hostname: verifyRes.hostname, ssl_status: verifyRes.ssl_status,
      added_at: verifyRes.added_at, verified_at: verifyRes.verified_at,
    }
    dnsInstructions.value = verifyRes.dns_instructions
    if (verifyRes.ssl_status === 'issued') toast.success(`${verifyRes.hostname} is live.`)
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : 'Could not verify DNS.')
  } finally {
    customDomainVerifying.value = false
    dnsChecking.value = false
  }
}

const allDnsOk = computed(() =>
  requiredDnsRecords.value.length > 0
  && requiredDnsRecords.value.every((r) => dnsChecks.value[r.key]?.kind === 'ok'),
)

// Reactive view of the persisted brand assets. Two-way with the store so
// a successful PATCH round-trip lights up other CRM surfaces too.
const brandLogoUrl = computed<string>({
  get: () => clubStore.current?.logoUrl ?? '',
  set: (value) => {
    void persistBrandAsset('logo_url', value)
  },
})
const brandFaviconUrl = computed<string>({
  get: () => clubStore.current?.faviconUrl ?? '',
  set: (value) => {
    void persistBrandAsset('favicon_url', value)
  },
})

// ── Brand colour overrides (brief 81) ─────────────────────────────
// Admin-picked hex values that override the colour-scheme preset on
// the public site. `null` on either = "no override" (fall back to
// scheme defaults). Values persist to clubs_data via
// PATCH /brand-assets, same pattern as logo/favicon/image_style.
const PALETTE_DEFAULT_PRIMARY = '#2563EB'
const PALETTE_DEFAULT_ACCENT = '#16A34A'
const brandPrimary = ref<string>(clubStore.current?.brandPrimary ?? PALETTE_DEFAULT_PRIMARY)
const brandAccent = ref<string>(clubStore.current?.brandAccent ?? PALETTE_DEFAULT_ACCENT)
const brandPrimaryOverridden = ref<boolean>(clubStore.current?.brandPrimary != null)
const brandAccentOverridden = ref<boolean>(clubStore.current?.brandAccent != null)
const brandSaving = ref<'primary' | 'accent' | null>(null)
const HEX_RE = /^#[0-9A-Fa-f]{6}$/

async function persistBrandColour(field: 'brand_primary' | 'brand_accent', value: string | null) {
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') {
    toast.error('No active club — refresh and try again.')
    return
  }
  if (value !== null && !HEX_RE.test(value)) {
    toast.error(`${field === 'brand_primary' ? 'Primary' : 'Accent'} colour must be a 6-digit hex (#RRGGBB).`)
    return
  }
  brandSaving.value = field === 'brand_primary' ? 'primary' : 'accent'
  try {
    // Brief 83 shipped the validator relaxation, so a colour-only PATCH
    // passes without echoing logo/favicon URLs. The response reliably
    // echoes both brand_primary + brand_accent, so we trust it directly.
    const res = await clubs.updateBrandAssets(clubId, { [field]: value })
    clubStore.setBrandAssets({
      logoUrl: res.logo_url,
      faviconUrl: res.favicon_url,
      imageStyle: res.image_style,
      brandPrimary: res.brand_primary ?? null,
      brandAccent: res.brand_accent ?? null,
    })
    if (field === 'brand_primary') {
      brandPrimary.value = res.brand_primary ?? PALETTE_DEFAULT_PRIMARY
      brandPrimaryOverridden.value = res.brand_primary != null
    } else {
      brandAccent.value = res.brand_accent ?? PALETTE_DEFAULT_ACCENT
      brandAccentOverridden.value = res.brand_accent != null
    }
    toast.success(value === null
      ? `${field === 'brand_primary' ? 'Primary' : 'Accent'} reset to the palette default.`
      : `${field === 'brand_primary' ? 'Primary' : 'Accent'} colour saved.`)
  } catch (err) {
    const msg = err instanceof ApiError ? err.message : 'Could not save colour.'
    toast.error(msg)
  } finally {
    brandSaving.value = null
  }
}

/** Fired from the `<input type="color">` change event. Browsers fire
 *  `change` on close of the colour picker, not every pixel drag — so
 *  one API call per selection, no debounce needed. */
function onBrandColourChange(field: 'brand_primary' | 'brand_accent', hex: string) {
  const normalised = hex.toUpperCase()
  void persistBrandColour(field, normalised)
}

function resetBrandColour(field: 'brand_primary' | 'brand_accent') {
  void persistBrandColour(field, null)
}

// Keep local refs in sync with the store so a hydrateFull round-trip
// doesn't clobber mid-edit state.
watch(
  () => [clubStore.current?.brandPrimary, clubStore.current?.brandAccent] as const,
  ([p, a]) => {
    if (brandSaving.value === 'primary') return
    if (brandSaving.value === 'accent') return
    brandPrimary.value = p ?? PALETTE_DEFAULT_PRIMARY
    brandAccent.value = a ?? PALETTE_DEFAULT_ACCENT
    brandPrimaryOverridden.value = p != null
    brandAccentOverridden.value = a != null
  },
)

// ── Theme (brief 153) ─────────────────────────────────────────────
//
// Supersedes the legacy Brand colour + Site palette cards. Pick a
// preset (Classic / Navy / Forest / …), optionally override
// individual role tokens. PageRenderer resolves + emits role CSS
// vars at :root so every block picks it up via the cascade.
import { THEME_PRESETS, getThemePreset, type ThemeTokens, type ThemeTokenKey } from '@torny/design-tokens'

interface ThemeRoleMeta {
  key: ThemeTokenKey
  label: string
  hint: string
}
const THEME_ROLE_META: readonly ThemeRoleMeta[] = [
  { key: 'surfacePage',   label: 'Page background',    hint: 'Behind every light section — pure white or a cream paper.' },
  { key: 'surfaceRaised', label: 'Card / panel bg',    hint: 'Chip + raised card backgrounds. A shade off the page.' },
  { key: 'surfaceInk',    label: 'Dark panel bg',      hint: 'Dark-tone sections + the inverted panel colour.' },
  { key: 'textPrimary',   label: 'Primary text',       hint: 'Headings + body copy.' },
  { key: 'textMuted',     label: 'Secondary text',     hint: 'Meta captions, hints, muted copy.' },
  { key: 'border',        label: 'Borders',            hint: 'Card edges, dividers, hairlines.' },
  { key: 'accent',        label: 'Accent (brand)',     hint: 'Buttons, chips, selected states, links.' },
  { key: 'accentStrong',  label: 'Accent hover',       hint: 'Hover / pressed variant — slightly darker.' },
  { key: 'accentInk',     label: 'Accent text',        hint: 'Text colour on accent-filled buttons.' },
] as const

const themeSaving = ref<ThemeTokenKey | 'preset' | 'personality' | 'structure' | null>(null)
const themeAdvancedOpen = ref(false)

/** Follow a theme's `preset` chain through `customThemes`. Returns
 *  the final Torny preset slug (always a known THEME_PRESETS entry),
 *  plus every override merged top-down along the way.
 *
 *  Needed because a custom theme saved while another custom was
 *  active stores the parent custom's slug as its `tokens.preset` — a
 *  single-level unwrap would still see a custom slug and
 *  `getThemePreset` would fall back to Classic (blue), which was the
 *  "my buttons went blue" bug. Max 8 hops guards against cycles. */
function flattenThemeChain(
  slug: string | null,
  overrides: Record<string, string | null | undefined>,
  customs: CustomTheme[],
): { basePresetSlug: string | null; mergedOverrides: Record<string, string | null | undefined> } {
  const visited = new Set<string>()
  let currentSlug = slug
  let mergedOverrides = { ...overrides }
  for (let i = 0; i < 8; i++) {
    if (!currentSlug || visited.has(currentSlug)) break
    const custom = customs.find((t) => t.slug === currentSlug)
    if (!custom) break
    visited.add(currentSlug)
    // Custom's overrides are the BASE for this hop; what was already
    // merged (from higher in the chain) wins on top. Mirrors render.
    mergedOverrides = { ...(custom.tokens.overrides ?? {}), ...mergedOverrides }
    currentSlug = custom.tokens.preset ?? null
  }
  return { basePresetSlug: currentSlug, mergedOverrides }
}

/** When `clubTheme.preset` matches a Torny THEME_PRESETS entry → use
 *  that. When it matches a `customThemes[].slug` → follow the chain
 *  until we hit a Torny preset. Falls back to "classic" otherwise. */
const activeThemePreset = computed(() => {
  const slug = clubStore.current?.clubTheme?.preset ?? null
  const customs = clubStore.current?.customThemes ?? []
  const { basePresetSlug } = flattenThemeChain(slug, {}, customs)
  return getThemePreset(basePresetSlug)
})

/** Merge order mirrors render: base Torny preset tokens → every
 *  override collected along the custom-theme chain → live overrides. */
const resolvedThemeTokens = computed<ThemeTokens>(() => {
  const preset = activeThemePreset.value
  const slug = clubStore.current?.clubTheme?.preset ?? null
  const customs = clubStore.current?.customThemes ?? []
  const liveOverrides = clubStore.current?.clubTheme?.overrides ?? {}
  const { mergedOverrides } = flattenThemeChain(slug, liveOverrides, customs)
  const out: ThemeTokens = { ...preset.tokens }
  for (const k of Object.keys(out) as ThemeTokenKey[]) {
    const v = mergedOverrides[k]
    if (typeof v === 'string' && v.length > 0) out[k] = v
  }
  return out
})

const themeOverrideCount = computed(() => {
  const o = clubStore.current?.clubTheme?.overrides ?? {}
  return Object.values(o).filter((v) => typeof v === 'string' && v.length > 0).length
})
const themeHasOverrides = computed(() => themeOverrideCount.value > 0)

/** Shallow-merge helper for `type_personality` and `structure`.
 *  Mirrors the backend's rule (brief 154 §2.1): absent sub-object →
 *  unchanged; null → clear whole sub-object; nested null = reset that
 *  key; nested value = overwrite that key, siblings preserved. */
function shallowMergeSubObject<T extends Record<string, unknown>>(
  current: T | null | undefined,
  patch: Partial<T> | null | undefined,
): T | null {
  if (patch === undefined) return (current ?? null) as T | null
  if (patch === null) return null
  const out = { ...(current ?? {}) } as Record<string, unknown>
  for (const k of Object.keys(patch)) {
    out[k] = (patch as Record<string, unknown>)[k]
  }
  return out as T
}

async function persistTheme(
  nextTheme: {
    preset?: string | null
    overrides?: Record<string, string | null | undefined> | null
    // Brief 154 — shallow-merged sub-objects. Null = clear the whole
    // sub-object; nested null = reset a single key.
    type_personality?: Partial<ClubTheme['type_personality'] & object> | null
    structure?: Partial<ClubTheme['structure'] & object> | null
  },
  flag: ThemeTokenKey | 'preset' | 'personality' | 'structure',
): Promise<void> {
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') { toast.error('No active club.'); return }
  themeSaving.value = flag

  // Optimistic update — reflect the theme in the clubStore + preview
  // iframe immediately. Server echo reconciles on success; on failure
  // we roll back to the prior state so the admin sees the save didn't
  // stick.
  const curr = clubStore.current?.clubTheme
  const priorTheme: ClubTheme | null = curr
    ? {
        preset: curr.preset ?? null,
        overrides: curr.overrides ? { ...curr.overrides } : null,
        type_personality: curr.type_personality ? { ...curr.type_personality } : null,
        structure: curr.structure ? { ...curr.structure } : null,
      }
    : null
  const mergedOverrides: Record<string, string | null> = {}
  const currOverrides = curr?.overrides ?? {}
  for (const k of Object.keys(currOverrides)) {
    const v = (currOverrides as Record<string, unknown>)[k]
    if (typeof v === 'string') mergedOverrides[k] = v
    else if (v === null) mergedOverrides[k] = null
  }
  if (nextTheme.overrides !== undefined && nextTheme.overrides !== null) {
    for (const k of Object.keys(nextTheme.overrides)) {
      const v = nextTheme.overrides[k]
      if (typeof v === 'string') mergedOverrides[k] = v
      else if (v === null) mergedOverrides[k] = null
    }
  }
  clubStore.setBrandAssets({
    clubTheme: {
      preset: nextTheme.preset !== undefined
        ? nextTheme.preset
        : curr?.preset ?? null,
      overrides: nextTheme.overrides === null ? null : mergedOverrides,
      type_personality: shallowMergeSubObject(
        curr?.type_personality,
        nextTheme.type_personality as never,
      ),
      structure: shallowMergeSubObject(
        curr?.structure,
        nextTheme.structure as never,
      ),
    },
  })

  try {
    const res = await clubs.updateBrandAssets(clubId, { club_theme: nextTheme })
    // Reconcile with the server echo.
    clubStore.setBrandAssets({
      logoUrl: res.logo_url,
      faviconUrl: res.favicon_url,
      imageStyle: res.image_style,
      brandPrimary: res.brand_primary ?? null,
      brandAccent: res.brand_accent ?? null,
      brandPalette: res.brand_palette ?? null,
      clubTheme: res.club_theme ?? null,
    })
    toast.success('Theme updated.')
  } catch (err) {
    // Roll back the optimistic update so the admin sees the save
    // didn't stick and can retry.
    clubStore.setBrandAssets({ clubTheme: priorTheme })
    toast.error(err instanceof ApiError ? err.message : 'Could not save theme.')
  } finally {
    themeSaving.value = null
  }
}

function applyPreset(slug: string): void {
  // Switching preset wipes overrides — the whole point of a preset
  // swap is a clean slate. Admin can re-override post-swap.
  void persistTheme({ preset: slug, overrides: null }, 'preset')
}
function onThemeTokenChange(key: ThemeTokenKey, hex: string): void {
  const curr = clubStore.current?.clubTheme?.overrides ?? {}
  const next: Record<string, string | null> = {}
  for (const k of Object.keys(curr)) {
    const v = (curr as Record<string, unknown>)[k]
    if (typeof v === 'string') next[k] = v
    else if (v === null) next[k] = null
  }
  next[key] = hex.toUpperCase()
  void persistTheme(
    {
      preset: clubStore.current?.clubTheme?.preset ?? activeThemePreset.value.slug,
      overrides: next,
    },
    key,
  )
}
function resetThemeToken(key: ThemeTokenKey): void {
  // Explicit per-key copy — the api-client type says `string | null`
  // but the index signature leaks undefined, which trips strict
  // Record assignment.
  const curr = clubStore.current?.clubTheme?.overrides ?? {}
  const next: Record<string, string | null> = {}
  for (const k of Object.keys(curr)) {
    const v = (curr as Record<string, unknown>)[k]
    if (typeof v === 'string') next[k] = v
    else if (v === null) next[k] = null
  }
  next[key] = null
  void persistTheme(
    {
      preset: clubStore.current?.clubTheme?.preset ?? activeThemePreset.value.slug,
      overrides: next,
    },
    key,
  )
}
function resetAllTheme(): void {
  void persistTheme(
    {
      preset: clubStore.current?.clubTheme?.preset ?? activeThemePreset.value.slug,
      overrides: null,
    },
    'preset',
  )
}

// ── Site palette (brief 152) ──────────────────────────────────────
// Five neutral tokens — ground / surface / ink / hairline / fog —
// override the design-tokens defaults at the tenant root so every
// block picks them up via the CSS cascade. `brand_primary` + accent
// keep their own card above; this card themes the neutrals.
//
// Null in the stored palette = "no override" (design-tokens default
// at render). Reset button on each token sends `null` for just that
// key, leaving the rest untouched.
type PaletteTokenKey = 'ground' | 'surface' | 'ink' | 'hairline' | 'fog'
interface PaletteToken {
  key: PaletteTokenKey
  label: string
  hint: string
  defaultHex: string
}
const PALETTE_TOKENS: readonly PaletteToken[] = [
  { key: 'ground',   label: 'Page background',    hint: 'Behind every section — pure white or a cream paper.',   defaultHex: '#FFFFFF' },
  { key: 'surface',  label: 'Subtle panel',        hint: 'Chip + card backgrounds. Sits a shade off the page.',   defaultHex: '#F5F5F2' },
  { key: 'ink',      label: 'Primary + dark bg',  hint: 'Headings, body text, and the "dark panel" background.', defaultHex: '#0A0A0B' },
  { key: 'hairline', label: 'Borders',             hint: 'Card edges, dividers, inputs.',                          defaultHex: '#E7E7E1' },
  { key: 'fog',      label: 'Secondary text',     hint: 'Meta captions, hints, muted copy.',                      defaultHex: '#6B6B72' },
] as const

interface PaletteSwatch {
  name: string
  swatch: string
  values: Record<PaletteTokenKey, string>
}
const PALETTE_PRESETS: readonly PaletteSwatch[] = [
  { name: 'Ink',       swatch: '#0A0A0B', values: { ground: '#FFFFFF', surface: '#F5F5F2', ink: '#0A0A0B', hairline: '#E7E7E1', fog: '#6B6B72' } },
  { name: 'Navy',      swatch: '#0E1C3A', values: { ground: '#FFFFFF', surface: '#F3F5FA', ink: '#0E1C3A', hairline: '#D8DCE6', fog: '#4C5878' } },
  { name: 'Forest',    swatch: '#152E24', values: { ground: '#FFFFFF', surface: '#F2F5F2', ink: '#152E24', hairline: '#D9E2DC', fog: '#486057' } },
  { name: 'Burgundy',  swatch: '#4B1220', values: { ground: '#FFFFFF', surface: '#FAF4F4', ink: '#4B1220', hairline: '#E9D8DB', fog: '#7A5058' } },
  { name: 'Graphite',  swatch: '#25272B', values: { ground: '#FAFAFA', surface: '#F0F1F3', ink: '#25272B', hairline: '#DADCE0', fog: '#5E6268' } },
  { name: 'Sand',      swatch: '#2C1F10', values: { ground: '#FDF9F2', surface: '#F3EBDC', ink: '#2C1F10', hairline: '#E4D6BA', fog: '#6F5A3A' } },
] as const

const brandPalette = ref<Record<PaletteTokenKey, string>>({
  ground:   clubStore.current?.brandPalette?.ground   ?? '#FFFFFF',
  surface:  clubStore.current?.brandPalette?.surface  ?? '#F5F5F2',
  ink:      clubStore.current?.brandPalette?.ink      ?? '#0A0A0B',
  hairline: clubStore.current?.brandPalette?.hairline ?? '#E7E7E1',
  fog:      clubStore.current?.brandPalette?.fog      ?? '#6B6B72',
})
const brandPaletteOverridden = ref<Record<PaletteTokenKey, boolean>>({
  ground:   clubStore.current?.brandPalette?.ground   != null,
  surface:  clubStore.current?.brandPalette?.surface  != null,
  ink:      clubStore.current?.brandPalette?.ink      != null,
  hairline: clubStore.current?.brandPalette?.hairline != null,
  fog:      clubStore.current?.brandPalette?.fog      != null,
})
const brandPaletteSaving = ref<PaletteTokenKey | 'preset' | null>(null)

async function persistPalette(
  patch: Partial<Record<PaletteTokenKey, string | null>>,
  flag: PaletteTokenKey | 'preset',
): Promise<void> {
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') { toast.error('No active club.'); return }
  for (const [k, v] of Object.entries(patch)) {
    if (typeof v === 'string' && !HEX_RE.test(v)) {
      toast.error(`${k}: must be a 6-digit hex.`)
      return
    }
  }
  brandPaletteSaving.value = flag
  try {
    const res = await clubs.updateBrandAssets(clubId, { brand_palette: patch })
    clubStore.setBrandAssets({
      logoUrl: res.logo_url,
      faviconUrl: res.favicon_url,
      imageStyle: res.image_style,
      brandPrimary: res.brand_primary ?? null,
      brandAccent: res.brand_accent ?? null,
      brandPalette: res.brand_palette ?? null,
    })
    const live = res.brand_palette ?? {}
    for (const t of PALETTE_TOKENS) {
      const val = (live as Record<string, string | null | undefined>)[t.key]
      brandPalette.value[t.key] = typeof val === 'string' ? val : t.defaultHex
      brandPaletteOverridden.value[t.key] = typeof val === 'string'
    }
    toast.success('Palette updated.')
  } catch (err) {
    toast.error(err instanceof ApiError ? err.message : 'Could not save palette.')
  } finally {
    brandPaletteSaving.value = null
  }
}

function onPaletteTokenChange(key: PaletteTokenKey, hex: string): void {
  void persistPalette({ [key]: hex.toUpperCase() }, key)
}
function resetPaletteToken(key: PaletteTokenKey): void {
  void persistPalette({ [key]: null }, key)
}
function applyPresetPalette(preset: PaletteSwatch): void {
  void persistPalette({ ...preset.values }, 'preset')
}
function resetAllPalette(): void {
  void persistPalette(
    { ground: null, surface: null, ink: null, hairline: null, fog: null },
    'preset',
  )
}

const activePresetName = computed(() => {
  for (const p of PALETTE_PRESETS) {
    if (
      p.values.ground   === brandPalette.value.ground &&
      p.values.surface  === brandPalette.value.surface &&
      p.values.ink      === brandPalette.value.ink &&
      p.values.hairline === brandPalette.value.hairline &&
      p.values.fog      === brandPalette.value.fog
    ) return p.name
  }
  return null
})

// Keep palette refs in sync with the store on hydrateFull.
watch(
  () => clubStore.current?.brandPalette,
  (p) => {
    if (brandPaletteSaving.value) return
    for (const t of PALETTE_TOKENS) {
      const val = (p ?? {})[t.key as keyof typeof p]
      brandPalette.value[t.key] = typeof val === 'string' ? val : t.defaultHex
      brandPaletteOverridden.value[t.key] = typeof val === 'string'
    }
  },
)

async function persistBrandAsset(field: 'logo_url' | 'favicon_url', value: string) {
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') {
    toast.error('No active club — refresh and try again.')
    return
  }
  const payload = { [field]: value || null } as Record<'logo_url' | 'favicon_url', string | null>
  try {
    const res = await clubs.updateBrandAssets(clubId, payload)
    clubStore.setBrandAssets({
      logoUrl: res.logo_url,
      faviconUrl: res.favicon_url,
      imageStyle: res.image_style,
      brandPrimary: res.brand_primary ?? null,
      brandAccent: res.brand_accent ?? null,
    })
    toast.success(value ? `${field === 'logo_url' ? 'Logo' : 'Favicon'} saved.` : `${field === 'logo_url' ? 'Logo' : 'Favicon'} removed.`)
  } catch (err) {
    const msg = err instanceof ApiError ? err.message : `Could not save ${field.replace('_', ' ')}`
    toast.error(msg || 'Could not save')
  }
}

// ── Image style (brief 79) ────────────────────────────────────────
// One treatment per club, applied site-wide via <body data-image-style>.
// Defaults to 'soft' until the backend echoes a stored value.
type ImageStyleOption = 'soft' | 'studio' | 'archive'
const imageStyleOptions: Array<{ value: ImageStyleOption; label: string; sub: string }> = [
  { value: 'soft',    label: 'Soft',    sub: 'Warm and rounded — forgiving on phone photos.' },
  { value: 'studio',  label: 'Studio',  sub: 'Crisp, punchy, editorial — glossy brochure look.' },
  { value: 'archive', label: 'Archive', sub: 'Monochrome with a brand tint — unifies mixed sources.' },
]

// ── Brief 154 — Theme personality tokens (live) ─────────────────
// Backing state is the club's `clubTheme.type_personality` and
// `clubTheme.structure` sub-objects (brief 154). Tile pickers read
// computed; clicks PATCH via persistTheme which shallow-merges and
// echoes the server response back into the store.
type TypeScaleOption = 'compact' | 'standard' | 'display'
type HeadingCaseOption = 'sentence' | 'upper'
type SectionDensityOption = 'tight' | 'standard' | 'airy'
type CardDirectionOption = 'column' | 'row'

const typeScale = computed<TypeScaleOption>(() => {
  const v = clubStore.current?.clubTheme?.type_personality?.scale
  return (v === 'compact' || v === 'standard' || v === 'display') ? v : 'standard'
})
const headingCase = computed<HeadingCaseOption>(() => {
  const v = clubStore.current?.clubTheme?.type_personality?.case
  return (v === 'sentence' || v === 'upper') ? v : 'sentence'
})
const sectionDensity = computed<SectionDensityOption>(() => {
  const v = clubStore.current?.clubTheme?.structure?.density
  return (v === 'tight' || v === 'standard' || v === 'airy') ? v : 'standard'
})
const cardDirection = computed<CardDirectionOption>(() => {
  const v = clubStore.current?.clubTheme?.structure?.card_direction
  return (v === 'column' || v === 'row') ? v : 'column'
})

function onTypeScale(next: TypeScaleOption) {
  if (next === typeScale.value || themeSaving.value) return
  void persistTheme(
    { type_personality: { scale: next } as never },
    'personality',
  )
}
function onHeadingCase(next: HeadingCaseOption) {
  if (next === headingCase.value || themeSaving.value) return
  void persistTheme(
    { type_personality: { case: next } as never },
    'personality',
  )
}
function onSectionDensity(next: SectionDensityOption) {
  if (next === sectionDensity.value || themeSaving.value) return
  void persistTheme(
    { structure: { density: next } as never },
    'structure',
  )
}
function onCardDirection(next: CardDirectionOption) {
  if (next === cardDirection.value || themeSaving.value) return
  void persistTheme(
    { structure: { card_direction: next } as never },
    'structure',
  )
}

const typeScaleOptions: Array<{ value: TypeScaleOption; label: string; sub: string }> = [
  { value: 'compact',  label: 'Compact',  sub: 'Dense headings and body — more content per screen.' },
  { value: 'standard', label: 'Standard', sub: 'Balanced sizes — safe default for most clubs.' },
  { value: 'display',  label: 'Display',  sub: 'Big, confident headings — magazine feel.' },
]
const headingCaseOptions: Array<{ value: HeadingCaseOption; label: string; sub: string }> = [
  { value: 'sentence', label: 'Sentence case', sub: 'Normal capitalisation — approachable, modern.' },
  { value: 'upper',    label: 'All caps',      sub: 'Display headings UPPERCASE — editorial, bold.' },
]
const sectionDensityOptions: Array<{ value: SectionDensityOption; label: string; sub: string }> = [
  { value: 'tight',    label: 'Tight',    sub: 'Sections sit close together — information-dense.' },
  { value: 'standard', label: 'Standard', sub: 'Balanced breathing room between sections.' },
  { value: 'airy',     label: 'Airy',     sub: 'Generous spacing — calm, premium pacing.' },
]
const cardDirectionOptions: Array<{ value: CardDirectionOption; label: string; sub: string }> = [
  { value: 'column', label: 'Stacked',    sub: 'Image above text — classic card layout.' },
  { value: 'row',    label: 'Horizontal', sub: 'Image beside text — editorial list style.' },
]

// ── Brief 154 — Custom saved themes (live) ──────────────────────
// `clubTheme.customThemes` is a full array on the club record (brief
// 154 §2). Save = full-array replace via PATCH; delete = same (minus
// one entry). Toast + optimistic update + rollback via the same
// pattern as persistTheme.
const savedCustomThemes = computed<CustomTheme[]>(
  () => clubStore.current?.customThemes ?? [],
)
const customThemeName = ref('')
const customThemeSaving = ref(false)

/** For a saved custom theme, resolve one role token's final colour by
 *  layering: preset fallback → overrides. Mirrors the render-time
 *  cascade so the swatch dots in the preset grid match what the admin
 *  will actually see when they pick the theme. */
function resolveCustomSwatch(
  t: CustomTheme,
  key: 'surfacePage' | 'surfaceRaised' | 'surfaceInk' | 'accent',
): string {
  const preset = getThemePreset(t.tokens.preset ?? null)
  const override = t.tokens.overrides?.[key]
  return (typeof override === 'string' && override.length > 0)
    ? override
    : preset.tokens[key]
}

async function saveCustomTheme() {
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') { toast.error('No active club.'); return }
  const name = customThemeName.value.trim()
  if (!name || customThemeSaving.value) return
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')
  if (!slug) {
    toast.error('Pick a name with at least one letter or number.')
    return
  }
  // Guard against collisions with Torny presets (FE owns both lists;
  // backend doesn't cross-check, so collisions here would mean the
  // custom theme shadows the Torny preset).
  const tornyPresetSlugs = THEME_PRESETS.map((p) => p.slug)
  if (tornyPresetSlugs.includes(slug)) {
    toast.error(`"${name}" would shadow a built-in theme — pick a different name.`)
    return
  }
  // Guard against duplicate custom slugs on the same club.
  if (savedCustomThemes.value.some((t) => t.slug === slug)) {
    toast.error(`A theme called "${name}" is already saved.`)
    return
  }

  // Snapshot the FLATTENED current theme as the saved bundle. If the
  // admin saves a custom while another custom is active (chain of 2+),
  // storing the current preset slug raw would leave the new entry
  // pointing at another custom. Rendering would then try to resolve a
  // chain, which is why early saves came out blue. Flatten to a Torny
  // preset + merged overrides so the new entry is always self-contained.
  const curr = clubStore.current?.clubTheme ?? null
  const customs = clubStore.current?.customThemes ?? []
  const liveOverrides: Record<string, string | null | undefined> = curr?.overrides ? { ...curr.overrides } : {}
  const { basePresetSlug, mergedOverrides } = flattenThemeChain(
    curr?.preset ?? null,
    liveOverrides,
    customs,
  )
  const tokens: ClubTheme = {
    preset: basePresetSlug,
    overrides: Object.keys(mergedOverrides).length > 0 ? mergedOverrides : null,
    type_personality: curr?.type_personality ? { ...curr.type_personality } : null,
    structure: curr?.structure ? { ...curr.structure } : null,
  }
  const nextList: CustomTheme[] = [
    ...savedCustomThemes.value,
    { slug, name, tokens, created_at: new Date().toISOString() },
  ]

  customThemeSaving.value = true
  const priorList = clubStore.current?.customThemes ?? null
  // Optimistic — show the new chip immediately.
  clubStore.setBrandAssets({ customThemes: nextList })
  customThemeName.value = ''
  try {
    const res = await clubs.updateBrandAssets(clubId, { custom_themes: nextList })
    clubStore.setBrandAssets({ customThemes: res.custom_themes ?? [] })
    toast.success(`Saved theme “${name}”.`)
  } catch (err) {
    clubStore.setBrandAssets({ customThemes: priorList })
    toast.error(err instanceof ApiError ? err.message : 'Could not save theme.')
  } finally {
    customThemeSaving.value = false
  }
}

async function deleteCustomTheme(slug: string) {
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') { toast.error('No active club.'); return }
  const nextList = savedCustomThemes.value.filter((t) => t.slug !== slug)
  const priorList = clubStore.current?.customThemes ?? null
  // Optimistic — chip disappears immediately.
  clubStore.setBrandAssets({ customThemes: nextList })
  try {
    const res = await clubs.updateBrandAssets(clubId, { custom_themes: nextList })
    clubStore.setBrandAssets({ customThemes: res.custom_themes ?? [] })
  } catch (err) {
    clubStore.setBrandAssets({ customThemes: priorList })
    toast.error(err instanceof ApiError ? err.message : 'Could not delete theme.')
  }
}
const imageStyle = computed<ImageStyleOption>(() => clubStore.current?.imageStyle ?? 'soft')
const imageStyleSaving = ref(false)

async function onImageStyle(next: ImageStyleOption) {
  if (next === imageStyle.value || imageStyleSaving.value) return
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') {
    toast.error('No active club — refresh and try again.')
    return
  }
  const prev = imageStyle.value
  // Optimistic — surface flips immediately.
  clubStore.setBrandAssets({ imageStyle: next })
  imageStyleSaving.value = true
  try {
    const res = await clubs.updateBrandAssets(clubId, { image_style: next })
    clubStore.setBrandAssets({
      logoUrl: res.logo_url,
      faviconUrl: res.favicon_url,
      imageStyle: res.image_style ?? next,
      brandPrimary: res.brand_primary ?? null,
      brandAccent: res.brand_accent ?? null,
    })
    toast.success(`Image style set to ${next.charAt(0).toUpperCase()}${next.slice(1)}.`)
  } catch (err) {
    clubStore.setBrandAssets({ imageStyle: prev })
    const msg = err instanceof ApiError ? err.message : 'Could not save image style'
    toast.error(msg || 'Could not save')
  } finally {
    imageStyleSaving.value = false
  }
}

// ── Brief 80 persistence handlers ─────────────────────────────────
async function onHeaderDisplay(next: HeaderDisplayOption) {
  if (next === headerDisplay.value || headerDisplaySaving.value) return
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') {
    toast.error('No active club — refresh and try again.')
    return
  }
  const prev = headerDisplay.value
  headerDisplay.value = next
  headerDisplaySaving.value = true
  try {
    const res = await navigationApi.updateForClub(clubId, { headerDisplay: next })
    clubStore.setNavigation({
      header: res.header ?? DEFAULT_HEADER,
      footer: res.footer ?? DEFAULT_FOOTER,
      headerSticky: res.headerSticky,
      logoInHeader: res.logoInHeader,
      headerName: res.headerName ?? null,
      headerDisplay: res.headerDisplay ?? next,
    })
    logoInHeader.value = res.logoInHeader
    toast.success('Header display updated.')
  } catch (err) {
    headerDisplay.value = prev
    const msg = err instanceof ApiError ? err.message : 'Could not update header display.'
    toast.error(msg)
  } finally {
    headerDisplaySaving.value = false
  }
}

async function saveHeaderName() {
  if (!headerNameDirty.value || headerNameSaving.value) return
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') {
    toast.error('No active club — refresh and try again.')
    return
  }
  const trimmed = headerName.value.trim()
  const desired: string | null = trimmed.length === 0 ? null : trimmed
  headerNameSaving.value = true
  try {
    const res = await navigationApi.updateForClub(clubId, { headerName: desired })
    const persistedName: string | null = res.headerName ?? null
    clubStore.setNavigation({
      header: res.header ?? DEFAULT_HEADER,
      footer: res.footer ?? DEFAULT_FOOTER,
      headerSticky: res.headerSticky,
      logoInHeader: res.logoInHeader,
      headerName: persistedName,
      headerDisplay: res.headerDisplay ?? headerDisplay.value,
    })
    headerName.value = persistedName ?? ''
    headerNameInitial.value = persistedName ?? ''
    toast.success(desired ? 'Header name saved.' : 'Using the club name.')
  } catch (err) {
    const msg = err instanceof ApiError ? err.message : 'Could not save header name.'
    toast.error(msg)
  } finally {
    headerNameSaving.value = false
  }
}

const seo = ref({
  metaTitle: 'Kelburn Bowling Club — Wellington',
  metaDescription: 'A friendly lawn bowls club in the heart of Wellington. Est. 1908. Join us for roll-ups, pennant, and socials.',
  ogImage: 'og-hero.jpg',
  robotsAllowed: true,
})

// Platform defaults used when the club hasn't stored anything yet. Mirrors
// the shape brief 25 will return once the backend endpoint ships.
const DEFAULT_HEADER: NavItem[] = [
  { label: 'Home', href: '/' },
  { label: 'About', href: '/about' },
  { label: 'Events', href: '/events' },
  { label: 'Honour board', href: '/honour-board' },
  { label: 'Membership', href: '/membership' },
  { label: 'Contact', href: '/contact' },
]
const DEFAULT_FOOTER: NavItem[] = [
  { label: 'Privacy', href: '/privacy' },
  { label: 'Terms', href: '/terms' },
  { label: 'Cookies', href: '/cookies' },
]

// Working copies. Populated from the store on mount + whenever it changes.
const navHeader = ref<NavItem[]>(cloneNav(clubStore.current?.navigation?.header ?? DEFAULT_HEADER))
const navFooter = ref<NavItem[]>(cloneNav(clubStore.current?.navigation?.footer ?? DEFAULT_FOOTER))
const headerSticky = ref<boolean>(Boolean(clubStore.current?.navigation?.headerSticky))
/** Logo-in-header toggle — persists through the same navigation PATCH
 *  as headerSticky (brief 62). Saved immediately on toggle, no "Save"
 *  button required, so admins get instant feedback. */
const logoInHeader = ref<boolean>(Boolean(clubStore.current?.navigation?.logoInHeader))

// ── Brief 80 — header display mode + custom name ────────────────
// Three-state display (logo / name / both) supersedes the old boolean.
// `headerName` is a nullable override of `club.name` in the header.
type HeaderDisplayOption = 'logo' | 'name' | 'both'
function initialHeaderDisplay(): HeaderDisplayOption {
  const nav = clubStore.current?.navigation
  if (nav?.headerDisplay === 'logo' || nav?.headerDisplay === 'name' || nav?.headerDisplay === 'both') {
    return nav.headerDisplay
  }
  return nav?.logoInHeader ? 'logo' : 'name'
}
const headerDisplay = ref<HeaderDisplayOption>(initialHeaderDisplay())
const headerDisplayOptions: Array<{ value: HeaderDisplayOption; label: string; sub: string }> = [
  { value: 'name', label: 'Name only',    sub: 'The club name in text. Works even without a logo uploaded.' },
  { value: 'logo', label: 'Logo only',    sub: 'Just the uploaded logo image. Needs a logo on file.' },
  { value: 'both', label: 'Logo + name',  sub: 'Logo mark next to the name — a classic header lockup.' },
]
const headerDisplaySaving = ref(false)
const headerName = ref<string>(clubStore.current?.navigation?.headerName ?? '')
const headerNameInitial = ref<string>(clubStore.current?.navigation?.headerName ?? '')
const headerNameSaving = ref(false)
const headerNameDirty = computed(() => headerName.value.trim() !== headerNameInitial.value.trim())

const navDirty = ref(false)
const navSaving = ref(false)

function cloneNav(items: NavItem[]): NavItem[] {
  return items.map((it) => ({
    label: it.label,
    ...(it.href !== undefined ? { href: it.href } : {}),
    ...(it.external !== undefined ? { external: it.external } : {}),
    ...(it.children ? { children: it.children.map((c) => ({ ...c })) } : {}),
  }))
}

watch(
  () => clubStore.current?.navigation,
  (nav) => {
    if (navDirty.value) return  // don't clobber a mid-edit user
    navHeader.value = cloneNav(nav?.header ?? DEFAULT_HEADER)
    navFooter.value = cloneNav(nav?.footer ?? DEFAULT_FOOTER)
    headerSticky.value = Boolean(nav?.headerSticky)
    logoInHeader.value = Boolean(nav?.logoInHeader)
    // Re-sync brief 80 fields when the server echoes new values.
    headerDisplay.value = initialHeaderDisplay()
    headerName.value = nav?.headerName ?? ''
    headerNameInitial.value = nav?.headerName ?? ''
  },
  { deep: true },
)

function markDirty() {
  navDirty.value = true
}

function moveItem(list: NavItem[], idx: number, dir: -1 | 1) {
  const target = idx + dir
  if (target < 0 || target >= list.length) return
  const [item] = list.splice(idx, 1) as [NavItem]
  list.splice(target, 0, item)
  markDirty()
}
function removeItem(list: NavItem[], idx: number) {
  list.splice(idx, 1)
  markDirty()
}
function addTopLevel(list: NavItem[]) {
  list.push({ label: 'New link', href: '/' })
  markDirty()
}
function addChild(item: NavItem) {
  if (!item.children) item.children = []
  item.children.push({ label: 'New sub-link', href: '/' })
  markDirty()
}
function removeChild(item: NavItem, idx: number) {
  if (!item.children) return
  item.children.splice(idx, 1)
  if (item.children.length === 0) delete item.children
  markDirty()
}
function moveChild(item: NavItem, idx: number, dir: -1 | 1) {
  if (!item.children) return
  moveItem(item.children, idx, dir)
}

async function saveNavigation() {
  const clubId = clubStore.current?.id
  if (typeof clubId !== 'number') {
    toast.error('No active club — refresh and try again.')
    return
  }
  navSaving.value = true
  const payload = {
    header: cloneNav(navHeader.value),
    footer: cloneNav(navFooter.value),
    headerSticky: headerSticky.value,
    logoInHeader: logoInHeader.value,
  }
  try {
    const res = await navigationApi.updateForClub(clubId, payload)
    clubStore.setNavigation({
      header: res.header ?? DEFAULT_HEADER,
      footer: res.footer ?? DEFAULT_FOOTER,
      headerSticky: res.headerSticky,
      logoInHeader: res.logoInHeader,
    })
    navDirty.value = false
    toast.success('Navigation saved.')
  } catch (err) {
    const msg = err instanceof ApiError ? err.message : 'Could not save navigation'
    toast.error(msg || 'Could not save navigation')
  } finally {
    navSaving.value = false
  }
}
function resetNavigation() {
  navHeader.value = cloneNav(clubStore.current?.navigation?.header ?? DEFAULT_HEADER)
  navFooter.value = cloneNav(clubStore.current?.navigation?.footer ?? DEFAULT_FOOTER)
  headerSticky.value = Boolean(clubStore.current?.navigation?.headerSticky)
  navDirty.value = false
}

function toggleHeaderSticky() {
  headerSticky.value = !headerSticky.value
  markDirty()
}

// ── Analytics (brief 100) ─────────────────────────────────────
//
// GA4 + GTM + consent-banner config. Hydrated from GET /analytics on
// mount and on club switch; PATCHed on blur for each id (regex is
// strict, so autosaving per-keystroke would flash 422s during typing).
// Cookie-banner toggle PATCHes immediately (boolean, no validation
// surface to get wrong).

interface AnalyticsState {
  gaId: string
  gtmId: string
  cookieBanner: boolean
}

const analytics = ref<AnalyticsState>({
  gaId: '',
  gtmId: '',
  cookieBanner: false,
})

/** Server-side committed values — used to tell whether a blur PATCH is
 *  actually a change (don't re-PATCH identical strings on focus-out). */
const analyticsCommitted = ref<AnalyticsState>({
  gaId: '',
  gtmId: '',
  cookieBanner: false,
})

/** Field-level validation errors surfaced inline. `null` means the
 *  field is clean; a string is the one-liner shown under the input. */
const analyticsErrors = ref<{ ga4: string | null; gtm: string | null; banner: string | null }>({
  ga4: null,
  gtm: null,
  banner: null,
})

const analyticsSaving = ref<{ ga4: boolean; gtm: boolean; banner: boolean }>({
  ga4: false,
  gtm: false,
  banner: false,
})

function applyAnalyticsFromServer(res: AnalyticsSettings) {
  const next: AnalyticsState = {
    gaId: res.ga4_measurement_id ?? '',
    gtmId: res.gtm_container_id ?? '',
    cookieBanner: res.cookie_banner,
  }
  analytics.value = next
  analyticsCommitted.value = { ...next }
  analyticsErrors.value = { ga4: null, gtm: null, banner: null }
}

async function loadAnalytics() {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number') return
  try {
    const res = await clubs.getAnalytics(cid)
    applyAnalyticsFromServer(res)
  } catch (err) {
    // Backend brief 100 ships separately from this FE wiring — a 404
    // here means the endpoint hasn't gone live yet. Keep the UI usable
    // (local-only state) and log quietly so we don't scare owners.
    if (err instanceof ApiError && (err.status === 404 || err.status === 501)) return
    toast.error(err instanceof Error ? err.message : 'Could not load analytics.')
  }
}

function analyticsErrorCopy(code: AnalyticsErrorCode | string): string {
  switch (code) {
    case 'ga4_invalid':            return 'Must look like G-ABC123XYZ4 (G- + 8–10 upper-case letters or digits).'
    case 'gtm_invalid':            return 'Must look like GTM-ABC1234 (GTM- + 7–8 upper-case letters or digits).'
    case 'cookie_banner_invalid':  return 'Cookie-banner toggle got a bad value — refresh and try again.'
    case 'forbidden':              return 'You don\'t have access to this club\'s settings.'
    case 'forbidden_permission':   return 'You need the "settings:integrations" permission to change analytics.'
    case 'not_found':              return 'This club no longer exists on the backend.'
    case 'account_suspended':      return 'This club is suspended — settings can\'t be changed right now.'
    case 'bad_json':               return 'Could not save that change — try again.'
    default:                       return 'Could not save that change.'
  }
}

/** Commit one field to the server. Trims + treats "" as "clear" (null).
 *  No-op if the committed value already matches the new one. */
async function saveAnalyticsField(field: 'ga4Id' | 'gtmId' | 'cookieBanner') {
  const cid = clubStore.current?.id
  if (typeof cid !== 'number') return

  if (field === 'cookieBanner') {
    if (analytics.value.cookieBanner === analyticsCommitted.value.cookieBanner) return
    analyticsSaving.value.banner = true
    analyticsErrors.value.banner = null
    try {
      const res = await clubs.patchAnalytics(cid, { cookie_banner: analytics.value.cookieBanner })
      applyAnalyticsFromServer(res)
      toast.success(res.cookie_banner ? 'Cookie banner turned on.' : 'Cookie banner turned off.')
    } catch (err) {
      // Revert the toggle so the UI matches what's actually on the server.
      analytics.value.cookieBanner = analyticsCommitted.value.cookieBanner
      if (err instanceof ApiError) analyticsErrors.value.banner = analyticsErrorCopy(err.code ?? '')
      else analyticsErrors.value.banner = 'Could not save that change.'
    } finally {
      analyticsSaving.value.banner = false
    }
    return
  }

  const key = field === 'ga4Id' ? 'gaId' : 'gtmId'
  const raw = analytics.value[key].trim()
  const committedKey = analyticsCommitted.value[key]
  if (raw === committedKey) return

  const patch = field === 'ga4Id'
    ? { ga4_measurement_id: raw.length === 0 ? null : raw }
    : { gtm_container_id: raw.length === 0 ? null : raw }

  const errorField = field === 'ga4Id' ? 'ga4' : 'gtm'
  analyticsSaving.value[errorField] = true
  analyticsErrors.value[errorField] = null

  try {
    const res = await clubs.patchAnalytics(cid, patch)
    applyAnalyticsFromServer(res)
    const isGa4 = field === 'ga4Id'
    if (raw.length === 0) {
      toast.success(isGa4 ? 'GA4 tracking turned off.' : 'GTM container removed.')
    } else {
      toast.success(isGa4 ? 'GA4 Measurement ID saved.' : 'GTM Container ID saved.')
    }
  } catch (err) {
    if (err instanceof ApiError) {
      analyticsErrors.value[errorField] = analyticsErrorCopy(err.code ?? '')
    } else {
      analyticsErrors.value[errorField] = 'Could not save that change.'
    }
  } finally {
    analyticsSaving.value[errorField] = false
  }
}

watch(() => clubStore.current?.id, (id) => {
  if (typeof id === 'number') void loadAnalytics()
}, { immediate: true })

function copyToClipboard(value: string) {
  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    void navigator.clipboard.writeText(value).catch(() => { /* noop */ })
  }
  toast.success('Copied to clipboard.')
}
function replaceUpload(what: string) {
  toast.info(`File picker for ${what} opens next session.`)
}

// ── Torny-hosted subdomain editor (brief 98) ─────────────────
// The "Fallback" card lets the owner change the club's <slug>.torny.pro
// subdomain. Debounced availability check on each keystroke; explicit
// save behind a confirm modal that spells out the breakage.

const { isOwner } = usePermissions()
const onboarding = useOnboardingStore()

/** Current subdomain from the club store. Preview / sitePreviewUrl
 *  uses this same value, so updating the store after a successful
 *  PATCH keeps the Preview button in sync without a page refresh.
 *  Brief 110 — prefer `subdomain` (tenant-routing key) over `slug`
 *  (venue-lookup key); falls back to `slug` for older payloads that
 *  predate the resolve-handler fix. */
const currentSubdomain = computed<string>(() => clubStore.current?.subdomain ?? clubStore.current?.slug ?? '')
const currentHost = computed<string>(() =>
  currentSubdomain.value ? `${currentSubdomain.value}.torny.pro` : '',
)

const editingSubdomain = ref(false)
const subdomainDraft = ref('')
const subdomainSaving = ref(false)
const subdomainConfirmOpen = ref(false)
const subdomainError = ref<string | null>(null)

// ── Generic confirm modal ─────────────────────────────────────
// On-brand replacement for window.confirm(). Promise-based so the
// legacy `if (!await askConfirm(...)) return` control flow at call
// sites stays a one-line change. Modelled on TeamAccessCard's
// askConfirm; reuses this file's own `ws-modal-btn` styles so the
// buttons match the change-subdomain modal nearby.
type ConfirmVariant = 'primary' | 'danger'
const confirmState = reactive({
  open: false,
  eyebrow: 'Website',
  title: '',
  message: '',
  confirmLabel: 'Confirm',
  cancelLabel: 'Cancel',
  variant: 'primary' as ConfirmVariant,
})
let confirmResolve: ((value: boolean) => void) | null = null
function askConfirm(opts: {
  title: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  variant?: ConfirmVariant
  eyebrow?: string
}): Promise<boolean> {
  confirmState.open = true
  confirmState.eyebrow = opts.eyebrow ?? 'Website'
  confirmState.title = opts.title
  confirmState.message = opts.message
  confirmState.confirmLabel = opts.confirmLabel ?? 'Confirm'
  confirmState.cancelLabel = opts.cancelLabel ?? 'Cancel'
  confirmState.variant = opts.variant ?? 'primary'
  return new Promise<boolean>((resolve) => { confirmResolve = resolve })
}
function resolveConfirm(ok: boolean) {
  confirmState.open = false
  const r = confirmResolve
  confirmResolve = null
  r?.(ok)
}

type CheckState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'available' }
  | { kind: 'invalid' }
  | { kind: 'reserved' }
  | { kind: 'taken' }
  | { kind: 'transport-error' }
const subdomainCheck = ref<CheckState>({ kind: 'idle' })

let checkDebounceTimer: ReturnType<typeof setTimeout> | null = null
let checkController: AbortController | null = null

function openSubdomainEditor() {
  if (!isOwner.value) return
  subdomainDraft.value = currentSubdomain.value
  subdomainError.value = null
  subdomainCheck.value = { kind: 'idle' }
  editingSubdomain.value = true
}

function cancelSubdomainEditor() {
  editingSubdomain.value = false
  if (checkDebounceTimer) clearTimeout(checkDebounceTimer)
  checkController?.abort()
}

function onSubdomainInput(e: Event) {
  const raw = (e.target as HTMLInputElement).value
  // Normalise as the user types — matches the backend validator's charset
  // so the live check reflects what would be sent.
  const normalised = raw.toLowerCase().replace(/[^a-z0-9-]/g, '')
  subdomainDraft.value = normalised
  subdomainError.value = null

  // Same value as the current → nothing to check, Save stays disabled.
  if (normalised === currentSubdomain.value) {
    subdomainCheck.value = { kind: 'idle' }
    return
  }

  // Cheap local short-circuit on obvious invalids so the UI doesn't flash
  // "checking…" on a one-character draft.
  if (normalised.length < 3 || normalised.length > 30 || normalised.startsWith('-') || normalised.endsWith('-')) {
    subdomainCheck.value = { kind: 'invalid' }
    return
  }

  subdomainCheck.value = { kind: 'checking' }
  if (checkDebounceTimer) clearTimeout(checkDebounceTimer)
  checkDebounceTimer = setTimeout(() => {
    void runAvailabilityCheck(normalised)
  }, 300)
}

async function runAvailabilityCheck(value: string) {
  checkController?.abort()
  checkController = new AbortController()
  try {
    const res: SubdomainCheckResult = await clubOnboarding.checkSubdomain(value, { signal: checkController.signal })
    // Draft moved on while we were waiting — ignore this response.
    if (value !== subdomainDraft.value) return
    if (res.available) {
      subdomainCheck.value = { kind: 'available' }
    } else {
      subdomainCheck.value = { kind: res.reason }
    }
  } catch (err) {
    if ((err as { name?: string }).name === 'AbortError') return
    subdomainCheck.value = { kind: 'transport-error' }
  }
}

const subdomainCanSave = computed(() =>
  subdomainCheck.value.kind === 'available'
  && subdomainDraft.value !== currentSubdomain.value
  && !subdomainSaving.value,
)

/** Message rendered under the input alongside a status dot. */
const subdomainStatusText = computed(() => {
  switch (subdomainCheck.value.kind) {
    case 'checking': return 'Checking…'
    case 'available': return 'Available'
    case 'invalid': return 'Must be 3–30 chars, lowercase letters, numbers, hyphens'
    case 'reserved': return 'That subdomain is reserved'
    case 'taken': return 'Already in use'
    case 'transport-error': return "Couldn't reach Torny — try again"
    default: return ''
  }
})

function openSubdomainConfirm() {
  if (!subdomainCanSave.value) return
  subdomainError.value = null
  subdomainConfirmOpen.value = true
}

async function commitSubdomainChange() {
  const clubId = clubStore.current?.id
  if (clubId == null || !subdomainCanSave.value) return
  subdomainSaving.value = true
  subdomainError.value = null
  const next = subdomainDraft.value
  try {
    const res = await clubs.changeSubdomain(clubId, next)
    // Keep both stores in sync so every downstream link lights up without a
    // refresh:
    // - clubStore.current.subdomain (brief 110) — read by sitePreviewUrl()
    //   for every preview URL. Also mirror into `slug` for the ~1,457 clubs
    //   whose backend slug is null and whose preview URL still falls back
    //   through slug when subdomain is missing.
    // - onboarding.data.subdomain — read by the Website editor's Preview
    //   button, which prefers this value over the club store (see
    //   WebsiteEditorView.preview()). Stale here would keep the Preview
    //   button pointing at the old host after a change.
    if (clubStore.current) {
      clubStore.setCurrent({ ...clubStore.current, subdomain: res.subdomain, slug: res.subdomain })
    }
    onboarding.data.subdomain = res.subdomain
    toast.success(`Subdomain changed to ${res.primary_host}.`)
    subdomainConfirmOpen.value = false
    editingSubdomain.value = false
  } catch (err) {
    const code = err instanceof ApiError ? (err.code as ChangeSubdomainErrorCode | undefined) : undefined
    if (code === 'subdomain_taken') {
      // Lost the race between check + save — bump back to the editor
      // with the "taken" indicator so the owner can pick another.
      subdomainCheck.value = { kind: 'taken' }
      subdomainConfirmOpen.value = false
    } else {
      subdomainError.value = err instanceof ApiError ? err.message : 'Could not change the subdomain.'
    }
  } finally {
    subdomainSaving.value = false
  }
}

/** Returns the resolver's actual answer whenever we have one, regardless
 *  of whether it matched — so "Found: X" is visible on verified rows too
 *  (confirms the record is pointing at us) and not just on mismatches.
 *  Helper exists because Vue templates can't narrow the discriminated
 *  union cleanly. */
function dnsActual(key: string): string | null {
  const s = dnsChecks.value[key]
  if (!s) return null
  if (s.kind === 'ok' || s.kind === 'mismatch') return s.actual
  return null
}

function dnsCheckKind(key: string): string {
  return dnsChecks.value[key]?.kind ?? 'idle'
}
</script>

<template>
  <div class="ws-panel">
    <!-- Panel-wide loading skeleton. Fires while `clubStore.current` is
         still hydrating from the API — the real section templates then
         take over once we have form data to bind to. Skeleton mirrors
         ~4 settings-card shells (eyebrow + title + body + form rows +
         action area) so the real cards paint into the same box.
         No status pills here — see the ssl_status/health pill rule in
         the file docstring (line ~287): a skeleton pill can't ever
         look like a legitimate "healthy" state. -->
    <template v-if="clubHydrating">
      <div
        v-for="n in 4"
        :key="`ws-skel-${n}`"
        class="ws-card ws-card--skel"
        aria-busy="true"
      >
        <div class="ws-card__head">
          <div style="display: flex; flex-direction: column; gap: 6px; flex: 1; min-width: 0;">
            <Skeleton width="90px" height="10px" />
            <Skeleton :width="`${45 + n * 8}%`" height="22px" />
            <Skeleton width="70%" height="12px" style="margin-top: 4px;" />
          </div>
        </div>
        <div class="ws-card__skel-body">
          <div v-for="r in 3" :key="`ws-skel-${n}-r${r}`" class="ws-card__skel-field">
            <Skeleton :width="`${30 + r * 10}%`" height="11px" />
            <Skeleton width="100%" height="38px" radius="sm" style="margin-top: 6px;" />
          </div>
          <div class="ws-card__skel-actions">
            <Skeleton width="92px" height="34px" radius="sm" />
          </div>
        </div>
      </div>
    </template>

    <!-- Domain -->
    <template v-else-if="props.section === 'domain'">
      <!-- Custom domain — brief 160 live. Admin enters a domain; the
           CRM calls POST /custom-hostnames which registers with
           Cloudflare Pages + provisions SSL + writes clubs_data.custom_hosts.
           The returned dns_instructions block drives the record table so
           the backend stays authoritative on the CNAME target. -->
      <div class="ws-card">
        <div class="ws-card__head">
          <div>
            <div class="ws-card__eyebrow">Custom domain</div>
            <!-- Brief 163 — overall_health rolls four backend checks
                 (DB / Cloudflare SaaS / Cloudflare Pages / live HTTPS
                 probe) into one pill. Hover the (?) for the breakdown. -->
            <h2 v-if="hostnameRow" class="ws-card__title">
              {{ hostnameRow.hostname }}
              <span :class="healthPillClass">{{ healthPillLabel }}</span>
            </h2>
            <h2 v-else class="ws-card__title">No custom domain yet</h2>
            <p class="ws-card__body">
              Point your own domain at this club's Torny site. You keep ownership —
              add one CNAME at your registrar and Torny handles the rest.
            </p>
          </div>
          <button
            v-if="hostnameRow"
            class="ws-btn ws-btn--outline"
            :disabled="customDomainRemoving"
            @click="clearCustomDomain"
          >{{ customDomainRemoving ? 'Removing…' : 'Remove' }}</button>
        </div>

        <!-- Brief 163 — breakdown of the four backend checks + hint banner.
             Only renders for an existing row so the "add a domain" path
             stays clean. -->
        <div v-if="hostnameRow && healthCheckLines.length" class="ws-health">
          <div class="ws-health__label">Setup health</div>
          <ul class="ws-health__list">
            <li
              v-for="l in healthCheckLines"
              :key="l.key"
              class="ws-health__row"
              :class="`ws-health__row--${l.icon}`"
            >
              <span class="ws-health__icon" aria-hidden="true">
                <svg v-if="l.icon === 'ok'" viewBox="0 0 16 16" width="12" height="12" fill="none">
                  <path d="M3 8.5l3.5 3 6.5-7" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
                <svg v-else-if="l.icon === 'fail'" viewBox="0 0 16 16" width="12" height="12" fill="none">
                  <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
                </svg>
                <svg v-else viewBox="0 0 16 16" width="12" height="12" fill="none">
                  <circle cx="8" cy="8" r="6" stroke="currentColor" stroke-width="1.6" stroke-dasharray="2.4 2.4" />
                </svg>
              </span>
              <span class="ws-health__name">{{ l.label }}</span>
              <span class="ws-health__detail">{{ l.detail }}</span>
            </li>
          </ul>

          <!-- Hint banner — server-authoritative remediation copy + an
               optional one-button repair (brief 163 §4.3 / §4.4). -->
          <div v-if="hostnameHint" class="ws-health__hint" :class="`ws-health__hint--${overallHealth}`">
            <div class="ws-health__hint-body">
              <strong v-if="overallHealth === 'degraded'">Your site works, but one piece is failing.</strong>
              <strong v-else-if="hostnameHint.action === 'wait_for_cert'">We're waiting on Cloudflare.</strong>
              <strong v-else-if="hostnameHint.action === 'check_dns'">Check your registrar.</strong>
              <strong v-else-if="hostnameHint.action === 'delete_and_readd'">This row needs re-adding.</strong>
              {{ hostnameHint.message }}
            </div>
            <button
              v-if="repairAvailable"
              type="button"
              class="ws-btn ws-btn--primary"
              :disabled="repairInFlight || repairCooldown > 0"
              @click="repairHostname"
            >
              <template v-if="repairInFlight">Repairing…</template>
              <template v-else-if="repairCooldown > 0">Try again in {{ repairCooldown }}s</template>
              <template v-else>{{ hostnameHint.action_label ?? 'Retry setup' }}</template>
            </button>
          </div>
        </div>

        <div v-if="!hostnameRow" class="ws-domain-input">
          <label class="ws-form-field">
            <span class="ws-form-field__label">Your domain</span>
            <input
              v-model="customDomainInput"
              type="text"
              placeholder="www.yourclub.co.nz"
              autocomplete="off"
              :disabled="customDomainSaving"
              @keyup.enter="saveCustomDomain"
            />
          </label>
          <button
            class="ws-btn ws-btn--primary"
            :disabled="customDomainSaving"
            @click="saveCustomDomain"
          >{{ customDomainSaving ? 'Registering…' : 'Register domain' }}</button>
        </div>

        <div v-if="customDomainError" class="ws-sub-editor__error">{{ customDomainError }}</div>

        <template v-if="hostnameRow && dnsInstructions">
          <ol class="ws-steps">
            <li>
              Sign in to your domain registrar (GoDaddy, Namecheap, Cloudflare, etc.).
            </li>
            <li>
              Add the <strong>CNAME</strong> record below. It points to
              <span class="ws-mono">{{ dnsInstructions.target }}</span>.
              Set the proxy / cloud icon to <strong>DNS only</strong> if your
              provider has one (grey cloud on Cloudflare).
            </li>
            <li>
              Wait a few minutes for DNS to propagate, then click
              <strong>Check DNS</strong>. SSL is issued automatically once
              the record is live.
            </li>
          </ol>

          <!-- DNS settings table (Squarespace-style). Columns: Host |
               Type | Required Data | Current Data. The last column is
               the point of the whole page — it spells out exactly what
               the resolver sees vs what we need. -->
          <table class="ws-dns-table">
            <thead>
              <tr>
                <th>Host</th>
                <th>Type</th>
                <th>Required data</th>
                <th>Current data</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="r in requiredDnsRecords" :key="r.key">
                <td><span class="ws-mono">{{ r.host }}</span></td>
                <td><span class="ws-mono ws-dns-table__type">{{ r.type }}</span></td>
                <td>
                  <div class="ws-dns-table__required">
                    <span class="ws-mono">{{ r.value }}</span>
                    <button class="ws-link" type="button" @click="copyToClipboard(r.value)">Copy</button>
                  </div>
                  <div v-if="r.note" class="ws-dns-table__note">{{ r.note }}</div>
                </td>
                <td :class="`ws-dns-table__current ws-dns-table__current--${dnsCheckKind(r.key)}`">
                  <template v-if="dnsCheckKind(r.key) === 'idle'">
                    <span class="ws-dns-table__muted">Not checked yet</span>
                  </template>
                  <template v-else-if="dnsCheckKind(r.key) === 'checking'">
                    <span class="ws-dns-table__spin" aria-hidden="true" />
                    <span class="ws-dns-table__muted">Checking…</span>
                  </template>
                  <template v-else-if="dnsCheckKind(r.key) === 'ok'">
                    <span class="ws-mono">{{ dnsActual(r.key) }}</span>
                  </template>
                  <template v-else-if="dnsCheckKind(r.key) === 'mismatch'">
                    <span class="ws-mono">{{ dnsActual(r.key) }}</span>
                    <span class="ws-dns-table__hint">Points at the wrong target — update to the value on the left.</span>
                  </template>
                  <template v-else-if="dnsCheckKind(r.key) === 'missing'">
                    Record not found
                  </template>
                  <template v-else>
                    Lookup failed
                  </template>
                </td>
              </tr>
            </tbody>
          </table>

          <!-- Advanced: apex (bare domain) options. Most registrars reject
               CNAME at the apex (RFC 1912) — call out the three practical
               paths rather than silently suggest an unsupported record. -->
          <details class="ws-domain-aside">
            <summary>Using the bare domain (<span class="ws-mono">{{ hostnameRow.hostname.replace(/^www\./, '') }}</span>) instead of www?</summary>
            <ul>
              <li>
                <strong>On Cloudflare DNS:</strong> add a CNAME at
                <span class="ws-mono">@</span> pointing to
                <span class="ws-mono">{{ dnsInstructions.target }}</span>. Cloudflare
                flattens it automatically. Then remove this hostname and re-register the
                bare domain.
              </li>
              <li>
                <strong>On GoDaddy / Namecheap / Google Domains:</strong> use an
                <span class="ws-mono">ALIAS</span> or <span class="ws-mono">ANAME</span>
                record if your provider supports one. Pointed at
                <span class="ws-mono">{{ dnsInstructions.target }}</span>.
              </li>
              <li>
                <strong>Everywhere else:</strong> use your registrar's
                "forwarding" / redirect feature to send
                <span class="ws-mono">{{ hostnameRow.hostname.replace(/^www\./, '') }}</span>
                → <span class="ws-mono">{{ hostnameRow.hostname }}</span>.
                Simplest path and works at every registrar.
              </li>
            </ul>
          </details>

          <div class="ws-domain-foot">
            <button
              class="ws-btn ws-btn--primary"
              type="button"
              :disabled="customDomainVerifying"
              @click="checkAllDns"
            >{{ customDomainVerifying ? 'Checking…' : 'Check DNS' }}</button>
            <p v-if="allDnsOk && hostnameRow.ssl_status === 'issued'" class="ws-domain-foot__hint ws-domain-foot__hint--ok">
              All set — your site is serving at <span class="ws-mono">https://{{ hostnameRow.hostname }}</span>.
            </p>
            <p v-else-if="allDnsOk" class="ws-domain-foot__hint ws-domain-foot__hint--ok">
              DNS looks good. Cloudflare's still issuing the SSL cert — usually under a minute.
            </p>
            <p v-else class="ws-domain-foot__hint">
              DNS can take a few minutes to propagate after you add the record.
            </p>
          </div>
        </template>

        <!-- Live state card — SSL issued and site serving. -->
        <template v-else-if="hostnameRow && hostnameRow.ssl_status === 'issued'">
          <div class="ws-domain-live">
            <div class="ws-domain-live__dot" />
            <div>
              <div class="ws-domain-live__title">Live</div>
              <div class="ws-domain-live__body">Serving at <a class="ws-mono" :href="`https://${hostnameRow.hostname}`" target="_blank" rel="noopener">https://{{ hostnameRow.hostname }}</a> with a valid SSL cert.</div>
            </div>
          </div>
        </template>
      </div>

      <div class="ws-card">
        <!-- Torny-hosted subdomain. Read-only by default; owner can
             expand the inline editor to change it (brief 98). -->
        <div class="ws-card__head">
          <div>
            <div class="ws-card__eyebrow">Fallback</div>
            <p class="ws-card__body">Every club also gets a Torny-hosted address that always works while DNS is settling.</p>
          </div>
          <button
            v-if="isOwner && !editingSubdomain && currentHost"
            class="ws-btn ws-btn--outline"
            @click="openSubdomainEditor"
          >Edit</button>
        </div>

        <div v-if="!editingSubdomain" class="ws-mono-row">
          <span class="ws-mono">{{ currentHost || '—' }}</span>
          <button v-if="currentHost" class="ws-link" @click="copyToClipboard(currentHost)">Copy</button>
        </div>

        <div v-else class="ws-sub-editor">
          <div class="ws-sub-editor__field">
            <div class="ws-sub-editor__input-wrap">
              <input
                class="ws-sub-editor__input"
                type="text"
                :value="subdomainDraft"
                @input="onSubdomainInput"
                placeholder="your-club"
                autofocus
                maxlength="30"
                aria-label="New subdomain"
              />
              <span class="ws-sub-editor__suffix">.torny.pro</span>
            </div>
            <div
              v-if="subdomainCheck.kind !== 'idle'"
              class="ws-sub-editor__status"
              :class="`ws-sub-editor__status--${subdomainCheck.kind === 'available' ? 'ok' : subdomainCheck.kind === 'checking' ? 'muted' : 'bad'}`"
            >
              <span v-if="subdomainCheck.kind === 'checking'" class="ws-sub-editor__spin" aria-hidden="true" />
              <span v-else class="ws-sub-editor__dot" aria-hidden="true" />
              <span>{{ subdomainStatusText }}</span>
            </div>
          </div>
          <div v-if="subdomainError" class="ws-sub-editor__error">{{ subdomainError }}</div>
          <div class="ws-sub-editor__actions">
            <button type="button" class="ws-btn ws-btn--outline" @click="cancelSubdomainEditor">Cancel</button>
            <button
              type="button"
              class="ws-btn ws-btn--primary"
              :disabled="!subdomainCanSave"
              @click="openSubdomainConfirm"
            >Save</button>
          </div>
        </div>
      </div>

    </template>

    <!-- Brand -->
    <template v-else-if="props.section === 'brand'">
      <div class="ws-card">
        <div class="ws-card__eyebrow">Logo &amp; favicon</div>
        <div class="ws-brand-assets">
          <div class="ws-brand-asset">
            <ImagePicker
              v-model="brandLogoUrl"
              content-type="avatar"
              aspect="1 / 1"
              label="Logo"
              hint="Square, PNG or SVG. Shows in the header, footer, and open-graph share card."
            />
          </div>
          <div class="ws-brand-asset">
            <ImagePicker
              v-model="brandFaviconUrl"
              content-type="avatar"
              aspect="1 / 1"
              label="Favicon"
              hint="32×32 PNG. Shows in the browser tab."
              :max-size-mb="1"
            />
          </div>
        </div>
      </div>
      <!-- Header display + custom header name — brief 80. Lives next to the
           logo/favicon because it's a brand-identity choice. -->
      <div class="ws-card">
        <div class="ws-card__eyebrow">Header display</div>
        <p class="ws-image-style__lede">
          What shows in the public site header — just the logo, just the club name, or both side-by-side.
          Logo-only modes need a logo uploaded above.
        </p>
        <div class="ws-image-style__grid">
          <button
            v-for="option in headerDisplayOptions"
            :key="option.value"
            type="button"
            class="ws-image-style__card ws-header-display__card"
            :class="{ 'is-active': headerDisplay === option.value }"
            :disabled="headerDisplaySaving || (option.value !== 'name' && !brandLogoUrl)"
            :title="option.value !== 'name' && !brandLogoUrl ? 'Upload a logo above to use this' : undefined"
            @click="onHeaderDisplay(option.value)"
          >
            <div class="ws-header-display__preview" :data-display="option.value">
              <div v-if="option.value !== 'name'" class="ws-header-display__logo">
                <img v-if="brandLogoUrl" :src="brandLogoUrl" :alt="`${clubStore.current?.name ?? 'Club'} logo`" />
                <span v-else>●</span>
              </div>
              <div v-if="option.value !== 'logo'" class="ws-header-display__name">
                {{ headerName.trim() || clubStore.current?.name || 'Club name' }}
              </div>
            </div>
            <div class="ws-image-style__meta">
              <div class="ws-image-style__name">
                {{ option.label }}
                <span v-if="headerDisplay === option.value" class="ws-image-style__pill">Selected</span>
              </div>
              <div class="ws-image-style__sub">{{ option.sub }}</div>
            </div>
          </button>
        </div>
        <!-- Custom name override. Hidden in logo-only mode since the text wouldn't render anyway. -->
        <div v-if="headerDisplay !== 'logo'" class="ws-header-name">
          <label class="ws-header-name__label" for="ws-header-name">Display name</label>
          <div class="ws-header-name__row">
            <input
              id="ws-header-name"
              v-model="headerName"
              type="text"
              maxlength="80"
              :placeholder="clubStore.current?.name ?? 'Club name'"
              @keyup.enter="saveHeaderName"
            />
            <button
              type="button"
              class="ws-header-name__save"
              :disabled="!headerNameDirty || headerNameSaving"
              @click="saveHeaderName"
            >
              <CrmSpinner v-if="headerNameSaving" size="sm" label="Saving" />
              <span>{{ headerNameSaving ? 'Saving…' : 'Save' }}</span>
            </button>
          </div>
          <div class="ws-header-name__hint">
            Leave blank to use the official club name ({{ clubStore.current?.name ?? '—' }}). Max 80 characters.
          </div>
        </div>
      </div>
    </template>

    <!-- Themes (brief 154) — unified home for colour palette, typography,
         image treatment, and layout personality. Split out of Brand so
         the Brand tab focuses on identity (logo, favicon, header) and
         Themes focuses on the designed look of the site. -->
    <template v-else-if="props.section === 'themes'">
      <!-- Theme (brief 153) — unified replacement for the legacy
           Brand colour + Site palette cards. Pick a preset or
           override individual role tokens; the whole site retints
           via the CSS cascade. -->
      <div class="ws-card">
        <div class="ws-card__eyebrow">Theme</div>
        <p class="ws-image-style__lede">
          Pick a preset — your whole site themes in one click. Every block, every surface, every button. Advanced users can fine-tune individual roles below.
        </p>

        <!-- Preset tiles — Torny presets first, admin-saved customs
             after (brief 154). Each group has its own subheading so
             admins can tell the built-ins apart from themes they saved
             themselves. Clicking a custom activates it the same way a
             Torny preset does. -->
        <div class="ws-theme-group__title">Torny themes</div>
        <div class="ws-theme-presets">
          <button
            v-for="p in THEME_PRESETS"
            :key="p.slug"
            type="button"
            class="ws-theme-preset"
            :class="{ 'ws-theme-preset--active': activeThemePreset?.slug === p.slug && clubStore.current?.clubTheme?.preset === p.slug }"
            :disabled="themeSaving === 'preset'"
            @click="applyPreset(p.slug)"
          >
            <span class="ws-theme-preset__swatches">
              <span :style="{ background: p.tokens.surfacePage }"></span>
              <span :style="{ background: p.tokens.surfaceRaised }"></span>
              <span :style="{ background: p.tokens.surfaceInk }"></span>
              <span :style="{ background: p.tokens.accent }"></span>
            </span>
            <span class="ws-theme-preset__name">{{ p.name }}</span>
          </button>
        </div>
        <template v-if="savedCustomThemes.length > 0">
          <div class="ws-theme-group__title ws-theme-group__title--custom">Your custom themes</div>
          <div class="ws-theme-presets">
            <button
              v-for="t in savedCustomThemes"
              :key="t.slug"
              type="button"
              class="ws-theme-preset ws-theme-preset--custom"
              :class="{ 'ws-theme-preset--active': clubStore.current?.clubTheme?.preset === t.slug }"
              :disabled="themeSaving === 'preset'"
              :title="`Saved ${t.created_at ? new Date(t.created_at).toLocaleDateString() : 'theme'}`"
              @click="applyPreset(t.slug)"
            >
              <span class="ws-theme-preset__swatches">
                <span :style="{ background: resolveCustomSwatch(t, 'surfacePage') }"></span>
                <span :style="{ background: resolveCustomSwatch(t, 'surfaceRaised') }"></span>
                <span :style="{ background: resolveCustomSwatch(t, 'surfaceInk') }"></span>
                <span :style="{ background: resolveCustomSwatch(t, 'accent') }"></span>
              </span>
              <span class="ws-theme-preset__name">{{ t.name }}</span>
            </button>
          </div>
        </template>

        <!-- Live preview: a light + dark panel with a sample button + chip -->
        <div class="ws-theme-preview">
          <div
            class="ws-theme-preview__panel"
            :style="{
              background: resolvedThemeTokens.surfacePage,
              borderColor: resolvedThemeTokens.border,
              color: resolvedThemeTokens.textPrimary,
            }"
          >
            <span class="ws-theme-preview__eyebrow" :style="{ color: resolvedThemeTokens.textMuted }">LIGHT SECTION</span>
            <strong class="ws-theme-preview__title">Headings &amp; body copy.</strong>
            <span class="ws-theme-preview__body" :style="{ color: resolvedThemeTokens.textMuted }">Secondary text in muted tone. Borders separate cards.</span>
            <span class="ws-theme-preview__row">
              <span class="ws-theme-preview__btn" :style="{ background: resolvedThemeTokens.accent, color: resolvedThemeTokens.accentInk }">Primary action</span>
              <span class="ws-theme-preview__chip" :style="{ background: resolvedThemeTokens.surfaceRaised, color: resolvedThemeTokens.textPrimary, borderColor: resolvedThemeTokens.border }">Chip</span>
            </span>
          </div>
          <div
            class="ws-theme-preview__panel"
            :style="{
              background: resolvedThemeTokens.surfaceInk,
              color: resolvedThemeTokens.surfacePage,
            }"
          >
            <span class="ws-theme-preview__eyebrow" :style="{ color: resolvedThemeTokens.surfaceRaised, opacity: 0.6 }">DARK SECTION</span>
            <strong class="ws-theme-preview__title">Dark panel heading.</strong>
            <span class="ws-theme-preview__body" :style="{ color: resolvedThemeTokens.surfaceRaised, opacity: 0.72 }">Dark variants reuse the same accent for buttons + chips.</span>
            <span class="ws-theme-preview__row">
              <span class="ws-theme-preview__btn" :style="{ background: resolvedThemeTokens.accent, color: resolvedThemeTokens.accentInk }">Primary action</span>
              <span class="ws-theme-preview__chip" :style="{ background: 'rgba(255,255,255,0.08)', color: resolvedThemeTokens.surfacePage, borderColor: 'rgba(255,255,255,0.14)' }">Chip</span>
            </span>
          </div>
        </div>

        <!-- Advanced — per-role overrides -->
        <button
          type="button"
          class="ws-theme-advanced-toggle"
          :aria-expanded="themeAdvancedOpen"
          @click="themeAdvancedOpen = !themeAdvancedOpen"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" :style="{ transform: themeAdvancedOpen ? 'rotate(90deg)' : 'rotate(0)', transition: 'transform 0.12s ease' }"><path d="M6 4l4 4-4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
          <span>Fine-tune individual roles</span>
          <span v-if="themeHasOverrides" class="ws-colour__badge">{{ themeOverrideCount }} override{{ themeOverrideCount === 1 ? '' : 's' }}</span>
        </button>
        <div v-if="themeAdvancedOpen" class="ws-theme-tokens">
          <div v-for="t in THEME_ROLE_META" :key="t.key" class="ws-theme-token">
            <input
              type="color"
              :value="resolvedThemeTokens[t.key]"
              :disabled="themeSaving === t.key || themeSaving === 'preset'"
              @change="onThemeTokenChange(t.key, ($event.target as HTMLInputElement).value)"
            />
            <div class="ws-theme-token__body">
              <div class="ws-theme-token__row">
                <span>{{ t.label }}</span>
                <button
                  v-if="(clubStore.current?.clubTheme?.overrides ?? {})[t.key]"
                  type="button"
                  class="ws-colour__reset"
                  :disabled="themeSaving === t.key || themeSaving === 'preset'"
                  @click="resetThemeToken(t.key)"
                >Reset</button>
                <span v-else class="ws-colour__badge">preset</span>
              </div>
              <span class="ws-mono">{{ resolvedThemeTokens[t.key] }}</span>
              <span class="ws-theme-token__hint">{{ t.hint }}</span>
            </div>
          </div>
          <div class="ws-theme-foot">
            <button
              type="button"
              class="ws-palette-reset-all"
              :disabled="themeSaving != null || !themeHasOverrides"
              @click="resetAllTheme"
            >Reset all overrides to preset</button>
          </div>
        </div>
      </div>

      <!-- Hidden under advanced: the legacy Site palette card stays off
           the UI since the Theme card covers the same ground. Legacy
           brandPalette values still apply at render time via
           PageRenderer, so existing clubs' sites keep rendering. -->
      <div v-if="false" class="ws-card">
        <div class="ws-card__eyebrow">Site palette (legacy)</div>
        <p class="ws-image-style__lede">
          Themes every section + every block on the public site. Pick a preset or dial each token in by hex — the whole site rebuilds in-place using the colours you pick. These are the neutrals (text, backgrounds, borders); the primary + accent above layer on top as splash colours.
        </p>

        <!-- Preset buttons -->
        <div class="ws-palette-presets">
          <button
            v-for="p in PALETTE_PRESETS"
            :key="p.name"
            type="button"
            class="ws-palette-preset"
            :class="{ 'ws-palette-preset--active': activePresetName === p.name }"
            :disabled="brandPaletteSaving === 'preset'"
            @click="applyPresetPalette(p)"
          >
            <span class="ws-palette-preset__swatches">
              <span :style="{ background: p.values.ground }"></span>
              <span :style="{ background: p.values.surface }"></span>
              <span :style="{ background: p.values.ink }"></span>
              <span :style="{ background: p.values.fog }"></span>
            </span>
            <span class="ws-palette-preset__name">{{ p.name }}</span>
          </button>
        </div>

        <!-- Live preview -->
        <div class="ws-palette-preview">
          <div
            class="ws-palette-preview__light"
            :style="{
              background: brandPalette.ground,
              borderColor: brandPalette.hairline,
              color: brandPalette.ink,
            }"
          >
            <span
              class="ws-palette-preview__eyebrow"
              :style="{ color: brandPalette.fog }"
            >LIGHT SECTION</span>
            <strong class="ws-palette-preview__title">Light panel heading.</strong>
            <span
              class="ws-palette-preview__body"
              :style="{ color: brandPalette.fog }"
            >Body copy sits in fog. Hairlines separate sections.</span>
          </div>
          <div
            class="ws-palette-preview__dark"
            :style="{
              background: brandPalette.ink,
              color: brandPalette.ground,
            }"
          >
            <span
              class="ws-palette-preview__eyebrow"
              :style="{ color: brandPalette.surface, opacity: 0.6 }"
            >DARK SECTION</span>
            <strong class="ws-palette-preview__title">Dark panel heading.</strong>
            <span
              class="ws-palette-preview__body"
              :style="{ color: brandPalette.surface, opacity: 0.72 }"
            >Blocks that opt into the dark tone pick this up automatically.</span>
          </div>
        </div>

        <!-- Per-token hex controls -->
        <div class="ws-palette-tokens">
          <div v-for="t in PALETTE_TOKENS" :key="t.key" class="ws-palette-token">
            <input
              type="color"
              :value="brandPalette[t.key]"
              :disabled="brandPaletteSaving === t.key || brandPaletteSaving === 'preset'"
              @change="onPaletteTokenChange(t.key, ($event.target as HTMLInputElement).value)"
            />
            <div class="ws-palette-token__body">
              <div class="ws-palette-token__row">
                <span>{{ t.label }}</span>
                <button
                  v-if="brandPaletteOverridden[t.key]"
                  type="button"
                  class="ws-colour__reset"
                  :disabled="brandPaletteSaving === t.key || brandPaletteSaving === 'preset'"
                  @click="resetPaletteToken(t.key)"
                >Reset</button>
                <span v-else class="ws-colour__badge">default</span>
              </div>
              <span class="ws-mono">{{ brandPalette[t.key] }}</span>
              <span class="ws-palette-token__hint">{{ t.hint }}</span>
            </div>
          </div>
        </div>

        <div class="ws-palette-foot">
          <button
            type="button"
            class="ws-palette-reset-all"
            :disabled="brandPaletteSaving != null"
            @click="resetAllPalette"
          >Reset all tokens to defaults</button>
        </div>
      </div>

      <div class="ws-card">
        <div class="ws-card__eyebrow">Typography</div>
        <FontPicker
          :club-id="clubStore.current?.id ?? null"
          :club-name="clubStore.current?.name"
          :current-slug="fontSlug"
          @update:slug="onFontSlugChange"
        />
      </div>
      <div class="ws-card">
        <div class="ws-card__eyebrow">Site style</div>
        <StylePicker
          :club-id="clubStore.current?.id ?? null"
          :current-slug="styleSlug"
          @update:slug="onStyleSlugChange"
        />
      </div>
      <div class="ws-card">
        <div class="ws-card__eyebrow">Colour palette</div>
        <ColorSchemePicker
          :club-id="clubStore.current?.id ?? null"
          :current-slug="colorSchemeSlug"
          @update:slug="onColorSchemeSlugChange"
        />
      </div>
      <!-- Image style — applies one treatment to every image on the public
           site (heroes, event covers, member avatars, etc). Brief 79. -->
      <div class="ws-card">
        <div class="ws-card__eyebrow">Image style</div>
        <p class="ws-image-style__lede">
          How photos look across your public site — tone, saturation, and overlay treatment for every image at once. Corner radius comes from Site Style above.
        </p>
        <div class="ws-image-style__grid">
          <button
            v-for="option in imageStyleOptions"
            :key="option.value"
            type="button"
            class="ws-image-style__card"
            :class="{ 'is-active': imageStyle === option.value }"
            :disabled="imageStyleSaving"
            @click="onImageStyle(option.value)"
          >
            <div class="ws-image-style__preview" :data-style="option.value">
              <div class="ws-image-style__preview-photo" />
            </div>
            <div class="ws-image-style__meta">
              <div class="ws-image-style__name">
                {{ option.label }}
                <span v-if="imageStyle === option.value" class="ws-image-style__pill">Selected</span>
              </div>
              <div class="ws-image-style__sub">{{ option.sub }}</div>
            </div>
          </button>
        </div>
      </div>

      <!-- ── Brief 154: Type personality ────────────────────────────
           Tile pickers for type scale + heading case. Local state only
           until backend ships the fields on club_theme (see
           docs/backend-briefs/154-theme-personality-tokens.md). -->
      <div class="ws-card">
        <div class="ws-card__eyebrow">Type personality</div>
        <p class="ws-image-style__lede">
          How your type reads at a glance. Scale ramps every heading size at once; case flips display headings between sentence and all-caps.
        </p>
        <div class="ws-perso-block">
          <div class="ws-perso-block__title">Scale</div>
          <div class="ws-image-style__grid">
            <button
              v-for="option in typeScaleOptions"
              :key="option.value"
              type="button"
              class="ws-image-style__card"
              :class="{ 'is-active': typeScale === option.value }"
              :disabled="themeSaving != null"
              @click="onTypeScale(option.value)"
            >
              <div class="ws-perso-preview" :data-type-scale="option.value">
                <span class="ws-perso-preview__h">Aa</span>
                <span class="ws-perso-preview__b">Body copy</span>
              </div>
              <div class="ws-image-style__meta">
                <div class="ws-image-style__name">
                  {{ option.label }}
                  <span v-if="typeScale === option.value" class="ws-image-style__pill">Selected</span>
                </div>
                <div class="ws-image-style__sub">{{ option.sub }}</div>
              </div>
            </button>
          </div>
        </div>
        <div class="ws-perso-block">
          <div class="ws-perso-block__title">Heading case</div>
          <div class="ws-image-style__grid">
            <button
              v-for="option in headingCaseOptions"
              :key="option.value"
              type="button"
              class="ws-image-style__card"
              :class="{ 'is-active': headingCase === option.value }"
              :disabled="themeSaving != null"
              @click="onHeadingCase(option.value)"
            >
              <div class="ws-perso-preview" :data-heading-case="option.value">
                <span class="ws-perso-preview__h">{{ option.value === 'upper' ? 'ABOUT US' : 'About us' }}</span>
              </div>
              <div class="ws-image-style__meta">
                <div class="ws-image-style__name">
                  {{ option.label }}
                  <span v-if="headingCase === option.value" class="ws-image-style__pill">Selected</span>
                </div>
                <div class="ws-image-style__sub">{{ option.sub }}</div>
              </div>
            </button>
          </div>
        </div>
      </div>

      <!-- ── Brief 154: Layout personality ──────────────────────────
           Section density + card direction. Structural tokens — need
           blocks to consume them (brief 154 §4). Tile pickers here are
           wired to local state; backend persistence covers the data
           model and PageRenderer will emit --section-density /
           --card-direction once blocks are swept. -->
      <div class="ws-card">
        <div class="ws-card__eyebrow">Layout personality</div>
        <p class="ws-image-style__lede">
          How sections breathe and how cards arrange themselves. These tokens change the structural feel of the site, not just the colour.
        </p>
        <div class="ws-perso-block">
          <div class="ws-perso-block__title">Section density</div>
          <div class="ws-image-style__grid">
            <button
              v-for="option in sectionDensityOptions"
              :key="option.value"
              type="button"
              class="ws-image-style__card"
              :class="{ 'is-active': sectionDensity === option.value }"
              :disabled="themeSaving != null"
              @click="onSectionDensity(option.value)"
            >
              <div class="ws-perso-preview ws-perso-preview--density" :data-density="option.value">
                <span></span><span></span><span></span>
              </div>
              <div class="ws-image-style__meta">
                <div class="ws-image-style__name">
                  {{ option.label }}
                  <span v-if="sectionDensity === option.value" class="ws-image-style__pill">Selected</span>
                </div>
                <div class="ws-image-style__sub">{{ option.sub }}</div>
              </div>
            </button>
          </div>
        </div>
        <div class="ws-perso-block">
          <div class="ws-perso-block__title">Card direction</div>
          <div class="ws-image-style__grid">
            <button
              v-for="option in cardDirectionOptions"
              :key="option.value"
              type="button"
              class="ws-image-style__card"
              :class="{ 'is-active': cardDirection === option.value }"
              :disabled="themeSaving != null"
              @click="onCardDirection(option.value)"
            >
              <div class="ws-perso-preview ws-perso-preview--card" :data-dir="option.value">
                <div class="ws-perso-preview__img"></div>
                <div class="ws-perso-preview__txt">
                  <span></span><span></span>
                </div>
              </div>
              <div class="ws-image-style__meta">
                <div class="ws-image-style__name">
                  {{ option.label }}
                  <span v-if="cardDirection === option.value" class="ws-image-style__pill">Selected</span>
                </div>
                <div class="ws-image-style__sub">{{ option.sub }}</div>
              </div>
            </button>
          </div>
        </div>
      </div>

      <!-- ── Brief 154: Save as custom theme ─────────────────────────
           Current token bundle becomes a named preset that appears in
           the preset grid alongside Torny's. Local state until backend
           ships the custom-themes list (brief 154 §3). -->
      <div class="ws-card">
        <div class="ws-card__eyebrow">Save as custom theme</div>
        <p class="ws-image-style__lede">
          Lock the current colours, typography, and layout as your own named theme. It'll appear in the preset grid above so you can switch back any time — or build another look on top.
        </p>
        <div class="ws-custom-theme__row">
          <input
            v-model="customThemeName"
            type="text"
            placeholder="e.g. Our 1945 Classic"
            maxlength="60"
            class="ws-custom-theme__name"
            @keyup.enter="saveCustomTheme"
          />
          <button
            type="button"
            class="ws-btn ws-btn--primary"
            :disabled="!customThemeName.trim() || customThemeSaving"
            @click="saveCustomTheme"
          >
            <CrmSpinner v-if="customThemeSaving" size="sm" label="Saving" />
            <span>{{ customThemeSaving ? 'Saving…' : 'Save theme' }}</span>
          </button>
        </div>
        <div v-if="savedCustomThemes.length > 0" class="ws-custom-theme__list">
          <div
            v-for="t in savedCustomThemes"
            :key="t.slug"
            class="ws-custom-theme__chip"
          >
            <span class="ws-custom-theme__chip-name">{{ t.name }}</span>
            <button
              type="button"
              class="ws-custom-theme__chip-remove"
              :aria-label="`Delete ${t.name}`"
              @click="deleteCustomTheme(t.slug)"
            >×</button>
          </div>
        </div>
      </div>
    </template>

    <!-- SEO removed — per-page meta title + description + share card
         live in the block editor header's SEO card instead, scoped to
         each page. Site-wide fallbacks use the club name / default
         subtitle, so there's no shared "SEO" tab to maintain. -->

    <!-- Navigation -->
    <template v-else-if="props.section === 'navigation'">
      <div class="ws-nav-toolbar">
        <div class="ws-nav-toolbar__hint">
          Header links show in the top nav on every page. Give a parent link one or more sub-links to turn it into a dropdown. Footer links show at the bottom of every page. Pick the header + footer shape itself at the bottom of this tab.
        </div>
        <div class="ws-nav-toolbar__actions">
          <button
            type="button"
            class="ws-btn ws-btn--outline"
            :disabled="!navDirty || navSaving"
            @click="resetNavigation"
          >Discard</button>
          <button
            type="button"
            class="ws-btn"
            :disabled="!navDirty || navSaving"
            @click="saveNavigation"
          >
            <CrmSpinner v-if="navSaving" size="sm" label="Saving" />
            <span>{{ navSaving ? 'Saving…' : 'Save navigation' }}</span>
          </button>
        </div>
      </div>

      <div class="ws-card">
        <div class="ws-card__eyebrow">Header navigation</div>

        <div class="ws-row-switch ws-row-switch--inline">
          <div>
            <h3>Sticky header</h3>
            <p>Keep the header pinned to the top of the viewport as visitors scroll.</p>
          </div>
          <button class="ws-switch" :class="{ 'is-on': headerSticky }" @click="toggleHeaderSticky">
            <span class="ws-switch__knob" />
          </button>
        </div>

        <ul class="ws-nav-list">
          <li v-for="(item, i) in navHeader" :key="i" class="ws-nav-item">
            <div class="ws-nav-row">
              <div class="ws-nav-order">
                <button type="button" class="ws-nav-arrow" :disabled="i === 0" @click="moveItem(navHeader, i, -1)" aria-label="Move up">▲</button>
                <button type="button" class="ws-nav-arrow" :disabled="i === navHeader.length - 1" @click="moveItem(navHeader, i, 1)" aria-label="Move down">▼</button>
              </div>
              <div class="ws-nav-fields">
                <input v-model="item.label" placeholder="Label" class="ws-nav-input" @input="markDirty" />
                <input v-model="item.href" placeholder="/path or https://…" class="ws-nav-input ws-mono" @input="markDirty" />
              </div>
              <button type="button" class="ws-nav-remove" @click="removeItem(navHeader, i)" aria-label="Remove">×</button>
            </div>

            <div v-if="item.children && item.children.length" class="ws-nav-children">
              <div
                v-for="(child, ci) in item.children"
                :key="ci"
                class="ws-nav-row ws-nav-row--child"
              >
                <div class="ws-nav-order">
                  <button type="button" class="ws-nav-arrow" :disabled="ci === 0" @click="moveChild(item, ci, -1)" aria-label="Move up">▲</button>
                  <button type="button" class="ws-nav-arrow" :disabled="ci === item.children.length - 1" @click="moveChild(item, ci, 1)" aria-label="Move down">▼</button>
                </div>
                <div class="ws-nav-fields">
                  <input v-model="child.label" placeholder="Label" class="ws-nav-input" @input="markDirty" />
                  <input v-model="child.href" placeholder="/path or https://…" class="ws-nav-input ws-mono" @input="markDirty" />
                </div>
                <button type="button" class="ws-nav-remove" @click="removeChild(item, ci)" aria-label="Remove">×</button>
              </div>
            </div>

            <button type="button" class="ws-nav-add-child" @click="addChild(item)">+ Add sub-link</button>
          </li>
        </ul>
        <button type="button" class="ws-btn ws-btn--ghost" @click="addTopLevel(navHeader)">+ Add link</button>
      </div>

      <!-- Footer content editor — brief 115. Loads + saves on its own
           (separate endpoint, separate dirty state) so header-nav saves
           stay independent of footer saves. -->
      <FooterConfigEditor />

      <!-- Brief 129 — chrome layout pickers. Moved to the end of Navigation
           so "pick a different header / footer shape" sits below the
           pages/links editor rather than above it (less noise on first open).
           Each picker still autosaves on its own via the brand-assets
           debounce; no explicit save needed. -->
      <div class="ws-card">
        <div class="ws-card__eyebrow">Chrome layout</div>
        <ChromeVariantsPicker
          :club-id="clubStore.current?.id ?? null"
          :header-slug="headerVariantSlug"
          :footer-slug="footerVariantSlug"
          @update:header-slug="onHeaderVariantChange"
          @update:footer-slug="onFooterVariantChange"
        />
      </div>
    </template>

<!-- Analytics — GA4 and/or Google Tag Manager. Leave both IDs blank
         to skip. Cookie banner surfaces when either is configured. -->
    <template v-else-if="props.section === 'analytics'">
      <div class="ws-card">
        <div class="ws-card__eyebrow">Google Analytics 4</div>
        <p class="ws-card__body">Paste your Measurement ID to turn on GA4 tracking across the public site. Clear the field and blur to turn it off.</p>
        <div class="ws-field">
          <label>
            GA4 Measurement ID
            <span v-if="analyticsSaving.ga4" class="ws-field__saving">Saving…</span>
          </label>
          <input
            v-model="analytics.gaId"
            placeholder="G-XXXXXXXXXX"
            :aria-invalid="analyticsErrors.ga4 ? true : undefined"
            @blur="saveAnalyticsField('ga4Id')"
          />
          <div v-if="analyticsErrors.ga4" class="ws-field__error" role="alert">{{ analyticsErrors.ga4 }}</div>
        </div>
      </div>

      <div class="ws-card">
        <div class="ws-card__eyebrow">Google Tag Manager</div>
        <p class="ws-card__body">Paste your GTM container ID to load Tag Manager — use this if you manage conversion pixels, ads, or additional tracking through GTM.</p>
        <div class="ws-field">
          <label>
            GTM Container ID
            <span v-if="analyticsSaving.gtm" class="ws-field__saving">Saving…</span>
          </label>
          <input
            v-model="analytics.gtmId"
            placeholder="GTM-XXXXXXX"
            :aria-invalid="analyticsErrors.gtm ? true : undefined"
            @blur="saveAnalyticsField('gtmId')"
          />
          <div v-if="analyticsErrors.gtm" class="ws-field__error" role="alert">{{ analyticsErrors.gtm }}</div>
        </div>
      </div>

      <div v-if="analytics.gaId || analytics.gtmId" class="ws-card">
        <div class="ws-row-switch">
          <div>
            <h3>Show cookie banner</h3>
            <p>Torny injects a consent banner before any GA4 / GTM tags fire. Required under NZ law and EU GDPR for non-essential cookies.</p>
          </div>
          <button
            class="ws-switch"
            :class="{ 'is-on': analytics.cookieBanner }"
            :disabled="analyticsSaving.banner"
            @click="analytics.cookieBanner = !analytics.cookieBanner; saveAnalyticsField('cookieBanner')"
          >
            <span class="ws-switch__knob" />
          </button>
        </div>
        <div v-if="analyticsErrors.banner" class="ws-field__error" role="alert">{{ analyticsErrors.banner }}</div>
      </div>
    </template>

    <!-- Change-subdomain confirm (brief 98 §4.2). Danger pill because
         the old URL stops resolving as soon as the Worker's KV entry
         flips, which can break externally-shared links. -->
    <CrmModal
      :open="subdomainConfirmOpen"
      eyebrow="Fallback subdomain"
      title="Change this club's subdomain?"
      width="sm"
      @close="subdomainConfirmOpen = false"
    >
      <p class="ws-hint">
        The new URL will be
        <span class="ws-mono">https://{{ subdomainDraft }}.torny.pro</span>.
      </p>
      <p class="ws-hint">
        The old URL (<span class="ws-mono">https://{{ currentHost }}</span>) will
        stop working within a few seconds. Links already sent in emails or
        shared externally will break.
      </p>
      <p class="ws-hint ws-hint--muted">Custom domain settings are unaffected.</p>
      <div v-if="subdomainError" class="ws-sub-editor__error">{{ subdomainError }}</div>
      <template #footer>
        <button type="button" class="ws-modal-btn ws-modal-btn--outline" :disabled="subdomainSaving" @click="subdomainConfirmOpen = false">Cancel</button>
        <button type="button" class="ws-modal-btn ws-modal-btn--danger" :disabled="subdomainSaving" @click="commitSubdomainChange">
          {{ subdomainSaving ? 'Saving…' : 'Change subdomain' }}
        </button>
      </template>
    </CrmModal>

    <!-- Generic on-brand confirm modal — see askConfirm() above. Used by
         the custom-domain "Remove" action and reusable for future
         destructive flows on this panel. -->
    <CrmModal
      :open="confirmState.open"
      :eyebrow="confirmState.eyebrow"
      :title="confirmState.title"
      width="sm"
      @close="resolveConfirm(false)"
    >
      <p class="ws-hint">{{ confirmState.message }}</p>
      <template #footer>
        <button
          type="button"
          class="ws-modal-btn ws-modal-btn--outline"
          @click="resolveConfirm(false)"
        >{{ confirmState.cancelLabel }}</button>
        <button
          type="button"
          class="ws-modal-btn"
          :class="confirmState.variant === 'danger' ? 'ws-modal-btn--danger' : 'ws-modal-btn--primary'"
          @click="resolveConfirm(true)"
        >{{ confirmState.confirmLabel }}</button>
      </template>
    </CrmModal>

  </div>
</template>

<style scoped>
/* No max-width — the grid cell in WebsiteEditorView.vue
   (.web__body--settings → 220px sidebar + 1fr main) controls the
   width of this panel. Previously capped at 780px which left dead
   space to the right of the card when the parent column was wider. */
.ws-panel { display: flex; flex-direction: column; gap: 12px; }

.ws-card { padding: 24px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 14px; }
.ws-card__head { display: flex; justify-content: space-between; align-items: end; gap: 16px; margin-bottom: 16px; }
.ws-card__eyebrow { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); }
.ws-card__title { font-family: var(--font-display); font-size: 22px; font-weight: 700; letter-spacing: -0.01em; margin: 4px 0 6px; color: var(--color-ink); }
.ws-card__body { font-family: var(--font-body); font-size: 13px; color: var(--color-graphite); margin: 0 0 12px; }

/* Skeleton card body — matches loaded form stack so the real card
   paints in without reflowing sibling cards below. Shimmer lives in
   the shared `<Skeleton>` primitive; these rules only shape the box. */
.ws-card--skel { pointer-events: none; }
.ws-card__skel-body { display: flex; flex-direction: column; gap: 14px; }
.ws-card__skel-field { display: flex; flex-direction: column; }
.ws-card__skel-actions { display: flex; justify-content: flex-end; padding-top: 4px; }

.ws-meta { display: flex; gap: 6px; margin-top: 8px; }

.ws-mono { font-family: var(--font-mono); font-size: 12px; }
.ws-mono-row { display: flex; gap: 12px; align-items: center; padding: 10px 12px; background: var(--color-surface); border-radius: 8px; }
.ws-muted { color: var(--color-mute); }

.ws-badge { display: inline-flex; padding: 3px 10px; border-radius: 999px; font-family: var(--font-body); font-size: 11px; font-weight: 600; text-transform: capitalize; }
.ws-badge--ok { background: #DCFCE7; color: #166534; }
.ws-badge--warn { background: #FEF3C7; color: #92400E; }
.ws-badge--danger { background: #FEE2E2; color: #991B1B; }
.ws-badge--info { background: var(--color-accent-soft); color: var(--color-accent-strong); }

.ws-btn { padding: 9px 14px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; border: none; text-decoration: none; display: inline-flex; align-items: center; gap: 6px; background: var(--color-ink); color: #fff; }
.ws-btn:hover:not(:disabled) { background: var(--color-graphite); }
.ws-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.ws-btn--outline { background: transparent; color: var(--color-ink); border: 1px solid var(--color-hairline); }
.ws-btn--outline:hover:not(:disabled) { background: var(--color-surface); border-color: var(--color-ink); }
.ws-btn--ghost { background: transparent; color: var(--color-accent); border: 1px dashed var(--color-accent-soft); margin-top: 12px; }
.ws-btn--ghost:hover:not(:disabled) { background: var(--color-accent-soft); }
.ws-link { background: transparent; border: 0; color: var(--color-accent); font-family: var(--font-body); font-size: 12px; font-weight: 600; cursor: pointer; }
.ws-link:hover { text-decoration: underline; }

.ws-row-switch { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 12px 0; }
.ws-row-switch--inline { padding: 0 0 16px; margin-bottom: 12px; border-bottom: 1px solid var(--color-hairline); }
.ws-row-switch h3 { font-family: var(--font-body); font-size: 14px; font-weight: 600; margin: 0 0 2px; color: var(--color-ink); }
.ws-row-switch p { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); margin: 0; }
.ws-switch { width: 40px; height: 24px; padding: 3px; border-radius: 999px; background: var(--color-hairline); border: 0; display: flex; cursor: pointer; flex-shrink: 0; }
.ws-switch.is-on { background: var(--color-ink); }
.ws-switch--sm { width: 34px; height: 20px; padding: 2px; }
.ws-switch__knob { width: 18px; height: 18px; border-radius: 999px; background: #fff; transition: transform 0.15s ease; }
.ws-switch--sm .ws-switch__knob { width: 16px; height: 16px; }
.ws-switch.is-on .ws-switch__knob { transform: translateX(16px); }
.ws-switch--sm.is-on .ws-switch__knob { transform: translateX(14px); }

/* Custom domain cards ──────────────────────────────────────── */
.ws-domain-input { display: flex; align-items: end; gap: 12px; margin-top: 20px; }
.ws-domain-input .ws-form-field { flex: 1; min-width: 0; }
.ws-steps {
  margin: 20px 0 16px;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-family: var(--font-body);
  font-size: 13px;
  line-height: 1.55;
  color: var(--color-graphite);
}
.ws-steps li::marker { color: var(--color-fog); font-weight: 600; }

/* DNS settings table — a Squarespace-style grid so the admin can read
 * host / type / required / current state at a glance. */
.ws-dns-table {
  width: 100%;
  border-collapse: collapse;
  margin: 0;
  font-family: var(--font-body);
  font-size: 13px;
}
.ws-dns-table th {
  text-align: left;
  padding: 10px 12px 10px 0;
  font-family: var(--font-body);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--color-fog);
  border-bottom: 1px solid var(--color-hairline);
}
.ws-dns-table td {
  vertical-align: top;
  padding: 14px 12px 14px 0;
  border-bottom: 1px solid var(--color-hairline);
  color: var(--color-ink);
}
.ws-dns-table tr:last-child td { border-bottom: 0; }
.ws-dns-table__type {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: var(--color-fog);
}
.ws-dns-table__required {
  display: inline-flex;
  align-items: center;
  gap: 10px;
}
.ws-dns-table__note {
  margin-top: 6px;
  max-width: 420px;
  font-family: var(--font-body);
  font-size: 11px;
  line-height: 1.45;
  color: var(--color-fog);
}
.ws-dns-table__current { font-family: var(--font-body); font-size: 13px; }
.ws-dns-table__current--idle { color: var(--color-fog); }
.ws-dns-table__current--checking { color: var(--color-fog); display: inline-flex; align-items: center; gap: 8px; }
.ws-dns-table__current--ok { color: #166534; }
.ws-dns-table__current--mismatch { color: var(--color-danger); display: flex; flex-direction: column; gap: 4px; }
.ws-dns-table__current--missing { color: var(--color-danger); font-weight: 600; }
.ws-dns-table__current--error { color: var(--color-danger); }
.ws-dns-table__muted { color: var(--color-fog); }
.ws-dns-table__hint {
  font-family: var(--font-body);
  font-size: 11px;
  color: var(--color-graphite);
  font-weight: 400;
}
.ws-dns-table__spin {
  width: 10px;
  height: 10px;
  border-radius: 999px;
  border: 1.5px solid color-mix(in srgb, currentColor 30%, transparent);
  border-top-color: currentColor;
  animation: ws-sub-spin 700ms linear infinite;
}

.ws-domain-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: 10px;
  padding: 3px 10px;
  border-radius: 999px;
  font-family: var(--font-body);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  vertical-align: middle;
}
.ws-domain-badge--ok      { background: #DCFCE7; color: #166534; }
.ws-domain-badge--pending { background: #FEF3C7; color: #92400E; }
.ws-domain-badge--warn    { background: #FEF3C7; color: #78350F; }
.ws-domain-badge--fail    { background: #FEE2E2; color: #991B1B; }

/* Brief 163 — four-check health breakdown + remediation hint banner. */
.ws-health {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 18px;
  padding: 16px 18px;
  background: var(--color-surface);
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
}
.ws-health__label {
  font-family: var(--font-body);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--color-fog);
}
.ws-health__list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.ws-health__row {
  display: grid;
  grid-template-columns: 20px 140px 1fr;
  align-items: center;
  gap: 10px;
  padding: 4px 0;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
}
.ws-health__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 999px;
}
.ws-health__row--ok      .ws-health__icon { background: #DCFCE7; color: #166534; }
.ws-health__row--fail    .ws-health__icon { background: #FEE2E2; color: #991B1B; }
.ws-health__row--pending .ws-health__icon { background: #FEF3C7; color: #92400E; }
.ws-health__row--warn    .ws-health__icon { background: #FEF3C7; color: #78350F; }
.ws-health__name { font-weight: 600; }
.ws-health__detail { color: var(--color-graphite); overflow-wrap: anywhere; }

.ws-health__hint {
  display: flex;
  gap: 12px;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  border-radius: 8px;
  background: #FEF3C7;
  border: 1px solid #FCD34D;
  font-family: var(--font-body);
  font-size: 13px;
  line-height: 1.5;
  color: #78350F;
  flex-wrap: wrap;
}
.ws-health__hint--broken   { background: #FEE2E2; border-color: #FCA5A5; color: #991B1B; }
.ws-health__hint--healthy  { background: #DCFCE7; border-color: #86EFAC; color: #166534; }
.ws-health__hint-body { flex: 1; min-width: 220px; }
.ws-health__hint-body strong { font-weight: 600; margin-right: 4px; }

@media (max-width: 560px) {
  .ws-health__row {
    grid-template-columns: 20px 1fr;
    grid-template-areas: "icon name" "icon detail";
    row-gap: 2px;
  }
  .ws-health__name   { grid-area: name; }
  .ws-health__detail { grid-area: detail; font-size: 12px; }
  .ws-health__icon   { grid-area: icon; }
}

.ws-domain-live {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  margin-top: 16px;
  padding: 16px 18px;
  background: #F0FDF4;
  border: 1px solid #BBF7D0;
  border-radius: 10px;
}
.ws-domain-live__dot {
  width: 10px;
  height: 10px;
  margin-top: 6px;
  border-radius: 999px;
  background: #16A34A;
  box-shadow: 0 0 0 4px color-mix(in oklab, #16A34A 25%, transparent);
  flex-shrink: 0;
}
.ws-domain-live__title {
  font-family: var(--font-display);
  font-size: 15px;
  font-weight: 700;
  color: #166534;
  margin-bottom: 2px;
}
.ws-domain-live__body {
  font-family: var(--font-body);
  font-size: 13px;
  color: #166534;
  line-height: 1.5;
}
.ws-domain-live__body a { color: #166534; }

.ws-domain-foot {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-top: 18px;
}
.ws-domain-foot__hint {
  flex: 1 1 100%;
  margin: 2px 0 0;
  font-family: var(--font-body);
  font-size: 12px;
  color: var(--color-fog);
}
.ws-domain-foot__hint--ok { color: #166534; }

.ws-domain-aside {
  margin-top: 18px;
  padding: 14px 16px;
  background: var(--color-surface);
  border-radius: 10px;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-graphite);
  line-height: 1.55;
}
.ws-domain-aside summary {
  cursor: pointer;
  font-weight: 600;
  color: var(--color-ink);
}
.ws-domain-aside ul {
  margin: 10px 0 0;
  padding-left: 20px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ws-domain-aside li::marker { color: var(--color-fog); }

.ws-colours { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.ws-colour { display: flex; align-items: center; gap: 12px; padding: 12px; border: 1px solid var(--color-hairline); border-radius: 10px; }
.ws-colour input[type="color"] { width: 40px; height: 40px; border: 0; padding: 0; border-radius: 8px; cursor: pointer; }
.ws-colour input[type="color"]:disabled { cursor: progress; opacity: 0.6; }
.ws-colour__body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.ws-colour__body div { font-family: var(--font-body); font-size: 12px; color: var(--color-ink); font-weight: 600; }
.ws-colour__row { display: flex; align-items: center; gap: 8px; }
.ws-colour__reset { padding: 2px 10px; background: transparent; border: 1px solid var(--color-hairline); border-radius: 999px; font-family: var(--font-body); font-size: 10px; font-weight: 600; color: var(--color-fog); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.ws-colour__reset:hover:not(:disabled) { border-color: var(--color-ink); color: var(--color-ink); }
.ws-colour__reset:disabled { opacity: 0.5; cursor: not-allowed; }
.ws-colour__badge { padding: 2px 8px; background: var(--color-surface); border-radius: 999px; font-family: var(--font-mono); font-size: 9px; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-fog); font-weight: 700; }

/* Theme card (brief 153) */
.ws-theme-presets { display: grid; grid-template-columns: repeat(6, 1fr); gap: 10px; margin-top: 12px; }
/* Brief 154 — group heading over each preset row. Mono-eyebrow treatment
   so it reads as a label, not a competing section title. The --custom
   modifier adds extra top-margin so there's clear breathing room between
   the Torny row and the saved row. */
.ws-theme-group__title {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--color-fog);
  margin-top: 16px;
  margin-bottom: 6px;
}
.ws-theme-group__title:first-of-type { margin-top: 4px; }
.ws-theme-group__title--custom { margin-top: 20px; }
.ws-theme-preset { display: flex; flex-direction: column; align-items: stretch; gap: 8px; padding: 10px 12px; background: var(--color-ground); border: 1px solid var(--color-hairline); border-radius: 12px; cursor: pointer; transition: border-color 0.12s ease, background 0.12s ease; }
.ws-theme-preset:hover:not(:disabled) { border-color: var(--color-ink); }
.ws-theme-preset--active { border-color: var(--color-ink); background: var(--color-surface); }
.ws-theme-preset:disabled { opacity: 0.5; cursor: wait; }
.ws-theme-preset__swatches { display: flex; gap: 2px; border-radius: 8px; overflow: hidden; height: 28px; }
.ws-theme-preset__swatches span { flex: 1; }
.ws-theme-preset__name { font-family: var(--font-body); font-size: 11px; font-weight: 600; color: var(--color-ink); text-align: left; }
/* Brief 154 — distinguish admin-saved themes in the preset grid with a
   small badge in the top-right and a subtle border tint. */
.ws-theme-preset--custom { position: relative; }
.ws-theme-preset__custom-badge {
  position: absolute; top: 6px; right: 6px;
  font-family: var(--font-mono);
  font-size: 9px; letter-spacing: 0.1em; text-transform: uppercase;
  /* Green matches the "Selected" pill used elsewhere in the panel so
     the badge reads as "status / state" chrome rather than competing
     with the theme accent. Hardcoded (not --color-success) because this
     is admin chrome, not public-site content — stays green on every
     theme. */
  color: #16A34A;
  background: rgba(22, 163, 74, 0.14);
  padding: 2px 6px; border-radius: 999px; font-weight: 700;
}

.ws-theme-preview { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 20px 0; }
.ws-theme-preview__panel { display: flex; flex-direction: column; gap: 6px; padding: 20px 22px; min-height: 140px; border: 1px solid transparent; border-radius: 14px; }
.ws-theme-preview__eyebrow { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; }
.ws-theme-preview__title { font-family: var(--font-display); font-size: 18px; font-weight: 600; letter-spacing: -0.015em; }
.ws-theme-preview__body { font-family: var(--font-body); font-size: 12px; line-height: 1.5; }
.ws-theme-preview__row { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
.ws-theme-preview__btn { display: inline-flex; align-items: center; padding: 8px 14px; border-radius: 999px; font-family: var(--font-body); font-size: 12px; font-weight: 600; }
.ws-theme-preview__chip { display: inline-flex; align-items: center; padding: 5px 12px; border: 1px solid transparent; border-radius: 999px; font-family: var(--font-body); font-size: 11px; font-weight: 600; }

.ws-theme-advanced-toggle { display: inline-flex; align-items: center; gap: 8px; padding: 10px 14px; background: transparent; border: 1px solid var(--color-hairline); border-radius: 10px; font-family: var(--font-body); font-size: 12px; font-weight: 600; color: var(--color-ink); cursor: pointer; margin-top: 4px; }
.ws-theme-advanced-toggle:hover { border-color: var(--color-ink); }

.ws-theme-tokens { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 14px; padding: 16px; background: var(--color-surface); border-radius: 12px; }
.ws-theme-token { display: flex; gap: 12px; align-items: flex-start; padding: 12px; background: var(--color-ground); border: 1px solid var(--color-hairline); border-radius: 10px; }
.ws-theme-token input[type="color"] { width: 48px; height: 48px; padding: 0; border: 1px solid var(--color-hairline); border-radius: 10px; background: #fff; cursor: pointer; flex-shrink: 0; }
.ws-theme-token input[type="color"]:disabled { cursor: progress; opacity: 0.6; }
.ws-theme-token__body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.ws-theme-token__row { display: flex; align-items: center; gap: 8px; font-family: var(--font-body); font-size: 12px; color: var(--color-ink); font-weight: 600; }
.ws-theme-token__hint { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); line-height: 1.4; }

.ws-theme-foot { grid-column: 1 / -1; display: flex; justify-content: flex-end; }

/* Site palette (brief 152) */
.ws-palette-presets { display: grid; grid-template-columns: repeat(6, 1fr); gap: 10px; margin-top: 12px; }
.ws-palette-preset { display: flex; flex-direction: column; align-items: stretch; gap: 8px; padding: 10px 12px; background: var(--color-ground); border: 1px solid var(--color-hairline); border-radius: 12px; cursor: pointer; transition: border-color 0.12s ease, background 0.12s ease; }
.ws-palette-preset:hover:not(:disabled) { border-color: var(--color-ink); }
.ws-palette-preset--active { border-color: var(--color-ink); background: var(--color-surface); }
.ws-palette-preset:disabled { opacity: 0.5; cursor: wait; }
.ws-palette-preset__swatches { display: flex; gap: 2px; border-radius: 8px; overflow: hidden; height: 28px; }
.ws-palette-preset__swatches span { flex: 1; }
.ws-palette-preset__name { font-family: var(--font-body); font-size: 11px; font-weight: 600; color: var(--color-ink); text-align: left; }

.ws-palette-preview { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 16px 0; border-radius: 14px; overflow: hidden; }
.ws-palette-preview__light, .ws-palette-preview__dark { display: flex; flex-direction: column; gap: 6px; padding: 18px 20px; min-height: 120px; border: 1px solid transparent; border-radius: 12px; }
.ws-palette-preview__light { border-color: var(--color-hairline); }
.ws-palette-preview__eyebrow { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; }
.ws-palette-preview__title { font-family: var(--font-display); font-size: 18px; font-weight: 600; letter-spacing: -0.015em; }
.ws-palette-preview__body { font-family: var(--font-body); font-size: 12px; line-height: 1.5; }

.ws-palette-tokens { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.ws-palette-token { display: flex; gap: 12px; align-items: flex-start; padding: 12px; background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 10px; }
.ws-palette-token input[type="color"] { width: 48px; height: 48px; padding: 0; border: 1px solid var(--color-hairline); border-radius: 10px; background: #fff; cursor: pointer; flex-shrink: 0; }
.ws-palette-token input[type="color"]:disabled { cursor: progress; opacity: 0.6; }
.ws-palette-token__body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.ws-palette-token__row { display: flex; align-items: center; gap: 8px; font-family: var(--font-body); font-size: 12px; color: var(--color-ink); font-weight: 600; }
.ws-palette-token__hint { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); line-height: 1.4; }

.ws-palette-foot { display: flex; justify-content: flex-end; margin-top: 10px; }
.ws-palette-reset-all { padding: 7px 14px; background: transparent; border: 1px solid var(--color-hairline); border-radius: 999px; font-family: var(--font-body); font-size: 11px; font-weight: 600; color: var(--color-fog); cursor: pointer; }
.ws-palette-reset-all:hover:not(:disabled) { border-color: var(--color-ink); color: var(--color-ink); }
.ws-palette-reset-all:disabled { opacity: 0.5; cursor: wait; }

.ws-upload-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.ws-upload__label { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); margin-bottom: 8px; }
.ws-upload__chip { display: flex; justify-content: space-between; align-items: center; padding: 10px 12px; background: var(--color-surface); border-radius: 8px; }

.ws-brand-assets { display: grid; grid-template-columns: 140px 96px; gap: 20px; align-items: start; }
.ws-brand-asset { display: flex; flex-direction: column; }
@media (max-width: 767px) { .ws-brand-assets { grid-template-columns: 140px 96px; } }

.ws-brand-nav-toggle {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-top: 20px;
  padding-top: 16px;
  border-top: 1px solid var(--color-hairline);
}
.ws-brand-nav-toggle__copy { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.ws-brand-nav-toggle__title { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); }
.ws-brand-nav-toggle__hint { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); line-height: 1.4; }

/* Header display picker — three option cards with a live preview of what
   the public header will look like. Shares the ws-image-style__card shell
   so both pickers feel consistent on the Brand tab. Brief 80. */
.ws-header-display__preview {
  aspect-ratio: auto;
  height: 72px;
  display: flex; align-items: center; gap: 10px;
  padding: 0 16px;
  background: #fff;
  border-radius: 10px;
  margin: 10px 10px 0;
  box-shadow: inset 0 0 0 1px var(--color-hairline);
}
.ws-header-display__preview[data-display="logo"] { justify-content: center; }
.ws-header-display__logo {
  width: 32px; height: 32px; border-radius: 8px; overflow: hidden;
  display: inline-flex; align-items: center; justify-content: center;
  background: var(--color-surface);
  color: var(--color-mute);
  flex-shrink: 0;
}
.ws-header-display__logo img { width: 100%; height: 100%; object-fit: cover; }
.ws-header-display__name {
  font-family: var(--font-display, var(--font-body));
  font-size: 15px; font-weight: 700; color: var(--color-ink); letter-spacing: -0.01em;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

/* Custom display-name input. */
.ws-header-name { margin-top: 18px; display: flex; flex-direction: column; gap: 8px; }
.ws-header-name__label {
  font-family: var(--font-body); font-size: 11px; font-weight: 700;
  letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog);
}
.ws-header-name__row { display: flex; gap: 8px; align-items: stretch; }
.ws-header-name__row input {
  flex: 1; min-width: 0;
  padding: 10px 14px; border: 1px solid var(--color-hairline); border-radius: 10px;
  font-family: var(--font-body); font-size: 14px; color: var(--color-ink); background: #fff; outline: none;
}
.ws-header-name__row input:focus { border-color: var(--color-ink); }
.ws-header-name__save {
  padding: 10px 16px; background: var(--color-ink); color: #fff;
  border: 0; border-radius: 999px; font-family: var(--font-body);
  font-size: 13px; font-weight: 600; cursor: pointer;
}
.ws-header-name__save:disabled { opacity: 0.4; cursor: not-allowed; }
.ws-header-name__hint { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); line-height: 1.5; }

/* Image-style picker — three option cards with a visual preview on top. */
.ws-image-style__lede { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); line-height: 1.5; margin: 0 0 14px; }
.ws-image-style__grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.ws-image-style__card {
  display: flex; flex-direction: column; gap: 0;
  padding: 0; background: #fff;
  border: 1px solid var(--color-hairline); border-radius: 14px;
  cursor: pointer; text-align: left; overflow: hidden;
  transition: border-color 120ms ease, box-shadow 120ms ease, transform 120ms ease;
}
.ws-image-style__card:hover:not(:disabled) { border-color: color-mix(in oklab, var(--color-ink) 40%, var(--color-hairline)); }
.ws-image-style__card:disabled { cursor: progress; opacity: 0.7; }
.ws-image-style__card.is-active {
  border-color: var(--color-ink);
  box-shadow: 0 0 0 1px var(--color-ink), 0 10px 24px -14px rgba(15, 23, 42, 0.3);
}
.ws-image-style__preview {
  position: relative; aspect-ratio: 4 / 3;
  background: linear-gradient(135deg, #CED8E6 0%, #B4C5DC 100%);
  overflow: hidden;
}
.ws-image-style__preview-photo {
  position: absolute; inset: 0;
  background:
    radial-gradient(circle at 30% 70%, rgba(22,163,74,0.45) 0%, transparent 42%),
    radial-gradient(circle at 70% 30%, rgba(234,88,12,0.35) 0%, transparent 38%),
    linear-gradient(140deg, #4F6B8A 0%, #2F3F55 55%, #1C2635 100%);
  background-blend-mode: screen, screen, normal;
}
.ws-image-style__preview[data-style="soft"] { border-radius: 16px; margin: 10px; aspect-ratio: auto; height: calc(100% - 20px); box-shadow: inset 0 0 0 1px rgba(0,0,0,0.04); }
.ws-image-style__preview[data-style="soft"] .ws-image-style__preview-photo { filter: saturate(0.98) contrast(1.02) brightness(1.01); border-radius: 15px; }
.ws-image-style__preview[data-style="studio"] { border-radius: 4px; margin: 10px; aspect-ratio: auto; height: calc(100% - 20px); }
.ws-image-style__preview[data-style="studio"] .ws-image-style__preview-photo { filter: saturate(1.06) contrast(1.06) brightness(1.02); border-radius: 3px; }
.ws-image-style__preview[data-style="archive"] { border-radius: 12px; margin: 10px; aspect-ratio: auto; height: calc(100% - 20px); box-shadow: inset 0 0 0 1px rgba(0,0,0,0.08); }
.ws-image-style__preview[data-style="archive"] .ws-image-style__preview-photo { filter: grayscale(0.88) contrast(1.08); border-radius: 11px; }
.ws-image-style__preview[data-style="archive"]::after {
  content: ''; position: absolute; inset: 10px;
  background: var(--color-ink);
  mix-blend-mode: color; opacity: 0.35; pointer-events: none; border-radius: 11px;
}
.ws-image-style__meta { padding: 10px 14px 14px; display: flex; flex-direction: column; gap: 4px; }
.ws-image-style__name { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); display: inline-flex; align-items: center; gap: 8px; }
.ws-image-style__pill { font-family: var(--font-mono); font-size: 9px; letter-spacing: 0.12em; text-transform: uppercase; color: #16A34A; background: rgba(22,163,74,0.14); padding: 2px 8px; border-radius: 999px; font-weight: 700; }
.ws-image-style__sub { font-family: var(--font-body); font-size: 11.5px; color: var(--color-fog); line-height: 1.5; }
@media (max-width: 720px) {
  .ws-image-style__grid { grid-template-columns: 1fr; }
}

/* ── Brief 154: personality tile pickers + preview previews ───── */
.ws-perso-block { margin-top: 14px; }
.ws-perso-block:first-of-type { margin-top: 0; }
.ws-perso-block__title { font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); font-weight: 700; margin-bottom: 8px; }

.ws-perso-preview {
  display: flex; align-items: center; justify-content: center;
  gap: 6px; padding: 18px 14px;
  background: var(--color-surface);
  border-bottom: 1px solid var(--color-hairline);
  min-height: 92px;
  color: var(--color-ink);
}
.ws-perso-preview__h {
  font-family: var(--font-display);
  font-weight: 700;
  line-height: 1;
}
.ws-perso-preview__b {
  font-family: var(--font-body);
  font-size: 11px;
  color: var(--color-fog);
}
.ws-perso-preview[data-type-scale="compact"]  .ws-perso-preview__h { font-size: 28px; }
.ws-perso-preview[data-type-scale="standard"] .ws-perso-preview__h { font-size: 36px; }
.ws-perso-preview[data-type-scale="display"]  .ws-perso-preview__h { font-size: 48px; letter-spacing: -0.02em; }

.ws-perso-preview[data-heading-case="upper"]    .ws-perso-preview__h { font-size: 20px; letter-spacing: 0.12em; }
.ws-perso-preview[data-heading-case="sentence"] .ws-perso-preview__h { font-size: 22px; letter-spacing: -0.01em; }

.ws-perso-preview--density { flex-direction: column; align-items: stretch; gap: 0; padding: 14px; }
.ws-perso-preview--density span {
  display: block;
  background: var(--color-mute);
  border-radius: 3px;
  height: 10px;
}
.ws-perso-preview--density[data-density="tight"]    span + span { margin-top: 6px; }
.ws-perso-preview--density[data-density="standard"] span + span { margin-top: 12px; }
.ws-perso-preview--density[data-density="airy"]     span + span { margin-top: 20px; }

.ws-perso-preview--card { display: flex; padding: 14px; gap: 10px; min-height: 96px; }
.ws-perso-preview--card[data-dir="column"] { flex-direction: column; align-items: stretch; }
.ws-perso-preview--card[data-dir="row"] { flex-direction: row; align-items: center; }
.ws-perso-preview__img {
  flex: 0 0 auto;
  background: var(--color-mute);
  border-radius: 6px;
}
.ws-perso-preview--card[data-dir="column"] .ws-perso-preview__img { height: 32px; }
.ws-perso-preview--card[data-dir="row"] .ws-perso-preview__img { width: 44px; height: 44px; }
.ws-perso-preview__txt { display: flex; flex-direction: column; gap: 5px; flex: 1; }
.ws-perso-preview__txt span {
  display: block;
  background: var(--color-mute);
  border-radius: 3px;
  height: 6px;
}
.ws-perso-preview__txt span:first-child { width: 72%; }
.ws-perso-preview__txt span:last-child { width: 45%; }

/* ── Brief 154: save-as-custom-theme card ───────────────────── */
.ws-custom-theme__row {
  display: flex; gap: 10px; align-items: stretch;
  margin-bottom: 10px;
}
.ws-custom-theme__name {
  flex: 1;
  padding: 10px 14px;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  font-family: var(--font-body);
  font-size: 14px;
  color: var(--color-ink);
  background: #fff;
}
.ws-custom-theme__name:focus {
  outline: none;
  border-color: var(--color-ink);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-accent) 20%, transparent);
}
.ws-custom-theme__list { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 6px; }
.ws-custom-theme__chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 6px 6px 6px 12px;
  background: var(--color-surface);
  border: 1px solid var(--color-hairline);
  border-radius: 999px;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
}
.ws-custom-theme__chip-name { font-weight: 600; }
.ws-custom-theme__chip-remove {
  background: transparent;
  border: 0;
  width: 22px; height: 22px;
  border-radius: 999px;
  color: var(--color-fog);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.ws-custom-theme__chip-remove:hover {
  background: rgba(220, 47, 59, 0.10);
  color: var(--color-danger, #DC2F3B);
}

.ws-field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
.ws-field label { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); }
.ws-field input, .ws-field select, .ws-field textarea { padding: 10px 12px; border: 1px solid var(--color-hairline); border-radius: 8px; font-family: var(--font-body); font-size: 13px; color: var(--color-ink); background: #fff; resize: vertical; }
.ws-field input:focus, .ws-field select:focus, .ws-field textarea:focus { outline: none; border-color: var(--color-ink); }
.ws-field input[aria-invalid="true"] { border-color: #B91C1C; }
.ws-field__saving {
  font-family: var(--font-body);
  font-size: 10px;
  letter-spacing: 0.1em;
  font-weight: 600;
  color: var(--color-fog);
  margin-left: 8px;
  text-transform: none;
}
.ws-field__error {
  margin-top: 2px;
  padding: 6px 10px;
  background: #FEE2E2;
  color: #991B1B;
  border-radius: 6px;
  font-family: var(--font-body);
  font-size: 12px;
}

/* Navigation editor */
.ws-nav-toolbar {
  position: sticky;
  top: 0;
  z-index: 5;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 16px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 12px;
  box-shadow: 0 4px 12px -6px rgba(15, 23, 42, 0.08);
}
.ws-nav-toolbar__hint {
  font-family: var(--font-body);
  font-size: 12px;
  line-height: 1.5;
  color: var(--color-graphite);
  max-width: 520px;
}
.ws-nav-toolbar__actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}

.ws-nav-list { list-style: none; padding: 0; margin: 0 0 12px; display: flex; flex-direction: column; gap: 10px; }
.ws-nav-item { display: flex; flex-direction: column; gap: 6px; }
.ws-nav-row {
  display: grid;
  grid-template-columns: 28px 1fr 28px;
  gap: 10px;
  align-items: center;
  padding: 8px 10px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
}
.ws-nav-row--child {
  background: var(--color-surface);
  margin-left: 24px;
}
.ws-nav-order { display: flex; flex-direction: column; gap: 2px; }
.ws-nav-arrow {
  height: 14px;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--color-mute);
  font-size: 9px;
  line-height: 1;
  cursor: pointer;
}
.ws-nav-arrow:hover:not(:disabled) { background: var(--color-hairline); color: var(--color-ink); }
.ws-nav-arrow:disabled { opacity: 0.3; cursor: not-allowed; }

.ws-nav-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr);
  gap: 8px;
  min-width: 0;
}
.ws-nav-input {
  width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--color-hairline);
  border-radius: 8px;
  font-family: var(--font-body);
  font-size: 13px;
  background: transparent;
  color: var(--color-ink);
}
.ws-nav-input:focus { outline: none; border-color: var(--color-ink); background: #fff; }

.ws-nav-remove {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: var(--color-mute);
  font-size: 18px;
  line-height: 1;
  cursor: pointer;
}
.ws-nav-remove:hover { background: var(--color-hairline); color: var(--color-danger); }

.ws-nav-children { display: flex; flex-direction: column; gap: 6px; margin-top: 2px; }
.ws-nav-add-child {
  align-self: flex-start;
  margin-left: 28px;
  padding: 4px 10px;
  border: 1px dashed var(--color-hairline);
  border-radius: 8px;
  background: transparent;
  font-family: var(--font-body);
  font-size: 11px;
  color: var(--color-fog);
  cursor: pointer;
}
.ws-nav-add-child:hover { color: var(--color-ink); border-color: var(--color-ink); background: var(--color-surface); }

.ws-provider-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 8px; margin-bottom: 16px; }
.ws-provider { padding: 14px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 10px; cursor: pointer; text-align: left; }
.ws-provider.is-active { border-color: var(--color-ink); background: var(--color-accent-soft); }
.ws-provider__label { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); }
.ws-provider__hint { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); margin-top: 2px; }

.ws-hint { font-family: var(--font-body); font-size: 13px; color: var(--color-graphite); line-height: 1.5; margin: 0 0 14px; }
.ws-form { display: flex; flex-direction: column; gap: 14px; }
.ws-form-field { display: flex; flex-direction: column; gap: 6px; }
.ws-form-field__label { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); }
.ws-form-field input { padding: 10px 12px; border: 1px solid var(--color-hairline); border-radius: 8px; font-family: var(--font-body); font-size: 13px; color: var(--color-ink); background: #fff; }
.ws-form-field input:focus { outline: none; border-color: var(--color-ink); }
.ws-check { display: flex; align-items: center; gap: 8px; font-family: var(--font-body); font-size: 13px; color: var(--color-graphite); }
.ws-modal-btn { padding: 9px 16px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; border: 0; display: inline-flex; align-items: center; gap: 6px; }
.ws-modal-btn--primary { background: var(--color-ink); color: #fff; }
.ws-modal-btn--primary:hover:not(:disabled) { background: var(--color-graphite); }
.ws-modal-btn--primary:disabled { opacity: 0.5; cursor: not-allowed; }
.ws-modal-btn--outline { background: transparent; color: var(--color-ink); border: 1px solid var(--color-hairline); }
.ws-modal-btn--danger { background: var(--color-danger); color: #fff; }
.ws-modal-btn--danger:hover:not(:disabled) { background: color-mix(in srgb, var(--color-danger) 85%, #000); }
.ws-modal-btn--danger:disabled { opacity: 0.5; cursor: not-allowed; }

.ws-hint--muted { color: var(--color-fog); font-size: 12px; }

/* Subdomain inline editor ─────────────────────────────────────── */
.ws-sub-editor { display: flex; flex-direction: column; gap: 14px; margin-top: 16px; }
.ws-sub-editor__field { display: flex; flex-direction: column; gap: 8px; }
.ws-sub-editor__input-wrap {
  display: flex;
  align-items: stretch;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  background: #fff;
  overflow: hidden;
  transition: border-color 120ms ease, box-shadow 120ms ease;
}
.ws-sub-editor__input-wrap:focus-within {
  border-color: var(--color-ink);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-ink) 8%, transparent);
}
.ws-sub-editor__input {
  flex: 1;
  min-width: 0;
  padding: 10px 12px;
  border: 0;
  background: transparent;
  font-family: var(--font-body);
  font-size: 14px;
  color: var(--color-ink);
}
.ws-sub-editor__input:focus { outline: none; }
.ws-sub-editor__suffix {
  display: inline-flex;
  align-items: center;
  padding: 0 14px;
  background: var(--color-surface);
  border-left: 1px solid var(--color-hairline);
  font-family: var(--font-mono);
  font-size: 13px;
  color: var(--color-graphite);
  white-space: nowrap;
}
.ws-sub-editor__status {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-family: var(--font-body);
  font-size: 12px;
}
.ws-sub-editor__status--ok { color: var(--color-ok, #16A34A); }
.ws-sub-editor__status--muted { color: var(--color-fog); }
.ws-sub-editor__status--bad { color: var(--color-danger); }
.ws-sub-editor__dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: currentColor;
}
.ws-sub-editor__spin {
  width: 10px;
  height: 10px;
  border-radius: 999px;
  border: 1.5px solid color-mix(in srgb, currentColor 30%, transparent);
  border-top-color: currentColor;
  animation: ws-sub-spin 700ms linear infinite;
}
@keyframes ws-sub-spin { to { transform: rotate(360deg); } }
.ws-sub-editor__error {
  color: var(--color-danger);
  font-family: var(--font-body);
  font-size: 12px;
  padding: 8px 12px;
  background: color-mix(in srgb, var(--color-danger) 8%, transparent);
  border-radius: 8px;
}
.ws-sub-editor__actions { display: inline-flex; gap: 10px; align-self: flex-end; }

@media (max-width: 900px) {
  .ws-colours, .ws-upload-grid { grid-template-columns: 1fr; }
  .ws-palette-presets { grid-template-columns: repeat(3, 1fr); }
  .ws-palette-preview { grid-template-columns: 1fr; }
  .ws-palette-tokens { grid-template-columns: 1fr; }
  .ws-theme-presets { grid-template-columns: repeat(3, 1fr); }
  .ws-theme-preview { grid-template-columns: 1fr; }
  .ws-theme-tokens { grid-template-columns: 1fr; }
}
</style>
