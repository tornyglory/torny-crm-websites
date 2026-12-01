<script setup lang="ts">
/**
 * Honour-board bulk import wizard — client-side prototype.
 *
 * Brief 127 is "proposed" (no backend endpoints yet). This view ships
 * steps 1 + 2 end-to-end (upload + column mapping) and stubs steps 3–5:
 * it assembles the §4.1 JSON payload the backend will eventually receive
 * and renders it so the owner can audit the shape without us posting to
 * a URL that doesn't exist.
 *
 * When the backend ships, the stubbed step 4/5 can be swapped for real
 * `honourBoardImport.preview()` / `.commit()` calls.
 */
import { ref, computed, watch, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { useClubStore } from '@/stores/club'
import { honourBoard, ApiError, type HonourCategory } from '@torny/api-client'

const router = useRouter()
// Target the *currently selected* club from the shell's club switcher.
// Using the first owner/admin club from auth.user.clubs is wrong here:
// a multi-club admin who switches into Naenae should get Naenae's
// categories, not Daylesford's (which was the first row in the list).
const club = useClubStore()
const targetClubId = computed<number | null>(() => club.current?.id ?? null)
const targetClubName = computed<string>(() => club.current?.name ?? 'your club')

type WizardStep = 1 | 2 | 3 | 4
type ImportMode = 'wide' | 'long'

interface ParsedRow {
  rowNumber: number
  values: string[]
}

// Fixed Torny fields the wizard always needs a column for. Player / position
// slots are expanded dynamically — see `playerSlots` below.
type CoreField =
  | 'category'
  | 'year'
  | 'awardedAt'
  | 'note'
  | 'runnerUp'
  | 'score'
  | 'entryKey'       // long mode only
  | 'playerSingle'   // long mode only — one player column per row
  | 'positionSingle' // long mode only — one position column per row

const step = ref<WizardStep>(1)
const mode = ref<ImportMode>('wide')
const rawCsv = ref('')
const originalFilename = ref<string | null>(null)
const parsedHeaders = ref<string[]>([])
const parsedRows = ref<ParsedRow[]>([])
const parseError = ref<string | null>(null)

const coreMapping = ref<Record<CoreField, number | null>>({
  category: null,
  year: null,
  awardedAt: null,
  note: null,
  runnerUp: null,
  score: null,
  entryKey: null,
  playerSingle: null,
  positionSingle: null,
})

// Wide mode: parallel arrays of column indices for Player N / Position N.
// Length grows to however many Player columns were detected in the CSV
// (brief §3.1 — no hardcoded ceiling, cricket XI gets 11 slots).
interface PlayerSlot {
  playerCol: number | null
  positionCol: number | null
}
const playerSlots = ref<PlayerSlot[]>([])

// ── CSV parsing ────────────────────────────────────────────────
function parseCsvRow(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (inQuotes) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++ }
      else if (c === '"') inQuotes = false
      else cur += c
    } else {
      if (c === '"') inQuotes = true
      else if (c === ',') { out.push(cur.trim()); cur = '' }
      else cur += c
    }
  }
  out.push(cur.trim())
  return out
}

function parseCsv(text: string) {
  parseError.value = null
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0)
  if (lines.length < 2) {
    parseError.value = 'CSV needs at least a header row and one data row.'
    parsedHeaders.value = []
    parsedRows.value = []
    return
  }
  const headers = parseCsvRow(lines[0]!)
  const rows: ParsedRow[] = []
  for (let i = 1; i < lines.length; i++) {
    rows.push({ rowNumber: i + 1, values: parseCsvRow(lines[i]!) })
  }
  parsedHeaders.value = headers
  parsedRows.value = rows
  autoMap(headers)
}

function autoMap(headers: string[]) {
  const lower = headers.map((h) => h.toLowerCase())
  const find = (patterns: string[]): number | null => {
    for (let i = 0; i < lower.length; i++) {
      const h = lower[i]!
      if (patterns.some((p) => h.includes(p))) return i
    }
    return null
  }

  coreMapping.value = {
    category: find(['category']),
    year: find(['year']),
    awardedAt: find(['awarded', 'date']),
    note: find(['note', 'comment']),
    runnerUp: find(['runner', 'runners-up', 'runnerup']),
    score: find(['score']),
    entryKey: find(['entry key', 'entry id', 'team', 'squad']),
    playerSingle: find(['player']),
    positionSingle: find(['position']),
  }

  if (mode.value === 'wide') {
    // Brief §3.1 — detect "Player 1", "Player 2", … up to whatever N is in
    // the sheet. Paired with "Position N" when present at the same index.
    const playerRe = /^player\s*(\d+)$/i
    const positionRe = /^position\s*(\d+)$/i
    const slotMap = new Map<number, PlayerSlot>()
    headers.forEach((h, idx) => {
      const pm = h.match(playerRe)
      const qm = h.match(positionRe)
      if (pm) {
        const n = Number(pm[1])
        const slot = slotMap.get(n) ?? { playerCol: null, positionCol: null }
        slot.playerCol = idx
        slotMap.set(n, slot)
      } else if (qm) {
        const n = Number(qm[1])
        const slot = slotMap.get(n) ?? { playerCol: null, positionCol: null }
        slot.positionCol = idx
        slotMap.set(n, slot)
      }
    })
    const ordered = [...slotMap.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1])
    playerSlots.value = ordered.length
      ? ordered
      : [{ playerCol: find(['player', 'name']), positionCol: find(['position']) }]
  } else {
    playerSlots.value = []
  }
}

function handlePasteChange(e: Event) {
  const value = (e.target as HTMLTextAreaElement).value
  rawCsv.value = value
  originalFilename.value = null
  if (value.trim()) parseCsv(value)
}

function readFile(file: File) {
  const reader = new FileReader()
  reader.onload = () => {
    const text = reader.result as string
    rawCsv.value = text
    originalFilename.value = file.name
    parseCsv(text)
  }
  reader.readAsText(file)
}

function handleFileUpload(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (file) readFile(file)
}

function handleDrop(e: DragEvent) {
  e.preventDefault()
  const file = e.dataTransfer?.files?.[0]
  if (file) readFile(file)
}

/** CSV-escape a value — quote if it contains comma, quote, or newline. */
function csvCell(value: string): string {
  if (/[",\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`
  return value
}

/** Build a sample CSV that uses the club's real categories (preset-seeded
 *  + any custom categories added via brief 128's format editor) so the
 *  owner sees the exact category spellings they should be using. Falls
 *  back to generic placeholders when the club has no categories yet. */
function buildSampleCsv(): string {
  // Pick up to three of the club's categories; stable ordering by
  // sort_order so re-opening the view gives the same sample.
  const picks = [...clubCategories.value]
    .sort((a, b) => a.sort_order - b.sort_order)
    .slice(0, 3)
    .map((c) => c.name)
  const [c1, c2, c3] = [
    picks[0] ?? "Men's Singles",
    picks[1] ?? picks[0] ?? "Men's Pairs",
    picks[2] ?? picks[0] ?? "Men's Fours",
  ]

  if (mode.value === 'wide') {
    return [
      'Category,Year,Awarded date,Note,Runner-up,Score,Player 1,Position 1,Player 2,Position 2,Player 3,Position 3,Player 4,Position 4',
      [csvCell(c1), '1998', '1998-11-14', "First win since '87", 'B. Patel', '21-18', 'Arthur Keene', '', '', '', '', '', '', ''].join(','),
      [csvCell(c2), '2001', '', '', '', '', 'Arthur Keene', 'Skip', 'Peter Lau', 'Lead', '', '', '', ''].join(','),
      [csvCell(c3), '2001', '', '', '', '', 'Arthur Keene', 'Skip', 'Peter Lau', 'Third', 'Mani Patel', 'Second', 'Toby Vercoe', 'Lead'].join(','),
      [csvCell(c1), '2010', '', '', '', '', 'Nev Rodda', '', '', '', '', '', '', ''].join(','),
    ].join('\n')
  }
  return [
    'Category,Year,Entry key,Awarded date,Note,Runner-up,Score,Player,Position',
    [csvCell(c1), '2024', '2024-A', '', '', 'St Kilda', '241/8 d 237', 'A. Kumar', 'Captain'].join(','),
    [csvCell(c1), '2024', '2024-A', '', '', 'St Kilda', '241/8 d 237', 'B. Smith', 'Vice-Captain'].join(','),
    [csvCell(c1), '2024', '2024-A', '', '', 'St Kilda', '241/8 d 237', 'C. Lee', 'Wicket-keeper'].join(','),
    [csvCell(c1), '2024', '2024-A', '', '', 'St Kilda', '241/8 d 237', 'D. Nguyen', 'Opener'].join(','),
    [csvCell(c2), '2024', '2024-R', '', '', 'Hawthorn', '189 d 175', 'F. Patel', 'Captain'].join(','),
    [csvCell(c2), '2024', '2024-R', '', '', 'Hawthorn', '189 d 175', 'G. Wills', 'Vice-Captain'].join(','),
  ].join('\n')
}

function sampleFilename(): string {
  return `honour-board-sample-${mode.value}.csv`
}

function loadSample() {
  const sample = buildSampleCsv()
  rawCsv.value = sample
  originalFilename.value = sampleFilename()
  parseCsv(sample)
}

/** Trigger a browser download of the sample CSV so the owner can open it
 *  in Excel / Numbers, edit against their own history, and re-upload. */
function downloadSample() {
  const blob = new Blob([buildSampleCsv()], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = sampleFilename()
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

// Re-run auto-map when mode toggles mid-session.
watch(mode, () => {
  if (parsedHeaders.value.length) autoMap(parsedHeaders.value)
})

// ── Step transitions ───────────────────────────────────────────
const hasParsedContent = computed(() => parsedRows.value.length > 0 && !parseError.value)

const requiredFieldsMapped = computed(() => {
  const m = coreMapping.value
  if (m.category == null || m.year == null) return false
  if (mode.value === 'wide') {
    return playerSlots.value.some((s) => s.playerCol !== null)
  }
  return m.entryKey !== null && m.playerSingle !== null
})

function goToMapping() { if (hasParsedContent.value) step.value = 2 }
function goToReview() { if (requiredFieldsMapped.value) step.value = 3 }
function goToPreview() { step.value = 4 }
function goBack(target: WizardStep) { step.value = target }

function addPlayerSlot() {
  playerSlots.value.push({ playerCol: null, positionCol: null })
}
function removePlayerSlot(idx: number) {
  playerSlots.value.splice(idx, 1)
}

// ── Payload assembly — matches brief §4.1 ──────────────────────
interface AssembledPlayer { sortOrder: number; displayName: string; positionName: string | null }
interface AssembledRow {
  rowNumber: number
  category: string
  year: number | null
  awardedAt?: string | null
  note?: string | null
  runnerUp?: string | null
  score?: string | null
  players: AssembledPlayer[]
  /** Local disambiguator carried through from long mode so the preview
   *  grouping is auditable; stripped before the final POST. */
  _entryKey?: string
}

function cellOrNull(r: ParsedRow, col: number | null): string | null {
  if (col == null) return null
  const v = r.values[col]
  return v && v.length ? v : null
}

function assembleWide(): AssembledRow[] {
  const m = coreMapping.value
  const rows: AssembledRow[] = []
  for (const r of parsedRows.value) {
    const yearCell = cellOrNull(r, m.year)
    const yearInt = yearCell != null ? Number(yearCell) : null
    const players: AssembledPlayer[] = []
    playerSlots.value.forEach((slot, i) => {
      const name = cellOrNull(r, slot.playerCol)
      if (!name) return
      players.push({
        sortOrder: i + 1,
        displayName: name,
        positionName: cellOrNull(r, slot.positionCol),
      })
    })
    rows.push({
      rowNumber: r.rowNumber,
      category: cellOrNull(r, m.category) ?? '',
      year: Number.isFinite(yearInt) ? (yearInt as number) : null,
      awardedAt: cellOrNull(r, m.awardedAt),
      note: cellOrNull(r, m.note),
      runnerUp: cellOrNull(r, m.runnerUp),
      score: cellOrNull(r, m.score),
      players,
    })
  }
  return rows
}

function assembleLong(): AssembledRow[] {
  const m = coreMapping.value
  // Group by (category|year|entryKey). Metadata inherits from the first
  // non-empty value per brief §3.2.
  const groups = new Map<string, AssembledRow>()
  let order = 0
  for (const r of parsedRows.value) {
    const category = cellOrNull(r, m.category) ?? ''
    const yearCell = cellOrNull(r, m.year)
    const yearInt = yearCell != null ? Number(yearCell) : null
    const entryKey = cellOrNull(r, m.entryKey) ?? ''
    const key = `${category}|${yearCell ?? ''}|${entryKey}`
    let group = groups.get(key)
    if (!group) {
      order++
      group = {
        rowNumber: r.rowNumber,
        category,
        year: Number.isFinite(yearInt) ? (yearInt as number) : null,
        awardedAt: cellOrNull(r, m.awardedAt),
        note: cellOrNull(r, m.note),
        runnerUp: cellOrNull(r, m.runnerUp),
        score: cellOrNull(r, m.score),
        players: [],
        _entryKey: entryKey,
      }
      groups.set(key, group)
    } else {
      group.awardedAt = group.awardedAt ?? cellOrNull(r, m.awardedAt)
      group.note = group.note ?? cellOrNull(r, m.note)
      group.runnerUp = group.runnerUp ?? cellOrNull(r, m.runnerUp)
      group.score = group.score ?? cellOrNull(r, m.score)
    }
    const playerName = cellOrNull(r, m.playerSingle)
    if (playerName) {
      group.players.push({
        sortOrder: group.players.length + 1,
        displayName: playerName,
        positionName: cellOrNull(r, m.positionSingle),
      })
    }
  }
  return [...groups.values()]
}

const assembledRows = computed<AssembledRow[]>(() => {
  if (!hasParsedContent.value || !requiredFieldsMapped.value) return []
  return mode.value === 'wide' ? assembleWide() : assembleLong()
})

// ── Category resolution — brief 127 §6 steps 1 + 2, client-side ──
// Fetches the club's full category list (globals + any custom
// categories the club has set up) and auto-accepts a CSV category
// that matches exactly or case-insensitively. Step 3 (slug match)
// stays on the backend because the authed HonourCategory doesn't
// expose `slug`. Rows that don't resolve here surface as "Unknown
// category" so the owner fixes them before shipping to backend.
const clubCategories = ref<HonourCategory[]>([])
const categoriesLoading = ref(false)
const categoriesError = ref<string | null>(null)

async function loadClubCategories(cid: number) {
  categoriesLoading.value = true
  try {
    clubCategories.value = await honourBoard.listCategories(cid)
    categoriesError.value = null
  } catch (err) {
    categoriesError.value = err instanceof ApiError
      ? err.message
      : 'Could not load your honour-board categories.'
    clubCategories.value = []
  } finally {
    categoriesLoading.value = false
  }
}

onMounted(() => {
  const cid = targetClubId.value
  if (cid != null) void loadClubCategories(cid)
})

// If the user flips clubs via the shell switcher while this view is
// open, refetch so category resolution doesn't stale.
watch(targetClubId, (cid) => {
  if (cid != null) void loadClubCategories(cid)
  else clubCategories.value = []
})

type CategoryMatch =
  | { matched: true; categoryId: number; name: string; matchedVia: 'exact' | 'case_insensitive' }
  | { matched: false }

function resolveCategory(name: string): CategoryMatch {
  const trimmed = name.trim()
  if (!trimmed) return { matched: false }
  // 1. exact match (case-sensitive) — brief §6.1
  const exact = clubCategories.value.find((c) => c.name === trimmed)
  if (exact) return { matched: true, categoryId: exact.category_id, name: exact.name, matchedVia: 'exact' }
  // 2. case-insensitive — brief §6.2
  const lower = trimmed.toLowerCase()
  const ci = clubCategories.value.find((c) => c.name.toLowerCase() === lower)
  if (ci) return { matched: true, categoryId: ci.category_id, name: ci.name, matchedVia: 'case_insensitive' }
  return { matched: false }
}

interface ResolvedRow extends AssembledRow { resolution: CategoryMatch }

const resolvedRows = computed<ResolvedRow[]>(() =>
  assembledRows.value.map((r) => ({ ...r, resolution: resolveCategory(r.category) })),
)

/** Unique CSV category strings that didn't resolve, deduped and sorted.
 *  Surfaced in the review step so the owner sees the exact spellings
 *  that need fixing — either in the spreadsheet or by adding a new
 *  category on the honour board first. */
const unknownCategoryNames = computed<string[]>(() => {
  const set = new Set<string>()
  for (const r of resolvedRows.value) {
    if (!r.resolution.matched && r.category) set.add(r.category)
  }
  return [...set].sort()
})

const payloadJson = computed(() => {
  const rows = assembledRows.value.map((r) => {
    const { _entryKey, ...rest } = r
    void _entryKey
    return rest
  })
  return JSON.stringify({ rows, originalFilename: originalFilename.value }, null, 2)
})

const summary = computed(() => {
  const rows = resolvedRows.value
  return {
    rows: rows.length,
    playersTotal: rows.reduce((a, r) => a + r.players.length, 0),
    missingCategory: rows.filter((r) => !r.category).length,
    missingYear: rows.filter((r) => r.year == null).length,
    noPlayers: rows.filter((r) => r.players.length === 0).length,
    unknownCategory: rows.filter((r) => r.category && !r.resolution.matched).length,
    autoAccepted: rows.filter((r) => r.resolution.matched).length,
  }
})

function backToHonourBoard() { router.push({ name: 'honour-board' }) }

// Field metadata used by the mapping UI — label, hint, required flag.
interface FieldDef { key: CoreField; label: string; hint?: string; required?: boolean; mode?: ImportMode }
const coreFields: FieldDef[] = [
  { key: 'category',       label: 'Category',    hint: 'Must match an existing category exactly or case-insensitively.', required: true },
  { key: 'year',           label: 'Year',        hint: '4-digit year, or blank for undated (Life Members).',             required: true },
  { key: 'awardedAt',      label: 'Awarded date', hint: 'ISO date (YYYY-MM-DD). Optional.' },
  { key: 'note',           label: 'Note',        hint: 'Up to 240 chars.' },
  { key: 'runnerUp',       label: 'Runner-up',   hint: 'Up to 255 chars.' },
  { key: 'score',          label: 'Score',       hint: 'Free text, ≤ 80 chars.' },
  { key: 'entryKey',       label: 'Entry key',   hint: 'Groups player rows into one entry.', required: true, mode: 'long' },
  { key: 'playerSingle',   label: 'Player',      hint: 'One player per row.',                required: true, mode: 'long' },
  { key: 'positionSingle', label: 'Position',    hint: 'Free text per sport.',               mode: 'long' },
]

const activeCoreFields = computed(() =>
  coreFields.filter((f) => !f.mode || f.mode === mode.value),
)
</script>

<template>
  <div class="hbi">
    <!-- ── Header ────────────────────────────────────────────── -->
    <header class="hbi__header">
      <div>
        <div class="hbi__eyebrow">Honour board · Bulk import</div>
        <h1 class="hbi__heading">Import past winners from a spreadsheet</h1>
        <p class="hbi__sub">
          Backfill decades of history in one go — the wizard maps your columns, resolves categories, and
          links current members where names match.
        </p>
      </div>
      <button class="btn btn--ghost" @click="backToHonourBoard">← Back to honour board</button>
    </header>

    <!-- Backend-not-live banner — flagged until the real preview/commit endpoints ship. -->
    <div class="banner">
      <strong>Preview-only prototype.</strong>
      Steps 1 and 2 are live, but the preview + commit endpoints in brief 127 aren't shipped yet —
      step 3 shows the JSON payload we'd POST so you can audit the mapping before backend ships.
    </div>

    <!-- Step indicator -->
    <ol class="steps">
      <li class="steps__item" :class="{ 'is-active': step >= 1 }">1 · Upload</li>
      <li class="steps__item" :class="{ 'is-active': step >= 2 }">2 · Map columns</li>
      <li class="steps__item" :class="{ 'is-active': step >= 3 }">3 · Review</li>
      <li class="steps__item" :class="{ 'is-active': step >= 4 }">4 · Payload</li>
    </ol>

    <!-- ── STEP 1: Upload ───────────────────────────────────── -->
    <section v-if="step === 1" class="card">
      <div class="card__eyebrow">Step 1</div>
      <h2 class="card__title">Upload your CSV</h2>
      <p class="card__sub">Drop a file, paste it inline, or load a sample to see the shape.</p>

      <div class="mode-row" role="radiogroup" aria-label="Import mode">
        <label class="mode" :class="{ 'is-selected': mode === 'wide' }">
          <input type="radio" v-model="mode" value="wide" />
          <div class="mode__body">
            <div class="mode__title">Wide — one row per entry</div>
            <div class="mode__desc">Bowls, tennis, golf. Columns like <code>Player 1</code>, <code>Player 2</code>, …</div>
          </div>
        </label>
        <label class="mode" :class="{ 'is-selected': mode === 'long' }">
          <input type="radio" v-model="mode" value="long" />
          <div class="mode__body">
            <div class="mode__title">Long — one row per player</div>
            <div class="mode__desc">Cricket XI, netball 7, football 11+. Rows share an <code>Entry key</code> that groups them.</div>
          </div>
        </label>
      </div>

      <div
        class="dropzone"
        @dragover.prevent
        @drop="handleDrop"
      >
        <input id="hbi-file" type="file" accept=".csv,text/csv" class="dropzone__file" @change="handleFileUpload" />
        <label for="hbi-file" class="dropzone__cta">
          Drop a CSV here or <span class="dropzone__link">browse</span>
        </label>
        <div class="dropzone__or">or paste inline ↓</div>
        <textarea
          class="dropzone__paste"
          :value="rawCsv"
          placeholder="Category,Year,Player 1,Position 1&#10;Men's Singles,1998,Arthur Keene,"
          @input="handlePasteChange"
          rows="6"
        />
        <div class="dropzone__samples">
          <button class="btn btn--ghost" @click="loadSample">Load sample inline</button>
          <button class="btn btn--ghost" @click="downloadSample">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="14" height="14" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="7 10 12 15 17 10" /><line x1="12" y1="15" x2="12" y2="3" /></svg>
            Download sample CSV
          </button>
          <span v-if="clubCategories.length > 0" class="dropzone__samples-hint">
            Uses your club's categor{{ clubCategories.length === 1 ? 'y' : 'ies' }} ({{ Math.min(3, clubCategories.length) }} shown) so the spellings line up.
          </span>
          <span v-else class="dropzone__samples-hint">
            Generic placeholders — add categories first, then re-open this wizard to get a sample that uses your real ones.
          </span>
        </div>
      </div>

      <div v-if="parseError" class="alert alert--warn">{{ parseError }}</div>

      <div v-if="hasParsedContent" class="parsed-summary">
        <strong>{{ parsedRows.length }}</strong> rows parsed · <strong>{{ parsedHeaders.length }}</strong> columns ·
        {{ originalFilename ?? 'pasted CSV' }}
      </div>

      <div class="foot">
        <button class="btn btn--primary" :disabled="!hasParsedContent" @click="goToMapping">
          Continue
        </button>
      </div>
    </section>

    <!-- ── STEP 2: Column mapping ──────────────────────────── -->
    <section v-else-if="step === 2" class="card">
      <div class="card__eyebrow">Step 2</div>
      <h2 class="card__title">Map your columns</h2>
      <p class="card__sub">We've auto-matched headers we recognised — check and edit as needed.</p>

      <ul class="mapping">
        <li v-for="f in activeCoreFields" :key="f.key" class="mapping__row">
          <div class="mapping__field">
            <div class="mapping__label">
              {{ f.label }}
              <span v-if="f.required" class="mapping__required">*</span>
            </div>
            <div v-if="f.hint" class="mapping__hint">{{ f.hint }}</div>
          </div>
          <div class="mapping__arrow">→</div>
          <select v-model.number="coreMapping[f.key]" class="mapping__select">
            <option :value="null">Don't import</option>
            <option v-for="(header, i) in parsedHeaders" :key="i" :value="i">{{ header }}</option>
          </select>
        </li>
      </ul>

      <!-- Wide-mode player slots — arbitrarily many, user adds/removes rows -->
      <template v-if="mode === 'wide'">
        <div class="player-slots__head">
          <h3 class="player-slots__title">Players</h3>
          <button class="btn btn--ghost btn--sm" @click="addPlayerSlot">+ Add player slot</button>
        </div>
        <p class="mapping__hint">
          One pair of columns per player. Rows that don't have that many players just leave the later slots empty.
        </p>
        <ul class="mapping">
          <li v-for="(slot, idx) in playerSlots" :key="idx" class="mapping__row mapping__row--player">
            <div class="mapping__field">
              <div class="mapping__label">Player {{ idx + 1 }}<span v-if="idx === 0" class="mapping__required">*</span></div>
            </div>
            <select v-model.number="slot.playerCol" class="mapping__select">
              <option :value="null">Don't import</option>
              <option v-for="(header, i) in parsedHeaders" :key="i" :value="i">{{ header }}</option>
            </select>
            <div class="mapping__field">
              <div class="mapping__label">Position {{ idx + 1 }}</div>
            </div>
            <select v-model.number="slot.positionCol" class="mapping__select">
              <option :value="null">Don't import</option>
              <option v-for="(header, i) in parsedHeaders" :key="i" :value="i">{{ header }}</option>
            </select>
            <button
              class="icon-btn"
              type="button"
              :disabled="playerSlots.length === 1"
              @click="removePlayerSlot(idx)"
              title="Remove this player slot"
              aria-label="Remove player slot"
            >×</button>
          </li>
        </ul>
      </template>

      <div v-if="!requiredFieldsMapped" class="alert alert--warn">
        <template v-if="mode === 'wide'">Category, Year, and at least one Player column are required.</template>
        <template v-else>Category, Year, Entry key, and Player are required.</template>
      </div>

      <div class="foot">
        <button class="btn btn--ghost" @click="goBack(1)">← Back</button>
        <button class="btn btn--primary" :disabled="!requiredFieldsMapped" @click="goToReview">
          Continue
        </button>
      </div>
    </section>

    <!-- ── STEP 3: Review ───────────────────────────────────── -->
    <section v-else-if="step === 3" class="card card--wide">
      <div class="card__eyebrow">Step 3</div>
      <h2 class="card__title">Review before you look at the payload</h2>
      <p class="card__sub">Sanity-check what the wizard assembled. Red counters below are rows the backend will reject — fix the spreadsheet or the mapping before you ship this for real.</p>

      <div v-if="categoriesLoading" class="parsed-summary">Loading your honour-board categories…</div>
      <div v-else-if="categoriesError" class="alert alert--warn">{{ categoriesError }}</div>

      <div class="summary">
        <div class="summary__stat">
          <div class="summary__value">{{ summary.rows }}</div>
          <div class="summary__label">Entries</div>
        </div>
        <div class="summary__stat">
          <div class="summary__value">{{ summary.playersTotal }}</div>
          <div class="summary__label">Player rows</div>
        </div>
        <div class="summary__stat summary__stat--ok">
          <div class="summary__value">{{ summary.autoAccepted }}</div>
          <div class="summary__label">Auto-matched category</div>
        </div>
        <div class="summary__stat" :class="{ 'summary__stat--danger': summary.unknownCategory > 0 }">
          <div class="summary__value">{{ summary.unknownCategory }}</div>
          <div class="summary__label">Unknown category</div>
        </div>
        <div class="summary__stat" :class="{ 'summary__stat--danger': summary.missingCategory > 0 }">
          <div class="summary__value">{{ summary.missingCategory }}</div>
          <div class="summary__label">Missing category</div>
        </div>
        <div class="summary__stat" :class="{ 'summary__stat--danger': summary.missingYear > 0 }">
          <div class="summary__value">{{ summary.missingYear }}</div>
          <div class="summary__label">Missing year</div>
        </div>
        <div class="summary__stat" :class="{ 'summary__stat--danger': summary.noPlayers > 0 }">
          <div class="summary__value">{{ summary.noPlayers }}</div>
          <div class="summary__label">No players</div>
        </div>
      </div>

      <div class="target">
        Target: <strong>{{ targetClubName }}</strong>
        <span v-if="targetClubId == null" class="target__warn">
          — no owner / admin club found; fix roles before importing.
        </span>
        <span v-else class="target__hint">
          · {{ clubCategories.length }} categor{{ clubCategories.length === 1 ? 'y' : 'ies' }} already exist, including any custom ones you've added
        </span>
      </div>

      <!-- Spell-check — the exact CSV strings the backend would reject with
           `unknown_category`. Owner's fix is either to correct the
           spreadsheet or to create the category on the honour board first. -->
      <div v-if="unknownCategoryNames.length" class="alert alert--warn">
        <strong>{{ unknownCategoryNames.length }}</strong> categor{{ unknownCategoryNames.length === 1 ? 'y was' : 'ies were' }} not recognised:
        <ul class="unknown-list">
          <li v-for="name in unknownCategoryNames" :key="name"><code>{{ name }}</code></li>
        </ul>
        Fix the spelling in your CSV, or add the missing categor{{ unknownCategoryNames.length === 1 ? 'y' : 'ies' }} to your honour board first — the backend will refuse rows that don't resolve.
      </div>

      <table class="preview-table">
        <thead>
          <tr><th>Row</th><th>Category</th><th>Year</th><th>Players</th><th>Note</th></tr>
        </thead>
        <tbody>
          <tr v-for="r in resolvedRows.slice(0, 20)" :key="r.rowNumber">
            <td class="preview-table__num">{{ r.rowNumber }}</td>
            <td :class="{ 'preview-table__err': !r.category || !r.resolution.matched }">
              {{ r.category || '—' }}
              <span
                v-if="r.resolution.matched"
                class="chip chip--ok"
                :title="r.resolution.matchedVia === 'exact' ? 'Exact match against an existing category.' : 'Case-insensitive match — backend will accept but flag with category_matched_loose.'"
              >
                {{ r.resolution.matchedVia === 'exact' ? 'matched' : 'close match' }}
              </span>
              <span v-else-if="r.category" class="chip chip--err" title="No existing category matched this string.">unknown</span>
            </td>
            <td :class="{ 'preview-table__err': r.year == null }">{{ r.year ?? '—' }}</td>
            <td>
              <span v-for="(p, i) in r.players" :key="i" class="player-chip">
                {{ p.displayName }}<span v-if="p.positionName" class="player-chip__pos">· {{ p.positionName }}</span>
              </span>
              <span v-if="r.players.length === 0" class="preview-table__err">—</span>
            </td>
            <td class="preview-table__note">{{ r.note ?? '' }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="resolvedRows.length > 20" class="preview-table__more">
        …and {{ resolvedRows.length - 20 }} more rows. Full payload on the next step.
      </p>

      <div class="foot">
        <button class="btn btn--ghost" @click="goBack(2)">← Back</button>
        <button class="btn btn--primary" @click="goToPreview">See payload →</button>
      </div>
    </section>

    <!-- ── STEP 4: Payload stub ─────────────────────────────── -->
    <section v-else-if="step === 4" class="card card--wide">
      <div class="card__eyebrow">Step 4</div>
      <h2 class="card__title">Payload the backend will receive</h2>
      <p class="card__sub">
        Brief 127 §4.1 shape. Once the <code>/honour-board/import/preview</code> endpoint ships,
        this view flips to the row-by-row resolution table and a real "Confirm &amp; import" button.
      </p>

      <pre class="payload">{{ payloadJson }}</pre>

      <div class="foot">
        <button class="btn btn--ghost" @click="goBack(3)">← Back</button>
        <button class="btn btn--primary" disabled title="Backend endpoint not yet available">
          Confirm &amp; import (not live)
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
/* Follow the view-widths convention: no hard cap outside compact mode
 * (fills the main-column grid cell), 1500px in compact mode via
 * --crm-content-max. The wizard's payload + preview-table views
 * benefit from the extra horizontal breathing room. */
.hbi { max-width: var(--crm-content-max); display: flex; flex-direction: column; gap: 20px; }
.hbi__header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.hbi__eyebrow { font-family: var(--font-body); font-size: 11px; font-weight: 600; letter-spacing: 0.16em; color: var(--color-fog); text-transform: uppercase; }
.hbi__heading { font-family: var(--font-display); font-size: 28px; font-weight: 700; letter-spacing: -0.02em; margin: 4px 0 6px; color: var(--color-ink); }
.hbi__sub { font-family: var(--font-body); font-size: 14px; color: var(--color-graphite); margin: 0; max-width: 72ch; }

.banner {
  padding: 12px 16px;
  background: color-mix(in srgb, var(--color-accent-soft) 60%, #fff);
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
}

.steps { list-style: none; padding: 0; margin: 0; display: flex; gap: 10px; flex-wrap: wrap; }
.steps__item { padding: 8px 14px; border: 1px solid var(--color-hairline); border-radius: 999px; background: #fff; font-family: var(--font-body); font-size: 12px; font-weight: 600; color: var(--color-fog); }
.steps__item.is-active { background: var(--color-ink); color: #fff; border-color: var(--color-ink); }

.card { padding: 24px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 16px; display: flex; flex-direction: column; gap: 14px; }
.card--wide { max-width: 100%; }
.card__eyebrow { font-family: var(--font-body); font-size: 11px; font-weight: 600; letter-spacing: 0.16em; color: var(--color-fog); text-transform: uppercase; }
.card__title { font-family: var(--font-display); font-size: 22px; font-weight: 700; margin: 0; color: var(--color-ink); }
.card__sub { font-family: var(--font-body); font-size: 13px; color: var(--color-graphite); margin: 0; max-width: 72ch; }

.mode-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.mode { display: flex; gap: 10px; padding: 12px 14px; border: 1px solid var(--color-hairline); border-radius: 12px; cursor: pointer; background: #fff; }
.mode.is-selected { border-color: var(--color-ink); background: color-mix(in srgb, var(--color-accent-soft) 40%, #fff); }
.mode input { margin-top: 3px; }
.mode__title { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); }
.mode__desc { font-family: var(--font-body); font-size: 12px; color: var(--color-graphite); margin-top: 2px; }
.mode__desc code { font-family: var(--font-mono); font-size: 11px; background: var(--color-mist); padding: 1px 4px; border-radius: 4px; }

.dropzone {
  border: 1px dashed var(--color-hairline);
  border-radius: 12px;
  padding: 18px;
  background: var(--color-mist);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dropzone__file { display: none; }
.dropzone__cta { font-family: var(--font-body); font-size: 14px; color: var(--color-ink); cursor: pointer; }
.dropzone__link { color: var(--color-accent); text-decoration: underline; }
.dropzone__or { font-family: var(--font-body); font-size: 11px; font-weight: 600; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); }
.dropzone__paste { width: 100%; min-height: 110px; padding: 10px 12px; border: 1px solid var(--color-hairline); border-radius: 8px; font-family: var(--font-mono); font-size: 12px; background: #fff; resize: vertical; }
.dropzone__samples { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
.dropzone__samples-hint { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); flex-basis: 100%; }

.parsed-summary { font-family: var(--font-body); font-size: 12px; color: var(--color-graphite); }

.alert { padding: 10px 12px; border-radius: 8px; font-family: var(--font-body); font-size: 13px; }
.alert--warn { background: #FEF3C7; color: #78350F; border: 1px solid #FCD34D; }

.mapping { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 10px; }
.mapping__row { display: grid; grid-template-columns: 1fr 24px 1fr; gap: 12px; align-items: center; padding: 10px 12px; border: 1px solid var(--color-hairline); border-radius: 10px; background: #fff; }
.mapping__row--player { grid-template-columns: minmax(100px, 1fr) 1.2fr minmax(90px, 1fr) 1.2fr 32px; }
.mapping__field { min-width: 0; }
.mapping__label { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); }
.mapping__required { color: #B91C1C; margin-left: 2px; }
.mapping__hint { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); margin-top: 2px; }
.mapping__arrow { text-align: center; color: var(--color-fog); }
.mapping__select { padding: 8px 10px; border: 1px solid var(--color-hairline); border-radius: 8px; font-family: var(--font-body); font-size: 13px; background: #fff; }

.player-slots__head { display: flex; justify-content: space-between; align-items: center; margin-top: 6px; }
.player-slots__title { font-family: var(--font-body); font-size: 13px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); margin: 0; }

.icon-btn { width: 28px; height: 28px; border-radius: 999px; border: 1px solid var(--color-hairline); background: #fff; color: var(--color-fog); font-size: 16px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
.icon-btn:hover:not(:disabled) { background: var(--color-mist); color: var(--color-ink); }
.icon-btn:disabled { opacity: 0.4; cursor: not-allowed; }

.summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 10px; }
.summary__stat { padding: 12px 14px; border: 1px solid var(--color-hairline); border-radius: 10px; background: #fff; }
.summary__stat--danger { border-color: #FCA5A5; background: #FEF2F2; }
.summary__stat--ok { border-color: #86EFAC; background: #F0FDF4; }
.summary__value { font-family: var(--font-display); font-size: 24px; font-weight: 700; color: var(--color-ink); }
.summary__label { font-family: var(--font-body); font-size: 11px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-fog); margin-top: 2px; }

.target { font-family: var(--font-body); font-size: 13px; color: var(--color-graphite); }
.target__hint { color: var(--color-fog); }
.unknown-list { margin: 6px 0 2px; padding-left: 20px; font-family: var(--font-body); font-size: 12px; }
.unknown-list code { font-family: var(--font-mono); font-size: 11px; background: #fff; padding: 1px 4px; border-radius: 4px; border: 1px solid #FCA5A5; }
.chip { display: inline-block; margin-left: 6px; padding: 1px 7px; border-radius: 999px; font-family: var(--font-body); font-size: 10px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; vertical-align: middle; }
.chip--ok { background: #DCFCE7; color: #166534; }
.chip--err { background: #FEE2E2; color: #991B1B; }
.target__warn { color: #B91C1C; margin-left: 6px; }

.preview-table { width: 100%; border-collapse: collapse; font-family: var(--font-body); font-size: 12px; }
.preview-table th, .preview-table td { padding: 8px 10px; border-bottom: 1px solid var(--color-hairline); text-align: left; vertical-align: top; }
.preview-table th { font-size: 10px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-fog); }
.preview-table__num { color: var(--color-fog); font-variant-numeric: tabular-nums; }
.preview-table__err { color: #B91C1C; font-weight: 600; }
.preview-table__note { max-width: 240px; color: var(--color-graphite); }
.preview-table__more { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); margin: 4px 0 0; }

.player-chip { display: inline-block; padding: 2px 8px; margin: 2px 4px 2px 0; border: 1px solid var(--color-hairline); border-radius: 999px; background: #fff; font-size: 11px; color: var(--color-ink); }
.player-chip__pos { color: var(--color-fog); margin-left: 4px; }

.payload { padding: 14px 16px; background: var(--color-mist); border: 1px solid var(--color-hairline); border-radius: 10px; font-family: var(--font-mono); font-size: 12px; color: var(--color-ink); max-height: 460px; overflow: auto; white-space: pre; }

.foot { display: flex; justify-content: flex-end; gap: 10px; margin-top: 8px; }

.btn { padding: 9px 14px; border: 0; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; text-decoration: none; }
.btn--primary { background: var(--color-ink); color: #fff; }
.btn--primary:disabled { opacity: 0.5; cursor: not-allowed; }
.btn--ghost { background: transparent; color: var(--color-ink); border: 1px solid var(--color-hairline); }
.btn--sm { padding: 6px 10px; font-size: 12px; }
</style>
