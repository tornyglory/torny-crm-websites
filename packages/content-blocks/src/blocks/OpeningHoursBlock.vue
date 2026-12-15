<script setup lang="ts">
/**
 * Opening hours + contact editorial block — Paper "Trading Hours +
 * Contact · Desktop". Two-column asymmetric layout: left is an editorial
 * eyebrow + display heading + descriptor + phone CTA; right stacks a
 * live "Open now" chip over a 7-day hours table and two contact cards
 * (Find us + Email). See `docs/backend-briefs/155-opening-hours-block.md`.
 *
 * Reads `ctx.contact`, `ctx.hours`, and `ctx.timezone` from BlockContext
 * by default — the block renders real data for live sites without admin
 * work. Each prop is independently overrideable so a club can tune the
 * CTA label without rewriting their hours, and vice versa. In the CRM
 * preview (where ctx.hours is missing) the block seeds a placeholder
 * week so admins see the layout before Settings → Hours is wired.
 *
 * The "Open now" status is CLIENT-COMPUTED from the hours array using
 * `Intl.DateTimeFormat` with the club's IANA timezone — the chip shows
 * clubhouse wall-clock state, not the viewer's local time. The chip
 * paints only AFTER mount to avoid SSR/client tz drift (SSR skips it
 * and hydration fills it in).
 */
import { computed, inject, isRef, onBeforeUnmount, onMounted, ref, type Ref } from 'vue'
import {
  BLOCK_CONTEXT_KEY,
  type BlockContext,
  type OpeningHoursProps,
  type OpeningHoursOverrideRow,
} from '../types'

const props = withDefaults(defineProps<OpeningHoursProps>(), {
  tone: 'light',
  background: 'ground',
  eyebrow: 'VISIT THE CLUB',
  heading: "We're open — come on down.",
  description:
    "Trading hours below, address next door, and a phone that a human actually answers. Whatever you need — a visit, a booking, a question — this is where to start.",
  hourFormat: '12h',
  hideStatus: false,
  hideEmail: false,
  hideAddress: false,
})

const bgClass = computed(() => `oh--bg-${props.background}`)

const ctxRef = inject<Ref<BlockContext> | BlockContext | null>(BLOCK_CONTEXT_KEY, null)
const ctx = computed<BlockContext | null>(() => {
  if (!ctxRef) return null
  return isRef(ctxRef) ? ctxRef.value : ctxRef
})

const contact = computed(() => ctx.value?.contact ?? {})
const clubTz = computed<string | null>(() => ctx.value?.timezone ?? null)

/** A seven-day placeholder used in the CRM preview where no live hours
 *  data is available. 11am-10pm with Monday closed — deliberately plain
 *  so admins read it as "sample, not real". */
type DayKey = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'
const PLACEHOLDER_HOURS: Array<{
  day: DayKey
  is_open: boolean
  open: string | null
  close: string | null
}> = [
  { day: 'mon', is_open: false, open: null, close: null },
  { day: 'tue', is_open: true, open: '11:00', close: '22:00' },
  { day: 'wed', is_open: true, open: '11:00', close: '22:00' },
  { day: 'thu', is_open: true, open: '11:00', close: '22:00' },
  { day: 'fri', is_open: true, open: '11:00', close: '23:00' },
  { day: 'sat', is_open: true, open: '10:00', close: '23:00' },
  { day: 'sun', is_open: true, open: '10:00', close: '21:00' },
]

/** Canonical internal day shape — profile rows carry a `windows` array
 *  (brief 167 §3), clubwide + override rows carry single `open`/`close`.
 *  We normalise everything to `windows` so the renderer + open-now chip
 *  work on one shape regardless of source. */
interface CanonicalDayRow {
  is_open: boolean
  windows: Array<{ open: string | null; close: string | null }>
}

function wrapSingle(open: string | null, close: string | null): Array<{ open: string | null; close: string | null }> {
  return [{ open, close }]
}

/** Brief 167 — a named profile wins over clubwide when the admin has
 *  picked one AND the slug resolves against the ctx map. Unknown slug
 *  falls through to clubwide so a renamed / deleted profile degrades
 *  gracefully rather than rendering the placeholder. Returns rows in the
 *  canonical windows shape. */
const liveHours = computed<Array<{ day: DayKey } & CanonicalDayRow>>(() => {
  const slug = props.hoursProfile ?? null
  if (slug) {
    const profileRows = ctx.value?.hoursProfiles?.[slug]
    if (profileRows && profileRows.length > 0) {
      return profileRows.map((r) => ({
        day: r.day as DayKey,
        is_open: r.is_open,
        windows: r.is_open
          ? (r.windows ?? []).map((w) => ({ open: w.open, close: w.close }))
          : [],
      }))
    }
  }
  const incoming = ctx.value?.hours
  if (incoming && incoming.length > 0) {
    return incoming.map((r) => ({
      day: r.day as DayKey,
      is_open: r.is_open,
      windows: r.is_open ? wrapSingle(r.open, r.close) : [],
    }))
  }
  return PLACEHOLDER_HOURS.map((r) => ({
    day: r.day,
    is_open: r.is_open,
    windows: r.is_open ? wrapSingle(r.open, r.close) : [],
  }))
})

// ── Hours formatting ──────────────────────────────────────────
const WEEK: Array<{ day: DayKey; label: string; fullLabel: string }> = [
  { day: 'mon', label: 'MON', fullLabel: 'Monday' },
  { day: 'tue', label: 'TUE', fullLabel: 'Tuesday' },
  { day: 'wed', label: 'WED', fullLabel: 'Wednesday' },
  { day: 'thu', label: 'THU', fullLabel: 'Thursday' },
  { day: 'fri', label: 'FRI', fullLabel: 'Friday' },
  { day: 'sat', label: 'SAT', fullLabel: 'Saturday' },
  { day: 'sun', label: 'SUN', fullLabel: 'Sunday' },
]

/** Merges the resolved base hours with `props.hoursOverride` day-by-day.
 *  Override row wins when present; else the base row wins. Overrides are
 *  single-window (brief 155) — wrapped into the canonical windows shape
 *  so the renderer + open-now chip work uniformly. Brief 155 §4.1 + §5,
 *  brief 167 §5.1. */
const hoursByDay = computed(() => {
  const map = new Map<DayKey, CanonicalDayRow>()
  for (const row of liveHours.value) {
    map.set(row.day, { is_open: row.is_open, windows: row.windows })
  }
  for (const row of props.hoursOverride ?? []) {
    map.set(row.day, {
      is_open: row.is_open,
      windows: row.is_open ? wrapSingle(row.open, row.close) : [],
    })
  }
  return map
})

/** Trim seconds and left-pad hour so comparisons are lexicographic-safe. */
function normalizeHHMM(h: string | null): string | null {
  if (!h) return null
  const parts = h.split(':')
  const hh = parts[0] ?? ''
  const mm = parts[1] ?? '00'
  if (hh === '' || Number.isNaN(Number(hh))) return null
  return `${hh.padStart(2, '0')}:${mm.padStart(2, '0')}`
}

/** Brief §3.2 — clubs engrave `close: "00:00"` to mean "midnight at the
 *  end of today". Rewrite to `"24:00"` so simple string / minutes
 *  comparison against the clubhouse clock works. A real Fri-01:00
 *  rollover isn't supported (brief §3.2). */
function normalizeCloseForCompare(close: string | null): string | null {
  const n = normalizeHHMM(close)
  return n === '00:00' ? '24:00' : n
}

function clockToMinutes(h: string | null): number | null {
  const n = normalizeHHMM(h)
  if (!n) return null
  const parts = n.split(':')
  const hh = Number(parts[0])
  const mm = Number(parts[1] ?? '0')
  if (Number.isNaN(hh) || Number.isNaN(mm)) return null
  return hh * 60 + mm
}

/** "10 PM" / "5:30 PM" — brief §3.3 default. Minute omitted on `:00`. */
function format12(h: string | null): string {
  const n = normalizeHHMM(h)
  if (!n) return ''
  // Render "24:00" as "midnight" so the chip doesn't say "12 AM" and
  // confuse admins who wrote "00:00" meaning end-of-day.
  if (n === '24:00') return 'midnight'
  const parts = n.split(':')
  const hh = Number(parts[0])
  const mm = Number(parts[1] ?? '0')
  const period = hh >= 12 && hh < 24 ? 'PM' : 'AM'
  const hour12 = hh % 12 === 0 ? 12 : hh % 12
  const minutes = mm === 0 ? '' : `:${mm.toString().padStart(2, '0')}`
  return `${hour12}${minutes} ${period}`
}

/** "22:00" / "11:00" — brief §3.3 24h toggle. */
function format24(h: string | null): string {
  const n = normalizeHHMM(h)
  if (!n) return ''
  return n === '24:00' ? '00:00' : n
}

/** Routes to format12 or format24 based on the admin's hourFormat pick. */
function formatHour(h: string | null): string {
  return props.hourFormat === '24h' ? format24(h) : format12(h)
}

/** The row-display value (left mono day lane, right tabular-nums lane)
 *  for a given day. "Closed" when the row is closed. Multi-window days
 *  (brief 167 §5.1 — bistro lunch + dinner) render comma-separated:
 *  `12 PM — 2:30 PM, 5:30 PM — 9 PM`. */
function timeValueForRow(day: DayKey): { text: string; closed: boolean } {
  const row = hoursByDay.value.get(day)
  if (!row || !row.is_open || row.windows.length === 0) return { text: 'Closed', closed: true }
  const parts: string[] = []
  for (const w of row.windows) {
    const open = formatHour(w.open)
    const close = formatHour(w.close)
    if (!open || !close) continue
    parts.push(`${open} — ${close}`)
  }
  if (parts.length === 0) return { text: 'Open', closed: false }
  return { text: parts.join(', '), closed: false }
}

function dayLabelForRow(day: DayKey): string {
  return WEEK.find((w) => w.day === day)?.label ?? day.toUpperCase()
}

// ── Live "Open now" status (brief §3) ──────────────────────────
/** SSR-safe mount gate — the chip reads `new Date()` which disagrees
 *  across server/client, so we paint nothing on the first render and
 *  fill in post-hydration. Brief §5 "SSR context" edge case. */
const mounted = ref(false)
/** Ticks every minute so the chip rolls over at open/close boundaries
 *  without a page refresh. Started in `onMounted` (brief §3.1). */
const nowTick = ref(0)
let tickHandle: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  mounted.value = true
  nowTick.value = Date.now()
  tickHandle = setInterval(() => { nowTick.value = Date.now() }, 60_000)
})
onBeforeUnmount(() => {
  if (tickHandle) clearInterval(tickHandle)
})

/** Hide the chip when nothing driving it exists (no profile hit, no
 *  ctx.hours, no overrides) — otherwise we'd render placeholder data
 *  in prod. */
const hasLiveHoursSource = computed<boolean>(() => {
  const slug = props.hoursProfile ?? null
  if (slug) {
    const profileRows = ctx.value?.hoursProfiles?.[slug]
    if (profileRows && profileRows.length > 0) return true
  }
  const incoming = ctx.value?.hours
  if (incoming && incoming.length > 0) return true
  if ((props.hoursOverride ?? []).length > 0) return true
  return false
})

/** Find the first window today whose open ≤ now < close. Returns the
 *  matching window or null if `now` is outside every window today. */
function findCurrentWindow(
  windows: Array<{ open: string | null; close: string | null }>,
  nowMin: number,
): { open: string | null; close: string | null } | null {
  for (const w of windows) {
    const openMin = clockToMinutes(w.open)
    const closeMin = clockToMinutes(normalizeCloseForCompare(w.close))
    if (openMin == null || closeMin == null) continue
    if (nowMin >= openMin && nowMin < closeMin) return w
  }
  return null
}

/** Find the next window today whose open > nowMin. Returns null if the
 *  day is finished. Caller walks forward days when this returns null. */
function findNextWindowToday(
  windows: Array<{ open: string | null; close: string | null }>,
  nowMin: number,
): { open: string | null; close: string | null } | null {
  let best: { open: string | null; close: string | null } | null = null
  let bestMin = Number.POSITIVE_INFINITY
  for (const w of windows) {
    const openMin = clockToMinutes(w.open)
    if (openMin == null) continue
    if (openMin > nowMin && openMin < bestMin) {
      bestMin = openMin
      best = w
    }
  }
  return best
}

const DAY_ORDER: DayKey[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

interface StatusInfo {
  isOpen: boolean
  label: string
}

/** Resolve clubhouse-timezone wall-clock. Uses Intl.DateTimeFormat;
 *  on failure (bad tz name, no Intl support) falls back to the
 *  browser's local wall-clock so the chip still works defensively.
 *  Warns once in dev when the tz is invalid. Brief §3 + §5. */
let warnedBadTz = false
function clubhouseWallClock(): { dayIdx: number; minutes: number } {
  const tz = clubTz.value
  const nowDate = nowTick.value ? new Date(nowTick.value) : new Date()
  if (tz) {
    try {
      const fmt = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
      const parts = fmt.formatToParts(nowDate)
      const weekday = parts.find((p) => p.type === 'weekday')?.value ?? ''
      const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '0'
      const minuteStr = parts.find((p) => p.type === 'minute')?.value ?? '0'
      const WEEKDAY_IDX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }
      const dayIdx = WEEKDAY_IDX[weekday] ?? nowDate.getDay()
      // Intl's en-US 2-digit hour renders midnight as "24" (not "00")
      // under hour12:false — normalise to 0 so clockToMinutes stays
      // consistent with the DB shape ("00:00" = start of day).
      const rawHour = Number(hourStr)
      const hh = rawHour === 24 ? 0 : rawHour
      const mm = Number(minuteStr)
      return { dayIdx, minutes: hh * 60 + mm }
    } catch {
      if (!warnedBadTz && typeof console !== 'undefined' && (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV) {
        console.warn(`[OpeningHoursBlock] Unknown IANA timezone "${tz}" — falling back to viewer's local time.`)
        warnedBadTz = true
      }
    }
  }
  return { dayIdx: nowDate.getDay(), minutes: nowDate.getHours() * 60 + nowDate.getMinutes() }
}

const openStatus = computed<StatusInfo | null>(() => {
  if (!mounted.value) return null              // Brief §5 — SSR skip.
  if (props.hideStatus) return null
  if (!hasLiveHoursSource.value) return null

  const { dayIdx, minutes: nowMin } = clubhouseWallClock()
  const todayKey = DAY_ORDER[dayIdx] ?? 'mon'
  const row = hoursByDay.value.get(todayKey)

  if (row && row.is_open && row.windows.length > 0) {
    // Any open window right now? Brief 167 bistro case: lunch 12–2:30
    // + dinner 5:30–9. At 1 PM we're "Open · closes 2:30 PM"; at 3 PM
    // we're "Closed · opens today 5:30 PM"; at 10 PM we walk forward.
    const current = findCurrentWindow(row.windows, nowMin)
    if (current) {
      return { isOpen: true, label: `Open now · closes ${formatHour(current.close)}` }
    }
    const nextToday = findNextWindowToday(row.windows, nowMin)
    if (nextToday) {
      return { isOpen: false, label: `Closed · opens today ${formatHour(nextToday.open)}` }
    }
  }
  // Walk forwards up to 7 days to find the next opening — first window
  // of the first open future day.
  for (let offset = 1; offset <= 7; offset += 1) {
    const futureKey = DAY_ORDER[(dayIdx + offset) % 7] ?? 'mon'
    const futureRow = hoursByDay.value.get(futureKey)
    if (futureRow && futureRow.is_open && futureRow.windows.length > 0) {
      const firstWindow = futureRow.windows[0]
      if (firstWindow && firstWindow.open) {
        const label = WEEK.find((w) => w.day === futureKey)?.fullLabel ?? futureKey
        return {
          isOpen: false,
          label: `Closed · opens ${label} ${formatHour(firstWindow.open)}`,
        }
      }
    }
  }
  // Brief §3.4 — no day in the next 7 is open. No second clause.
  return { isOpen: false, label: 'Closed · check back soon' }
})

// ── Phone / email / address derivation ────────────────────────
/** Strip spaces + punctuation for the tel: href — "+64 4 555 1234" →
 *  "+6445551234". */
function telHref(raw: string | null | undefined): string {
  const s = (raw ?? '').replace(/[^\d+]/g, '')
  return s ? `tel:${s}` : ''
}

const phoneLabel = computed<string>(() => {
  if (props.phoneLabel && props.phoneLabel.trim()) return props.phoneLabel
  return contact.value.phone ?? ''
})
const phoneHref = computed<string>(() => {
  if (props.phoneHref && props.phoneHref.trim()) return props.phoneHref
  return telHref(contact.value.phone)
})
const hasPhone = computed<boolean>(() => phoneLabel.value.length > 0 && phoneHref.value.length > 0)

const emailLabel = computed<string>(() => {
  if (props.emailLabel && props.emailLabel.trim()) return props.emailLabel
  return contact.value.email ?? ''
})
const emailHref = computed<string>(() => {
  if (props.emailHref && props.emailHref.trim()) return props.emailHref
  if (contact.value.email) return `mailto:${contact.value.email}`
  return ''
})
const hasEmail = computed<boolean>(() => !props.hideEmail && emailLabel.value.length > 0)

const addressLines = computed<string[]>(() => {
  if (props.addressLines && props.addressLines.length > 0) {
    return props.addressLines.filter((l) => l && l.trim().length > 0)
  }
  const raw = contact.value.address ?? ''
  if (!raw) return []
  return raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
})
const hasAddress = computed<boolean>(() => !props.hideAddress && addressLines.value.length > 0)

/** Brief §2.1 edge case — show "Get directions →" only when the backend
 *  surfaces a `google_maps_url`. Lat/lng-only fallback is a future brief. */
const directionsHref = computed<string | null>(() => contact.value.google_maps_url ?? null)
</script>

<template>
  <section class="oh" :class="bgClass" :data-block-tone="tone">
    <div class="oh__inner">
      <!-- Left column — editorial headline + phone CTA -->
      <div class="oh__left">
        <div v-if="eyebrow" class="oh__eyebrow">
          <span class="oh__eyebrow-dot" />
          <span>{{ eyebrow }}</span>
        </div>
        <h2 v-if="heading" class="oh__heading" :data-sh="headingSize">{{ heading }}</h2>
        <p v-if="description" class="oh__description">{{ description }}</p>

        <a v-if="hasPhone" class="oh__phone" :href="phoneHref">
          <span class="oh__phone-icon" aria-hidden="true">
            <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 4h3l2 4-2 1.5c1 2 3 4 5 5L13 12.5l4 2v3c0 1-.8 1.5-1.5 1.5C9 19 3 13 3 5.5 3 4.8 3.5 4 4 4z" />
            </svg>
          </span>
          <span class="oh__phone-label">{{ phoneLabel }}</span>
        </a>
      </div>

      <!-- Right column — status chip, hours table, contact cards -->
      <div class="oh__right">
        <div
          v-if="openStatus"
          class="oh__status"
          :class="{ 'oh__status--open': openStatus.isOpen, 'oh__status--closed': !openStatus.isOpen }"
        >
          <span class="oh__status-dot" />
          <span>{{ openStatus.label }}</span>
        </div>

        <div class="oh__divider" />

        <div class="oh__trading-label">TRADING HOURS</div>

        <ul class="oh__hours">
          <li
            v-for="d in WEEK"
            :key="d.day"
            class="oh__row"
            :class="{ 'oh__row--closed': timeValueForRow(d.day).closed }"
          >
            <span class="oh__row-day">{{ dayLabelForRow(d.day) }}</span>
            <span class="oh__row-time">{{ timeValueForRow(d.day).text }}</span>
          </li>
        </ul>

        <div class="oh__divider" />

        <div v-if="hasAddress || hasEmail" class="oh__contact-grid">
          <div v-if="hasAddress" class="oh__contact-cell">
            <div class="oh__cell-label">FIND US</div>
            <address class="oh__cell-body">
              <span v-for="(line, li) in addressLines" :key="li" class="oh__cell-line">{{ line }}</span>
            </address>
            <a
              v-if="directionsHref"
              class="oh__cell-link"
              :href="directionsHref"
              target="_blank"
              rel="noopener"
            >
              Get directions
              <span aria-hidden="true">→</span>
            </a>
          </div>
          <div v-if="hasEmail" class="oh__contact-cell">
            <div class="oh__cell-label">EMAIL</div>
            <a v-if="emailHref" class="oh__cell-body oh__cell-body--link" :href="emailHref">{{ emailLabel }}</a>
            <span v-else class="oh__cell-body">{{ emailLabel }}</span>
            <span v-if="emailFootnote" class="oh__cell-footnote">{{ emailFootnote }}</span>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
/* ── Container ─────────────────────────────────────────────────
   Full-bleed outer; inner grid sits at the shared 1200/1280px
   content width. Padding reads section density + the escape
   formula every block uses, so vertical rhythm scales with the
   theme + the block aligns with the nav / footer gutter. */
.oh {
  width: 100vw;
  margin-left: calc(50% - 50vw);
  margin-right: calc(50% - 50vw);
  padding: var(--section-density, 96px) max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
  box-sizing: border-box;
  color: var(--text-primary);
}
.oh--bg-ground  { background: var(--surface-page); }
.oh--bg-surface { background: var(--surface-raised); }

.oh__inner {
  max-width: var(--container-content, 1200px);
  margin: 0 auto;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 80px;
  align-items: start;
}

/* ── Left column ──────────────────────────────────────────────
   Editorial — eyebrow, display heading, body copy, phone CTA. */
.oh__left { display: flex; flex-direction: column; gap: 24px; }

.oh__eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: var(--text-muted);
  text-transform: uppercase;
}
.oh__eyebrow-dot {
  width: 6px; height: 6px;
  border-radius: var(--radius-pill, 999px);
  background: var(--accent);
  flex-shrink: 0;
}

/* NO font-size on .oh__heading — the shared [data-sh] rule in
   section-heading-size.css wins with !important. Baseline below
   is a defensive fallback only used when no headingSize is set.
   No max-width — a tight ch cap forced awkward 3-line wraps on
   short clubhouse copy; let the column width breathe instead. */
.oh__heading {
  font-family: var(--font-display);
  font-weight: 600;
  line-height: 1.02;
  letter-spacing: -0.02em;
  margin: 0;
  color: var(--text-primary);
}

.oh__description {
  font-family: var(--font-body);
  font-size: 18px;
  line-height: 1.55;
  color: var(--text-muted);
  margin: 0;
}

/* Phone CTA — pill button with phone icon + number as the label. */
.oh__phone {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 16px 24px;
  margin-top: 8px;
  background: var(--accent);
  color: var(--accent-ink, #fff);
  border-radius: var(--btn-radius, var(--radius-pill, 999px));
  font-family: var(--font-body);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 0;
  text-decoration: none;
  transition: background 150ms ease, transform 150ms ease;
}
.oh__phone:hover { background: var(--accent-strong, var(--accent)); transform: translateY(-1px); }
.oh__phone:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--accent) 35%, transparent);
}
.oh__phone-icon { display: inline-flex; align-items: center; justify-content: center; }
.oh__phone-label { letter-spacing: 0; }

/* ── Right column ──────────────────────────────────────────────
   Live status chip, hairline, TRADING HOURS mono label, 7-day
   table, hairline, FIND US + EMAIL contact grid. */
.oh__right { display: flex; flex-direction: column; gap: 24px; }

.oh__status {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 10px;
  padding: 10px 18px;
  border-radius: var(--radius-pill, 999px);
  font-family: var(--font-body);
  font-size: 14px;
  font-weight: 600;
  letter-spacing: 0;
}
/* Open chip — outlined mint pill (feature colour; stays constant
   across themes). The dark feature-mint drives the border + dot;
   the body sits on the page surface so the pill reads as a badge,
   not a flag. Closed chip stays filled-muted so the two states
   feel structurally different at a glance. */
.oh__status--open {
  background: transparent;
  color: var(--color-feature-mint-strong, #15803D);
  border: 1.5px solid var(--color-feature-mint, #16A34A);
}
.oh__status--closed {
  background: var(--surface-raised);
  color: var(--text-muted);
  border: 1.5px solid transparent;
}
.oh__status-dot {
  width: 8px; height: 8px;
  border-radius: var(--radius-pill, 999px);
  background: var(--text-muted);
}
.oh__status--open .oh__status-dot {
  background: var(--color-feature-mint, #16A34A);
}

.oh__divider {
  height: 1px;
  background: var(--border);
  width: 100%;
}

.oh__trading-label {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: var(--text-muted);
  text-transform: uppercase;
}

.oh__hours {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 0;
}
.oh__row {
  display: grid;
  grid-template-columns: 120px 1fr;
  align-items: baseline;
  gap: 24px;
  padding: 14px 0;
  border-bottom: 1px solid var(--border);
}
.oh__row:last-child { border-bottom: 0; }
.oh__row-day {
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: var(--text-primary);
  text-transform: uppercase;
}
.oh__row-time {
  font-family: var(--font-body);
  font-size: 15px;
  font-weight: 500;
  color: var(--text-primary);
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.oh__row--closed .oh__row-day { color: var(--text-muted); }
.oh__row--closed .oh__row-time {
  color: var(--text-muted);
  font-style: normal;
}

/* Contact grid — Find us / Email split evenly. */
.oh__contact-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 32px;
}
.oh__contact-cell { display: flex; flex-direction: column; gap: 8px; }
.oh__cell-label {
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: var(--text-muted);
  text-transform: uppercase;
}
.oh__cell-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-family: var(--font-body);
  font-size: 15px;
  font-weight: 500;
  line-height: 1.5;
  color: var(--text-primary);
  font-style: normal;
}
.oh__cell-line { display: block; }
.oh__cell-body--link {
  text-decoration: none;
  color: var(--text-primary);
  border-bottom: 1px solid color-mix(in oklab, var(--text-primary) 30%, transparent);
  padding-bottom: 1px;
  align-self: flex-start;
}
.oh__cell-body--link:hover {
  border-bottom-color: var(--text-primary);
}
.oh__cell-footnote {
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--text-muted);
  margin-top: 4px;
}
.oh__cell-link {
  align-self: flex-start;
  margin-top: 6px;
  font-family: var(--font-body);
  font-size: 13px;
  font-weight: 600;
  color: var(--accent);
  text-decoration: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.oh__cell-link:hover { color: var(--accent-strong, var(--accent)); }

/* ── Mobile breakpoints ───────────────────────────────────────
   1023px: stack to a single column. 639px: tighten horizontal
   padding; shrink the day lane so the row doesn't wrap. */
@media (max-width: 1023px) {
  .oh__inner {
    grid-template-columns: 1fr;
    gap: 56px;
  }
  .oh__heading { max-width: none; }
  .oh__description { max-width: none; }
}

@media (max-width: 639px) {
  .oh {
    padding-left: 20px;
    padding-right: 20px;
  }
  .oh__inner { gap: 48px; }
  .oh__row {
    grid-template-columns: 88px 1fr;
    gap: 16px;
    padding: 12px 0;
  }
  .oh__row-time { font-size: 14px; }
  .oh__contact-grid {
    grid-template-columns: 1fr;
    gap: 24px;
  }
  .oh__phone { width: 100%; justify-content: center; }
}
</style>
