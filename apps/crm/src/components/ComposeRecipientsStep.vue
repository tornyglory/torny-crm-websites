<script setup lang="ts">
/**
 * Compose · Step 1 — Recipients.
 *
 * A member-search page with a segments quick-pick bar, a filter rail,
 * a live preview of matching members, and a sticky audience summary.
 * Replaces the earlier 4-preset tile grid.
 *
 * Filter state mirrors brief 149's `SegmentFilters` 1:1 so an admin can
 * save their current filter stack as a segment at any time, and loading
 * a segment just hydrates this state.
 *
 * Recipients are driven by the filter — no per-row checkbox selection
 * in v1. If an admin needs one specific person, they search by name
 * and the filter narrows to one.
 */
import { computed, onMounted, ref, watch, type Ref } from 'vue'
import {
  customFacets as customFacetsApi,
  members as membersApi,
  seasons as seasonsApi,
  type BulkEmailRecipients,
  type CustomFacet,
  type FacetAvailability,
  type MemberStatus,
  type RosterMember,
  type Season,
} from '@torny/api-client'
import type { Segment } from '@torny/api-client'
import SaveSegmentModal from '@/components/SaveSegmentModal.vue'
import { useSegments, type SegmentFilters } from '@/composables/useSegments'
import { useMembershipTiersStore } from '@/stores/membershipTiers'
import { useToast } from '@/composables/useToast'

const props = defineProps<{
  clubId: number
}>()

const emit = defineEmits<{
  'update:recipients': [value: BulkEmailRecipients]
  'update:count': [value: number | null]
}>()

const tiersStore = useMembershipTiersStore()
const toast = useToast()

// ── Save-as-segment ───────────────────────────────────────────────

const saveSegmentOpen = ref(false)
const savedSnapshot = ref<SegmentFilters>({})

function openSaveSegment(): void {
  savedSnapshot.value = { ...currentFilter.value }
  saveSegmentOpen.value = true
}
function onSegmentSaved(seg: Segment): void {
  toast.success(`Saved "${seg.name}" — available on Members + next time you compose.`)
}

// ── Filter state (matches SegmentFilters) ─────────────────────────

type Lifecycle = 'all' | 'active' | 'pending' | 'lapsed' | 'lead'

const statusFilter = ref<Lifecycle>('active')
const selectedTierSlugs = ref<string[]>([])
const selectedSeasonId = ref<number | null>(null)
const facetFilters = ref<Record<string, string[]>>({})
const searchQuery = ref('')
const excludeRevoked = ref(true)
const activeSegmentId = ref<number | null>(null)

// ── Sort ──────────────────────────────────────────────────────────

type SortKey = '-joined_at' | 'joined_at' | 'name' | '-name' | '-member_number'
const sortKey = ref<SortKey>('-joined_at')
const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: '-joined_at',     label: 'Recently joined' },
  { value: 'joined_at',      label: 'Longest serving' },
  { value: 'name',           label: 'Name A–Z' },
  { value: '-name',          label: 'Name Z–A' },
  { value: '-member_number', label: 'Newest member #' },
]
const sortOpen = ref(false)
const sortLabel = computed(() =>
  SORT_OPTIONS.find((s) => s.value === sortKey.value)?.label ?? 'Sort',
)

// ── Server data ───────────────────────────────────────────────────

const members = ref<RosterMember[]>([])
const total = ref<number | null>(null)
const hasNextPage = ref(false)
const facetsAvailable = ref<FacetAvailability[]>([])
const facetsConfig = ref<CustomFacet[]>([])
const seasonsList = ref<Season[]>([])
const loading = ref(false)
const loadingMore = ref(false)
const page = ref(1)
const PAGE_SIZE = 20
let abortCtrl: AbortController | null = null

// ── Segments ──────────────────────────────────────────────────────

const clubIdRef = computed<number | null>(() => props.clubId)
const { segments } = useSegments(clubIdRef as Ref<number | null>)

/** Chips shown in the quick-pick row. Cap at the first 7 so the bar
 *  stays single-row on 1280px shells; a `+N more` placeholder covers
 *  the rest. */
const SEGMENT_CHIP_LIMIT = 7
const segmentChipsVisible = computed(() =>
  segments.value.slice(0, SEGMENT_CHIP_LIMIT),
)
const segmentChipsOverflow = computed(() =>
  Math.max(0, segments.value.length - SEGMENT_CHIP_LIMIT),
)

// ── Derived filter → API params + recipients payload ──────────────

const currentFilter = computed<SegmentFilters>(() => {
  const f: SegmentFilters = {}
  if (statusFilter.value !== 'all') f.status = statusFilter.value as SegmentFilters['status']
  if (searchQuery.value.trim().length > 0) f.search = searchQuery.value.trim()
  if (selectedTierSlugs.value.length > 0) f.membership_type_slug = [...selectedTierSlugs.value]
  if (selectedSeasonId.value != null) f.season_id = selectedSeasonId.value
  if (excludeRevoked.value) f.exclude_revoked = true
  const facets: Record<string, string[]> = {}
  for (const [slug, vals] of Object.entries(facetFilters.value)) {
    if (vals.length > 0) facets[slug] = [...vals]
  }
  if (Object.keys(facets).length > 0) f.facets = facets
  return f
})

const recipients = computed<BulkEmailRecipients>(() => ({
  mode: 'filter',
  filter: { ...currentFilter.value },
}))

watch(recipients, (v) => emit('update:recipients', v), { immediate: false, deep: true })
watch(total, (v) => emit('update:count', v), { immediate: false })

// ── Active filter count (badge next to "Filters") ─────────────────

const activeFilterCount = computed(() => {
  let n = 0
  if (statusFilter.value !== 'active') n++
  if (selectedTierSlugs.value.length > 0) n++
  if (selectedSeasonId.value != null) n++
  if (searchQuery.value.trim().length > 0) n++
  for (const v of Object.values(facetFilters.value)) if (v.length > 0) n++
  if (!excludeRevoked.value) n++
  return n
})

// Which filter chips to show in the "Active" row above the table. The
// filter rail toggles the source of truth; these chips are just a
// summary + one-click clear. Segment, if applied, leads the row.
interface ChipSummary { key: string; label: string; onClear: () => void; accent?: boolean }
const activeChips = computed<ChipSummary[]>(() => {
  const out: ChipSummary[] = []
  if (activeSegmentId.value != null) {
    const seg = segments.value.find((s) => s.segment_id === activeSegmentId.value)
    if (seg) {
      out.push({
        key: `segment-${seg.segment_id}`,
        label: `Segment · ${seg.name}`,
        onClear: () => { activeSegmentId.value = null },
        accent: true,
      })
    }
  }
  if (statusFilter.value !== 'active') {
    out.push({ key: 'status', label: `Lifecycle · ${capitalise(statusFilter.value)}`, onClear: () => { statusFilter.value = 'active' } })
  }
  if (selectedTierSlugs.value.length > 0) {
    const names = selectedTierSlugs.value
      .map((slug) => tierChipOptions.value.find((t) => t.slug === slug)?.name ?? slug)
      .join(', ')
    out.push({ key: 'tier', label: `Tier · ${names}`, onClear: () => { selectedTierSlugs.value = [] } })
  }
  if (selectedSeasonId.value != null) {
    const s = seasonsList.value.find((x) => x.season_id === selectedSeasonId.value)
    out.push({ key: 'season', label: `Season · ${s?.season_name ?? selectedSeasonId.value}`, onClear: () => { selectedSeasonId.value = null } })
  }
  for (const [slug, values] of Object.entries(facetFilters.value)) {
    if (values.length === 0) continue
    const facet = facetsAvailable.value.find((f) => f.slug === slug)
    const label = facet?.label ?? slug
    const picked = values
      .map((v) => facet?.options.find((o) => o.value === v)?.label ?? v)
      .join(', ')
    out.push({
      key: `facet-${slug}`,
      label: `${label} · ${picked}`,
      onClear: () => { facetFilters.value = { ...facetFilters.value, [slug]: [] } },
    })
  }
  if (searchQuery.value.trim().length > 0) {
    out.push({
      key: 'search',
      label: `Search · "${searchQuery.value.trim()}"`,
      onClear: () => { searchQuery.value = '' },
    })
  }
  return out
})

function capitalise(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1) }

// ── Loading ───────────────────────────────────────────────────────

async function load(opts: { append?: boolean } = {}): Promise<void> {
  const cid = props.clubId
  if (!Number.isFinite(cid)) return
  abortCtrl?.abort()
  abortCtrl = new AbortController()
  if (opts.append) loadingMore.value = true
  else loading.value = true
  try {
    const nextPage = opts.append ? page.value + 1 : 1
    const filter = currentFilter.value
    const res = await membersApi.listRoster(
      cid,
      {
        search: filter.search,
        status: (filter.status ?? 'all') as 'all' | MemberStatus,
        membership_type_slug: filter.membership_type_slug,
        season_id: filter.season_id,
        exclude_revoked: filter.exclude_revoked,
        facets: filter.facets,
        sort: sortKey.value,
        limit: PAGE_SIZE,
        page: nextPage,
        include_invites: false,
      },
      { signal: abortCtrl.signal },
    )
    members.value = opts.append ? [...members.value, ...res.members] : res.members
    page.value = res.pagination.page
    total.value = res.pagination.total_items
    hasNextPage.value = res.pagination.has_next_page
    if (res.facets_available) facetsAvailable.value = res.facets_available
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return
    members.value = []
    total.value = null
    hasNextPage.value = false
  } finally {
    loading.value = false
    loadingMore.value = false
  }
}

async function loadSeasons(): Promise<void> {
  try { seasonsList.value = await seasonsApi.list(props.clubId) }
  catch { seasonsList.value = [] }
}

async function loadFacetsConfig(): Promise<void> {
  try { facetsConfig.value = await customFacetsApi.listFacets(props.clubId) }
  catch { facetsConfig.value = [] }
}

onMounted(async () => {
  await Promise.all([
    load(),
    loadSeasons(),
    loadFacetsConfig(),
    tiersStore.fetch(props.clubId),
  ])
})

// Debounced search — 250ms.
let searchDebounce: ReturnType<typeof setTimeout> | null = null
watch(searchQuery, () => {
  if (searchDebounce) clearTimeout(searchDebounce)
  searchDebounce = setTimeout(() => {
    page.value = 1
    void load()
  }, 250)
})

// Every other filter mutation resets to page 1 + refetches immediately.
watch(
  [statusFilter, selectedTierSlugs, selectedSeasonId, excludeRevoked, facetFilters, sortKey],
  () => {
    page.value = 1
    void load()
  },
  { deep: true },
)

// ── Facet filter helpers (same pattern as MembersView) ────────────

function isFacetValueOn(slug: string, value: string): boolean {
  return (facetFilters.value[slug] ?? []).includes(value)
}
function toggleFacetValue(slug: string, value: string): void {
  const current = facetFilters.value[slug] ?? []
  const next = current.includes(value)
    ? current.filter((v) => v !== value)
    : [...current, value]
  const copy = { ...facetFilters.value }
  if (next.length > 0) copy[slug] = next
  else delete copy[slug]
  facetFilters.value = copy
}

// Searchable facets with option lists are the ones we render as chip
// rows in the rail. Text/number/date/boolean facets don't surface here
// (same as MembersView — they're not practical as a chip filter).
const chipFacets = computed<FacetAvailability[]>(() =>
  facetsAvailable.value.filter((f) =>
    ['select', 'multi_select', 'radio', 'checkboxes'].includes(f.input_type),
  ),
)

// ── Tier filter helpers ───────────────────────────────────────────

/** Tiers surfaced as chips in the rail. `slug` on the raw record is
 *  nullable (regenerated when the tier is renamed), so rows without
 *  one are skipped — we can't filter by a tier we can't address. */
const tierChipOptions = computed<{ slug: string; name: string }[]>(() =>
  tiersStore.sortedTiers.flatMap((t) =>
    t.slug != null && t.slug.length > 0 ? [{ slug: t.slug, name: t.type_name }] : [],
  ),
)

function toggleTier(slug: string): void {
  const i = selectedTierSlugs.value.indexOf(slug)
  if (i >= 0) selectedTierSlugs.value.splice(i, 1)
  else selectedTierSlugs.value = [...selectedTierSlugs.value, slug]
}
function isTierOn(slug: string): boolean {
  return selectedTierSlugs.value.includes(slug)
}

// ── Segments: apply / clear ───────────────────────────────────────

function applySegment(segmentId: number): void {
  const seg = segments.value.find((s) => s.segment_id === segmentId)
  if (!seg) return
  activeSegmentId.value = segmentId
  const f = seg.filters
  statusFilter.value = (f.status ?? 'active') as Lifecycle
  selectedTierSlugs.value = Array.isArray(f.membership_type_slug)
    ? [...f.membership_type_slug]
    : (typeof f.membership_type_slug === 'string' && f.membership_type_slug.length > 0
        ? [f.membership_type_slug]
        : [])
  selectedSeasonId.value = f.season_id ?? null
  excludeRevoked.value = f.exclude_revoked ?? true
  facetFilters.value = f.facets ? { ...f.facets } : {}
  searchQuery.value = f.search ?? ''
}
function clearSegment(): void {
  activeSegmentId.value = null
}

// ── Reset filters wholesale ───────────────────────────────────────

function resetAllFilters(): void {
  statusFilter.value = 'active'
  selectedTierSlugs.value = []
  selectedSeasonId.value = null
  excludeRevoked.value = true
  facetFilters.value = {}
  searchQuery.value = ''
  activeSegmentId.value = null
}

// ── Season label for the compact picker in the rail ───────────────

const seasonPickerLabel = computed(() => {
  if (selectedSeasonId.value == null) return 'Current season'
  const s = seasonsList.value.find((x) => x.season_id === selectedSeasonId.value)
  return s ? `${s.season_name}${s.is_current_season ? ' · current' : ''}` : 'Season'
})
const seasonPickerOpen = ref(false)

// ── Lifecycle chips (with counts from the pagination total would be
//    nice, but counts aren't bucketed server-side here — leave bare).

const LIFECYCLE_CHIPS: { value: Lifecycle; label: string }[] = [
  { value: 'active',  label: 'Active' },
  { value: 'lead',    label: 'Lead' },
  { value: 'pending', label: 'Pending' },
  { value: 'lapsed',  label: 'Lapsed' },
  { value: 'all',     label: 'All' },
]

// ── Member row helpers ────────────────────────────────────────────

function initials(name: string): string {
  const parts = name.trim().split(/\s+/)
  const first = parts[0]?.[0] ?? ''
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : ''
  return (first + last).toUpperCase() || '?'
}
function duesLabel(m: RosterMember): string {
  const p = m.membership?.payment_status
  if (p === 'paid') return 'Paid'
  if (p === 'overdue') return 'Overdue'
  if (p === 'waived') return 'Waived'
  if (p === 'unpaid' || p === 'partial') return 'Due'
  return '—'
}
function duesTone(m: RosterMember): 'paid' | 'due' | 'overdue' | 'waived' | 'muted' {
  const p = m.membership?.payment_status
  if (p === 'paid') return 'paid'
  if (p === 'overdue') return 'overdue'
  if (p === 'waived') return 'waived'
  if (p === 'unpaid' || p === 'partial') return 'due'
  return 'muted'
}
function joinedYear(m: RosterMember): string {
  if (!m.joined_at) return 'joined —'
  return `joined ${new Date(m.joined_at).getFullYear()}`
}
</script>

<template>
  <div class="cr">
    <!-- SEGMENTS QUICK-PICK BAR ──────────────────────────────── -->
    <div v-if="segments.length > 0" class="cr-seg">
      <div class="cr-seg__head">
        <div class="cr-seg__title">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <span class="cr-seg__eyebrow">Start from a segment</span>
          <span class="cr-seg__hint">Saved filter views you can reuse. Picking one hydrates the filters below.</span>
        </div>
      </div>
      <div class="cr-seg__chips">
        <button
          v-for="s in segmentChipsVisible"
          :key="s.segment_id"
          type="button"
          class="cr-chip"
          :class="{ 'cr-chip--on': activeSegmentId === s.segment_id }"
          @click="applySegment(s.segment_id)"
        >
          <svg v-if="activeSegmentId === s.segment_id" width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M3 8l3.5 3.5L13 5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          <span>{{ s.name }}</span>
        </button>
        <span v-if="segmentChipsOverflow > 0" class="cr-chip cr-chip--more">+ {{ segmentChipsOverflow }} more</span>
      </div>
      <div v-if="activeSegmentId != null" class="cr-seg__clear-row">
        <button type="button" class="cr-link" @click="clearSegment">
          Clear segment + keep filters
        </button>
      </div>
    </div>

    <!-- THREE-COL BODY ──────────────────────────────────────── -->
    <div class="cr-body">

      <!-- Filter rail -->
      <aside class="cr-rail">
        <div class="cr-rail__head">
          <div class="cr-rail__head-left">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span class="cr-rail__title">Filters</span>
            <span v-if="activeFilterCount > 0" class="cr-rail__badge">{{ activeFilterCount }}</span>
          </div>
          <button type="button" class="cr-link" @click="resetAllFilters">Reset</button>
        </div>

        <div class="cr-rail__group">
          <span class="cr-rail__label">Lifecycle</span>
          <div class="cr-rail__chips">
            <button
              v-for="c in LIFECYCLE_CHIPS"
              :key="c.value"
              type="button"
              class="cr-chip cr-chip--sm"
              :class="{ 'cr-chip--on': statusFilter === c.value }"
              @click="statusFilter = c.value"
            >{{ c.label }}</button>
          </div>
        </div>

        <div v-if="seasonsList.length > 0" class="cr-rail__group">
          <span class="cr-rail__label">Season</span>
          <div class="cr-season">
            <button type="button" class="cr-season__btn" @click="seasonPickerOpen = !seasonPickerOpen">
              <span>{{ seasonPickerLabel }}</span>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </button>
            <ul v-if="seasonPickerOpen" class="cr-season__menu">
              <li>
                <button
                  type="button"
                  class="cr-season__opt"
                  :class="{ 'cr-season__opt--on': selectedSeasonId == null }"
                  @click="selectedSeasonId = null; seasonPickerOpen = false"
                >Current season</button>
              </li>
              <li v-for="s in seasonsList" :key="s.season_id">
                <button
                  type="button"
                  class="cr-season__opt"
                  :class="{ 'cr-season__opt--on': selectedSeasonId === s.season_id }"
                  @click="selectedSeasonId = s.season_id; seasonPickerOpen = false"
                >{{ s.season_name }}{{ s.is_current_season ? ' · current' : '' }}</button>
              </li>
            </ul>
          </div>
        </div>

        <div v-if="tierChipOptions.length > 0" class="cr-rail__group">
          <span class="cr-rail__label">Membership tier</span>
          <ul class="cr-check">
            <li v-for="t in tierChipOptions" :key="t.slug">
              <label class="cr-check__row">
                <span class="cr-check__box" :class="{ 'cr-check__box--on': isTierOn(t.slug) }">
                  <svg v-if="isTierOn(t.slug)" width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M3 8l3 3 7-7" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
                  </svg>
                </span>
                <span class="cr-check__name">{{ t.name }}</span>
                <input
                  type="checkbox"
                  :checked="isTierOn(t.slug)"
                  class="cr-check__input"
                  @change="toggleTier(t.slug)"
                />
              </label>
            </li>
          </ul>
        </div>

        <div v-for="f in chipFacets" :key="f.slug" class="cr-rail__group">
          <div class="cr-rail__label-row">
            <span class="cr-rail__label">{{ f.label }}</span>
            <span class="cr-rail__facet-tag">Facet</span>
          </div>
          <div class="cr-rail__chips">
            <button
              v-for="o in f.options"
              :key="o.value"
              type="button"
              class="cr-chip cr-chip--sm"
              :class="{ 'cr-chip--on': isFacetValueOn(f.slug, o.value) }"
              @click="toggleFacetValue(f.slug, o.value)"
            >{{ o.label }}</button>
          </div>
        </div>

        <div class="cr-rail__group">
          <span class="cr-rail__label">Deliverability</span>
          <label class="cr-check__row cr-check__row--bare">
            <span class="cr-check__box" :class="{ 'cr-check__box--on': excludeRevoked }">
              <svg v-if="excludeRevoked" width="10" height="10" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M3 8l3 3 7-7" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </span>
            <span class="cr-check__name">Exclude revoked accounts</span>
            <input v-model="excludeRevoked" type="checkbox" class="cr-check__input" />
          </label>
        </div>
      </aside>

      <!-- Preview column -->
      <section class="cr-list">
        <div class="cr-list__head">
          <div class="cr-search">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="11" cy="11" r="7" stroke="currentColor" stroke-width="1.8"/>
              <path d="M21 21l-4.3-4.3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
            </svg>
            <input
              v-model="searchQuery"
              type="text"
              placeholder="Search name, email, or phone…"
              autocomplete="off"
              spellcheck="false"
            />
            <button v-if="searchQuery.length > 0" type="button" class="cr-search__x" @click="searchQuery = ''" aria-label="Clear">×</button>
          </div>
          <div class="cr-sort">
            <button type="button" class="cr-sort__btn" @click="sortOpen = !sortOpen">
              <span class="cr-sort__eyebrow">Sort</span>
              <span class="cr-sort__value">{{ sortLabel }}</span>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
              </svg>
            </button>
            <ul v-if="sortOpen" class="cr-sort__menu">
              <li v-for="opt in SORT_OPTIONS" :key="opt.value">
                <button
                  type="button"
                  class="cr-sort__opt"
                  :class="{ 'cr-sort__opt--on': sortKey === opt.value }"
                  @click="sortKey = opt.value; sortOpen = false"
                >{{ opt.label }}</button>
              </li>
            </ul>
          </div>
        </div>

        <div v-if="activeChips.length > 0" class="cr-active">
          <span class="cr-active__eyebrow">Active</span>
          <span
            v-for="c in activeChips"
            :key="c.key"
            class="cr-active__chip"
            :class="{ 'cr-active__chip--accent': c.accent }"
          >
            {{ c.label }}
            <button type="button" class="cr-active__x" @click="c.onClear" aria-label="Clear">×</button>
          </span>
        </div>

        <div class="cr-count-row">
          <div class="cr-count-row__left">
            <span class="cr-count-row__num">{{ total ?? '—' }} {{ total === 1 ? 'member' : 'members' }}</span>
            <span class="cr-count-row__hint">match these filters</span>
          </div>
        </div>

        <!-- Member preview rows -->
        <ul v-if="members.length > 0" class="cr-rows">
          <li v-for="m in members" :key="m.user_id" class="cr-row">
            <div class="cr-row__avatar">
              <img v-if="m.avatar_url" :src="m.avatar_url" :alt="m.name" />
              <span v-else>{{ initials(m.name) }}</span>
            </div>
            <div class="cr-row__main">
              <div class="cr-row__name">{{ m.name }}</div>
              <div class="cr-row__meta">
                #{{ m.member_number ?? '—' }} · {{ joinedYear(m) }}
              </div>
            </div>
            <div class="cr-row__email" :class="{ 'cr-row__email--missing': !m.email }">
              <template v-if="m.email">{{ m.email }}</template>
              <template v-else>
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <circle cx="8" cy="8" r="6.4" stroke="currentColor" stroke-width="1.6"/>
                  <path d="M8 5v3M8 10.5v.1" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
                </svg>
                No email on file
              </template>
            </div>
            <div class="cr-row__tier">{{ m.membership?.type_name ?? '—' }}</div>
            <div class="cr-row__dues" :data-tone="duesTone(m)">{{ duesLabel(m) }}</div>
          </li>
        </ul>
        <div v-else-if="loading" class="cr-empty">Loading members…</div>
        <div v-else class="cr-empty">
          No members match these filters.
          <button type="button" class="cr-link" @click="resetAllFilters">Reset filters</button>
        </div>

        <div class="cr-foot">
          <span class="cr-foot__counter">
            Showing {{ members.length }} of {{ total ?? '—' }}
          </span>
          <button
            v-if="hasNextPage"
            type="button"
            class="cr-foot__more"
            :disabled="loadingMore"
            @click="load({ append: true })"
          >{{ loadingMore ? 'Loading…' : 'Load more' }}</button>
        </div>
      </section>

      <!-- Audience summary -->
      <aside class="cr-aud">
        <div class="cr-aud__card">
          <div class="cr-aud__eyebrow">
            <span class="cr-aud__dot"></span>
            <span>Audience · live</span>
          </div>
          <div class="cr-aud__num-row">
            <span class="cr-aud__num">{{ total ?? '—' }}</span>
            <span class="cr-aud__num-label">will receive this email</span>
          </div>
          <p class="cr-aud__desc">
            The count updates as you change filters. Members without an email,
            who've unsubscribed, or whose account is revoked drop out at send time.
          </p>
        </div>
        <div class="cr-aud__hint">
          <div class="cr-aud__hint-head">Save this as a segment</div>
          <p>Giving it a name saves these exact filters so you can reuse them on the Members tab and next time you compose.</p>
          <button
            type="button"
            class="cr-aud__hint-btn"
            :disabled="total === 0 || total == null"
            @click="openSaveSegment"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            Save filter stack as segment
          </button>
        </div>
      </aside>
    </div>

    <SaveSegmentModal
      v-model:open="saveSegmentOpen"
      :club-id="clubId"
      :filters="savedSnapshot"
      @saved="onSegmentSaved"
    />
  </div>
</template>

<style scoped>
.cr { display: flex; flex-direction: column; gap: 24px; width: 100%; max-width: 1360px; margin: 0 auto; }

/* ── Segments bar ──────────────────────────────────────────── */
.cr-seg { display: flex; flex-direction: column; gap: 14px; padding: 18px 22px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 18px; }
.cr-seg__head { display: flex; align-items: flex-start; gap: 12px; }
.cr-seg__title { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; color: var(--color-ink); }
.cr-seg__eyebrow { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-ink); }
.cr-seg__hint { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); }
.cr-seg__chips { display: flex; flex-wrap: wrap; gap: 8px; }
.cr-seg__clear-row { display: flex; }

/* ── Chips (shared) ────────────────────────────────────────── */
.cr-chip { display: inline-flex; align-items: center; gap: 8px; padding: 9px 14px; background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 500; color: var(--color-ink); cursor: pointer; transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease; }
.cr-chip:hover { border-color: var(--color-ink); }
.cr-chip--on { background: var(--color-ink); border-color: var(--color-ink); color: #fff; font-weight: 600; }
.cr-chip--sm { padding: 7px 12px; font-size: 12px; }
.cr-chip--more { background: #fff; border-style: dashed; color: var(--color-fog); cursor: default; }
.cr-chip--more:hover { border-color: var(--color-hairline); }

/* ── Body (3-col grid) ─────────────────────────────────────── */
.cr-body { display: grid; grid-template-columns: 260px minmax(0, 1fr) 320px; gap: 20px; align-items: flex-start; }

/* Rail */
.cr-rail { background: #fff; border: 1px solid var(--color-hairline); border-radius: 18px; overflow: hidden; display: flex; flex-direction: column; position: sticky; top: 12px; max-height: calc(100vh - 160px); overflow-y: auto; }
.cr-rail__head { display: flex; align-items: center; justify-content: space-between; padding: 16px 18px; border-bottom: 1px solid var(--color-hairline); }
.cr-rail__head-left { display: flex; align-items: center; gap: 8px; color: var(--color-ink); }
.cr-rail__title { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-ink); }
.cr-rail__badge { display: inline-flex; align-items: center; justify-content: center; min-width: 20px; height: 20px; padding: 0 6px; background: var(--color-ink); color: #fff; border-radius: 999px; font-family: var(--font-mono); font-size: 10px; font-weight: 700; }
.cr-rail__group { display: flex; flex-direction: column; gap: 10px; padding: 16px 18px; border-bottom: 1px solid var(--color-hairline); }
.cr-rail__group:last-child { border-bottom: 0; }
.cr-rail__label { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-fog); }
.cr-rail__label-row { display: flex; align-items: center; gap: 6px; }
.cr-rail__facet-tag { font-family: var(--font-mono); font-size: 9px; letter-spacing: 0.06em; text-transform: uppercase; color: var(--color-mute); padding: 2px 6px; border: 1px solid var(--color-hairline); border-radius: 999px; }
.cr-rail__chips { display: flex; flex-wrap: wrap; gap: 6px; }

/* Rail — season picker */
.cr-season { position: relative; }
.cr-season__btn { display: flex; align-items: center; justify-content: space-between; width: 100%; padding: 10px 12px; background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 10px; font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); cursor: pointer; }
.cr-season__btn:hover { border-color: var(--color-ink); }
.cr-season__menu { position: absolute; top: calc(100% + 4px); left: 0; right: 0; list-style: none; padding: 6px; margin: 0; background: #fff; border: 1px solid var(--color-hairline); border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,0.08); z-index: 10; max-height: 240px; overflow-y: auto; }
.cr-season__opt { width: 100%; text-align: left; padding: 8px 10px; background: transparent; border: 0; border-radius: 6px; font-family: var(--font-body); font-size: 12px; color: var(--color-ink); cursor: pointer; }
.cr-season__opt:hover { background: var(--color-surface); }
.cr-season__opt--on { background: var(--color-ink); color: #fff; font-weight: 600; }
.cr-season__opt--on:hover { background: var(--color-ink); }

/* Rail — checkbox rows */
.cr-check { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; }
.cr-check__row { display: flex; align-items: center; gap: 10px; padding: 8px 10px; background: var(--color-surface); border-radius: 8px; cursor: pointer; }
.cr-check__row--bare { background: transparent; padding: 4px 0; }
.cr-check__row:hover { background: color-mix(in srgb, var(--color-surface) 70%, var(--color-hairline)); }
.cr-check__row--bare:hover { background: transparent; }
.cr-check__box { width: 16px; height: 16px; border: 1.5px solid var(--color-hairline); border-radius: 4px; background: #fff; display: inline-flex; align-items: center; justify-content: center; color: #fff; flex-shrink: 0; }
.cr-check__box--on { background: var(--color-ink); border-color: var(--color-ink); }
.cr-check__name { flex: 1; font-family: var(--font-body); font-size: 13px; color: var(--color-ink); }
.cr-check__input { position: absolute; opacity: 0; pointer-events: none; }

/* ── List column ───────────────────────────────────────────── */
.cr-list { display: flex; flex-direction: column; gap: 14px; }
.cr-list__head { display: flex; align-items: center; gap: 12px; }
.cr-search { flex: 1; display: flex; align-items: center; gap: 10px; padding: 12px 16px; background: #fff; border: 1.5px solid var(--color-ink); border-radius: 12px; color: var(--color-ink); }
.cr-search svg { color: var(--color-ink); flex-shrink: 0; }
.cr-search input { flex: 1; min-width: 0; border: 0; background: transparent; outline: none; font-family: var(--font-body); font-size: 14px; color: var(--color-ink); }
.cr-search input::placeholder { color: var(--color-mute); }
.cr-search__x { border: 0; background: transparent; color: var(--color-fog); font-size: 18px; line-height: 1; cursor: pointer; padding: 0 4px; }
.cr-search__x:hover { color: var(--color-ink); }
.cr-sort { position: relative; }
.cr-sort__btn { display: flex; align-items: center; gap: 10px; padding: 11px 14px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 12px; cursor: pointer; }
.cr-sort__btn:hover { border-color: var(--color-ink); }
.cr-sort__eyebrow { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-fog); }
.cr-sort__value { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); }
.cr-sort__menu { position: absolute; top: calc(100% + 4px); right: 0; min-width: 200px; list-style: none; padding: 6px; margin: 0; background: #fff; border: 1px solid var(--color-hairline); border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,0.08); z-index: 10; }
.cr-sort__opt { width: 100%; text-align: left; padding: 8px 10px; background: transparent; border: 0; border-radius: 6px; font-family: var(--font-body); font-size: 13px; color: var(--color-ink); cursor: pointer; }
.cr-sort__opt:hover { background: var(--color-surface); }
.cr-sort__opt--on { background: var(--color-ink); color: #fff; font-weight: 600; }
.cr-sort__opt--on:hover { background: var(--color-ink); }

/* Active filter chip row */
.cr-active { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 12px 14px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 12px; }
.cr-active__eyebrow { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-fog); margin-right: 4px; }
.cr-active__chip { display: inline-flex; align-items: center; gap: 6px; padding: 4px 4px 4px 10px; background: var(--color-surface); color: var(--color-ink); border-radius: 999px; font-family: var(--font-body); font-size: 12px; font-weight: 500; }
.cr-active__chip--accent { background: var(--color-accent-soft); color: var(--color-accent-strong); font-weight: 600; }
.cr-active__x { border: 0; background: transparent; color: inherit; opacity: 0.7; font-size: 14px; line-height: 1; padding: 0 6px; cursor: pointer; border-radius: 999px; }
.cr-active__x:hover { opacity: 1; }

/* Count row */
.cr-count-row { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 4px 4px; }
.cr-count-row__left { display: flex; align-items: baseline; gap: 10px; }
.cr-count-row__num { font-family: var(--font-display); font-size: 22px; font-weight: 600; letter-spacing: -0.015em; color: var(--color-ink); }
.cr-count-row__hint { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); }

/* Member rows */
.cr-rows { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; background: #fff; border: 1px solid var(--color-hairline); border-radius: 14px; overflow: hidden; }
.cr-row { display: flex; align-items: center; gap: 14px; padding: 12px 18px; border-bottom: 1px solid var(--color-hairline); }
.cr-row:last-child { border-bottom: 0; }
.cr-row:hover { background: color-mix(in srgb, var(--color-surface) 50%, transparent); }
.cr-row__avatar { width: 34px; height: 34px; border-radius: 999px; background: var(--color-surface); flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; font-family: var(--font-body); font-size: 12px; font-weight: 700; color: var(--color-ink); overflow: hidden; }
.cr-row__avatar img { width: 100%; height: 100%; object-fit: cover; }
.cr-row__main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.cr-row__name { font-family: var(--font-body); font-size: 13.5px; font-weight: 600; color: var(--color-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cr-row__meta { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); }
.cr-row__email { width: 200px; flex-shrink: 0; font-family: var(--font-body); font-size: 12.5px; color: var(--color-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-flex; align-items: center; gap: 6px; }
.cr-row__email--missing { color: var(--color-danger); font-weight: 600; }
.cr-row__tier { width: 100px; flex-shrink: 0; font-family: var(--font-body); font-size: 12px; color: var(--color-fog); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cr-row__dues { width: 64px; text-align: right; flex-shrink: 0; font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; }
.cr-row__dues[data-tone="paid"] { color: var(--color-success); }
.cr-row__dues[data-tone="due"] { color: #B45309; }
.cr-row__dues[data-tone="overdue"] { color: var(--color-danger); }
.cr-row__dues[data-tone="waived"] { color: var(--color-fog); }
.cr-row__dues[data-tone="muted"] { color: var(--color-mute); }

.cr-empty { padding: 32px 18px; background: #fff; border: 1px dashed var(--color-hairline); border-radius: 14px; text-align: center; font-family: var(--font-body); font-size: 13px; color: var(--color-fog); display: flex; flex-direction: column; gap: 10px; align-items: center; }

.cr-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 4px 4px; }
.cr-foot__counter { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); }
.cr-foot__more { padding: 7px 16px; border: 1px solid var(--color-hairline); border-radius: 999px; background: #fff; font-family: var(--font-body); font-size: 12px; font-weight: 600; color: var(--color-ink); cursor: pointer; }
.cr-foot__more:hover:not(:disabled) { border-color: var(--color-ink); }
.cr-foot__more:disabled { opacity: 0.5; cursor: wait; }

/* ── Audience sidebar ──────────────────────────────────────── */
.cr-aud { display: flex; flex-direction: column; gap: 14px; position: sticky; top: 12px; }
.cr-aud__card { padding: 20px 22px; background: var(--color-ink); color: #fff; border-radius: 18px; display: flex; flex-direction: column; gap: 12px; }
.cr-aud__eyebrow { display: inline-flex; align-items: center; gap: 8px; font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: rgba(255,255,255,0.56); }
.cr-aud__dot { width: 6px; height: 6px; border-radius: 999px; background: #22C55E; }
.cr-aud__num-row { display: flex; align-items: baseline; gap: 10px; }
.cr-aud__num { font-family: var(--font-display); font-size: 48px; font-weight: 600; letter-spacing: -0.02em; line-height: 1; color: #fff; }
.cr-aud__num-label { font-family: var(--font-body); font-size: 13px; color: rgba(255,255,255,0.72); }
.cr-aud__desc { font-family: var(--font-body); font-size: 12px; color: rgba(255,255,255,0.56); line-height: 1.55; margin: 0; }

.cr-aud__hint { padding: 18px 20px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 16px; display: flex; flex-direction: column; gap: 10px; }
.cr-aud__hint-head { font-family: var(--font-body); font-size: 11px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-ink); }
.cr-aud__hint p { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); line-height: 1.55; margin: 0; }
.cr-aud__hint-btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; padding: 10px 16px; margin-top: 4px; background: var(--color-ink); border: 1px solid var(--color-ink); border-radius: 999px; font-family: var(--font-body); font-size: 12px; font-weight: 600; color: #fff; cursor: pointer; }
.cr-aud__hint-btn:hover:not(:disabled) { background: var(--color-graphite); border-color: var(--color-graphite); }
.cr-aud__hint-btn:disabled { opacity: 0.5; cursor: not-allowed; }

/* Links */
.cr-link { border: 0; background: transparent; font-family: var(--font-body); font-size: 12px; font-weight: 600; color: var(--color-ink); text-decoration: underline; text-underline-offset: 3px; cursor: pointer; padding: 0; }
.cr-link:hover { opacity: 0.8; }

/* ── Responsive — stack on narrow shells ───────────────────── */
@media (max-width: 1199px) {
  .cr-body { grid-template-columns: 240px minmax(0, 1fr); }
  .cr-aud { grid-column: 1 / -1; position: static; flex-direction: row; }
  .cr-aud__card, .cr-aud__hint { flex: 1; }
}
@media (max-width: 899px) {
  .cr-body { grid-template-columns: 1fr; }
  .cr-rail { position: static; max-height: none; }
  .cr-aud { flex-direction: column; }
}
</style>
