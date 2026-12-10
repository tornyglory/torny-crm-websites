<script setup lang="ts">
/**
 * Honour Board Search — the full searchable "wall of names" as a block.
 *
 * Same UX as the Nuxt `/honour-board` page (which uses this same UI as a
 * fallback), but portable so owners can drop it onto any page from the CRM
 * palette. Reads brief 31's public endpoints via the api-client — no auth.
 *
 * Needs the club slug at render time. In the club-sites Nuxt app, that's
 * injected via `BlockContext.clubSlug`. In the CRM preview the context has
 * no slug, so the block renders a friendly placeholder instead of firing
 * off requests that would 404.
 */
import { computed, inject, isRef, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import {
  honourBoard,
  type PublicHonourCategory,
  type PublicHonourEntry,
  type PublicHonourEntriesResponse,
} from '@torny/api-client'
import Skeleton from '../components/Skeleton.vue'
import TornySelect from '../components/TornySelect.vue'
import {
  BLOCK_CONTEXT_KEY,
  type BlockContext,
  type HonourBoardSearchProps,
} from '../types'

const props = withDefaults(defineProps<HonourBoardSearchProps>(), {
  eyebrow: '',
  heading: 'The honour board.',
  description: 'Every winner of every event since we opened. Names on the wall, names on this page.',
  pageSize: 50,
})

// PageRenderer provides BlockContext as a computed ref; the CRM preview may
// pass a plain object. Handle both.
const ctxRef = inject<Ref<BlockContext> | BlockContext | null>(BLOCK_CONTEXT_KEY, null)
const ctx = computed<BlockContext | null>(() => {
  if (!ctxRef) return null
  return isRef(ctxRef) ? ctxRef.value : ctxRef
})
// Brief 110 — SAM-side /public/clubs/:slug/honour-board +
// /honour-categories key on subdomain, not clubs_data.slug. Prefer
// `clubSubdomain`; fall back to `clubSlug` for hosts that haven't
// plumbed brief 110 yet.
const clubSlug = computed<string | null>(
  () => ctx.value?.clubSubdomain ?? ctx.value?.clubSlug ?? null,
)
const brand = computed(() => ctx.value?.brandPrimary ?? 'var(--accent)')

// ── Filter / search / sort / paging ────────────────────────────
type SortDir = 'year_desc' | 'year_asc'
const activeCategorySlug = ref<string | 'all'>('all')

/** Read `?q=` off the current URL. Content-blocks has no `vue-router`
 *  dep (shared between Nuxt + CRM editor + Vite), so we go straight to
 *  `window.location`. Safe on SSR — returns '' when `window` is absent
 *  so the initial server-rendered state is "all entries", and
 *  hydration + the popstate listener below pick up the real value. */
function readQParam(): string {
  if (typeof window === 'undefined') return ''
  const params = new URLSearchParams(window.location.search)
  return (params.get('q') ?? '').trim()
}

const searchQuery = ref(readQParam())
const sortDir = ref<SortDir>('year_desc')
const offset = ref(0)

// Player links are plain <a href>, intercepted by the Nuxt layout's global
// click handler and turned into `router.push` (SPA nav, no document reload).
// SPA nav doesn't emit `popstate` — that's browser back/forward only — so
// the layout dispatches a `torny:urlchange` event after every intercepted
// nav. We listen for both so the search input syncs on forward clicks AND
// back/forward.
function syncFromUrl() {
  const next = readQParam()
  if (searchQuery.value !== next) searchQuery.value = next
}
onMounted(() => {
  if (typeof window === 'undefined') return
  // Re-read on mount — SSR couldn't see the URL, so pick it up now.
  syncFromUrl()
  window.addEventListener('popstate', syncFromUrl)
  window.addEventListener('torny:urlchange', syncFromUrl)
})
onBeforeUnmount(() => {
  if (typeof window === 'undefined') return
  window.removeEventListener('popstate', syncFromUrl)
  window.removeEventListener('torny:urlchange', syncFromUrl)
})

const sortOptions = [
  { value: 'year_desc' as const, label: 'Newest first' },
  { value: 'year_asc' as const, label: 'Oldest first' },
]

// Debounced search — resets offset so we don't paginate into stale results.
// Seed with the initial `?q=` value so the first entries fetch is already
// filtered (no 250 ms "full list then snap to filtered" flash on deep links
// from an outside referrer).
const debouncedSearch = ref(searchQuery.value)
let searchDebounce: ReturnType<typeof setTimeout> | null = null
watch(searchQuery, (q) => {
  if (searchDebounce) clearTimeout(searchDebounce)
  searchDebounce = setTimeout(() => {
    debouncedSearch.value = q.trim()
    offset.value = 0
  }, 250)
})
watch([activeCategorySlug, sortDir], () => { offset.value = 0 })

// ── Fetches ────────────────────────────────────────────────────
const categories = ref<PublicHonourCategory[]>([])
// Start `true` so the skeleton fires on the very first render (before
// onMounted → loadCategories kicks in) — otherwise a page nav that
// lands on this block flashes the "coming together" empty state for
// one tick before the fetch flips it to true.
const catsLoading = ref(true)

const categoryOptions = computed(() => [
  { value: 'all', label: 'All' },
  ...categories.value.map((c) => ({ value: c.slug, label: c.name })),
])

const entries = ref<PublicHonourEntry[]>([])
const total = ref(0)
const hasMore = ref(false)
// Same reasoning — the results-table skeleton needs to fire on first
// render so the empty "No results." state doesn't flash.
const entriesLoading = ref(true)

let entriesAbort: AbortController | null = null

async function loadCategories() {
  const slug = clubSlug.value
  if (!slug) return
  catsLoading.value = true
  try {
    categories.value = await honourBoard.publicListCategories(slug)
  } catch {
    categories.value = []
  } finally {
    catsLoading.value = false
  }
}

async function loadEntries() {
  const slug = clubSlug.value
  if (!slug) {
    entries.value = []
    total.value = 0
    hasMore.value = false
    return
  }
  if (entriesAbort) entriesAbort.abort()
  entriesAbort = new AbortController()
  entriesLoading.value = true
  try {
    const res: PublicHonourEntriesResponse = await honourBoard.publicListEntries(
      slug,
      {
        categorySlug: activeCategorySlug.value === 'all' ? undefined : activeCategorySlug.value,
        search: debouncedSearch.value || undefined,
        sort: sortDir.value,
        limit: props.pageSize,
        offset: offset.value,
      },
      { signal: entriesAbort.signal },
    )
    if (offset.value === 0) {
      entries.value = res.entries
    } else {
      entries.value = [...entries.value, ...res.entries]
    }
    total.value = res.total
    hasMore.value = res.has_more
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return
    if (offset.value === 0) {
      entries.value = []
      total.value = 0
      hasMore.value = false
    }
  } finally {
    entriesLoading.value = false
  }
}

onMounted(() => {
  if (clubSlug.value) {
    void loadCategories()
    void loadEntries()
  }
})
watch(clubSlug, () => {
  offset.value = 0
  void loadCategories()
  void loadEntries()
})
watch([activeCategorySlug, debouncedSearch, sortDir, offset], () => {
  void loadEntries()
})

// ── Derived display state ──────────────────────────────────────
const totalAcrossCategories = computed(() =>
  categories.value.reduce((sum: number, c: PublicHonourCategory) => sum + (c.entry_count ?? 0), 0),
)

const activeCategoryLabel = computed(() =>
  activeCategorySlug.value === 'all'
    ? 'All categories'
    : (categories.value.find((c: PublicHonourCategory) => c.slug === activeCategorySlug.value)?.name ?? 'Category'),
)

const yearRange = computed<string | null>(() => {
  if (activeCategorySlug.value !== 'all') {
    const c = categories.value.find((c: PublicHonourCategory) => c.slug === activeCategorySlug.value)
    if (c?.earliest_year && c.latest_year) {
      return c.earliest_year === c.latest_year ? `${c.latest_year}` : `${c.earliest_year}–${c.latest_year}`
    }
  } else {
    const earliest = categories.value.reduce<number | null>(
      (acc: number | null, c: PublicHonourCategory) => (c.earliest_year != null && (acc == null || c.earliest_year < acc) ? c.earliest_year : acc),
      null,
    )
    const latest = categories.value.reduce<number | null>(
      (acc: number | null, c: PublicHonourCategory) => (c.latest_year != null && (acc == null || c.latest_year > acc) ? c.latest_year : acc),
      null,
    )
    if (earliest && latest) return earliest === latest ? `${latest}` : `${earliest}–${latest}`
  }
  return null
})
function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => (w[0] ?? '').toUpperCase())
    .join('')
}

/** Stable-per-key colour palette (same values as HonourBoardBlock's).
 *  Used to tint the champion avatar per team and the rail dot per
 *  category so the wall doesn't read as one giant grey table. */
const AVATAR_PALETTE: Array<{ from: string; to: string; ring: string }> = [
  { from: '#F5A623', to: '#E85D5D', ring: '#F5A623' },
  { from: '#7C3AED', to: '#DB2777', ring: '#A855F7' },
  { from: '#0EA5E9', to: '#0369A1', ring: '#38BDF8' },
  { from: '#10B981', to: '#0F766E', ring: '#34D399' },
  { from: '#F97316', to: '#B45309', ring: '#FB923C' },
  { from: '#3B82F6', to: '#1E3A8A', ring: '#60A5FA' },
  { from: '#EC4899', to: '#831843', ring: '#F472B6' },
]
function hashCode(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return Math.abs(h)
}
function paletteFor(key: string): { from: string; to: string; ring: string } {
  return AVATAR_PALETTE[hashCode(key) % AVATAR_PALETTE.length]!
}
/** Identity key used for tinting a row consistently across renders. */
function teamKey(entry: PublicHonourEntry): string {
  return [...entry.players]
    .map((p) => (p.user_id !== null ? `u:${p.user_id}` : `n:${p.display_name.toLowerCase()}`))
    .sort()
    .join('|') || `e:${entry.entry_id}`
}

function formatAwarded(iso: string | null | undefined): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString('en-NZ', { month: 'short', year: 'numeric' })
  } catch {
    return '—'
  }
}

function loadMore() {
  if (hasMore.value) offset.value += entries.value.length
}
</script>

<template>
  <section class="hbs" :data-block-tone="tone">
    <!-- Head -->
    <header class="hbs__head">
      <div v-if="props.eyebrow || (categories.length && yearRange)" class="hbs__eyebrow">
        <template v-if="props.eyebrow">{{ props.eyebrow }}</template>
        <template v-else-if="categories.length && yearRange">
          {{ categories.length }} categor{{ categories.length === 1 ? 'y' : 'ies' }} · {{ yearRange }}
        </template>
      </div>
      <h2 class="hbs__title" :data-sh="props.headingSize">{{ props.heading }}</h2>
      <p v-if="props.description" class="hbs__sub">{{ props.description }}</p>
    </header>

    <!-- CRM-preview placeholder — clubSlug is only injected on the public site. -->
    <div v-if="!clubSlug" class="hbs__placeholder">
      <div class="hbs__placeholder-title">Honour board search</div>
      <p>Preview shows on the public site — this block renders a searchable table of every entry across every category.</p>
    </div>

    <!-- Initial-load skeleton — shape-matches the real UI so nothing pops. -->
    <div
      v-else-if="catsLoading && categories.length === 0"
      class="hbs__grid"
      aria-busy="true"
      aria-label="Loading honour board"
    >
      <aside class="rail rail--skel">
        <div class="rail__label">Categories</div>
        <ul class="rail__list">
          <li v-for="n in 7" :key="n" class="rail__item rail__item--skel">
            <Skeleton :width="`${72 - n * 4}%`" />
          </li>
        </ul>
      </aside>
      <section class="results">
        <header class="results__head">
          <Skeleton width="160px" />
          <div class="results__title-row" style="margin-top: 10px;">
            <Skeleton width="220px" height-variant="xl" />
          </div>
        </header>
        <div class="results__skel">
          <div class="results__skel-header">
            <Skeleton width="60px" />
            <Skeleton width="120px" />
            <Skeleton width="120px" />
            <Skeleton width="80px" />
            <Skeleton width="90px" />
          </div>
          <div v-for="n in 6" :key="n" class="results__skel-row">
            <Skeleton width="42px" />
            <div class="results__skel-champ">
              <Skeleton width="32px" height="32px" radius="pill" />
              <Skeleton :width="`${65 - n * 4}%`" />
            </div>
            <Skeleton :width="`${45 - n * 3}%`" />
            <Skeleton width="52px" />
            <Skeleton width="72px" />
          </div>
        </div>
      </section>
    </div>

    <!-- Search + filters -->
    <div v-else-if="totalAcrossCategories > 0" class="hbs__toolbar">
      <div class="hbs__search">
        <svg class="hbs__search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
        </svg>
        <input
          v-model="searchQuery"
          class="hbs__search-input"
          :placeholder="`Search ${totalAcrossCategories} champion${totalAcrossCategories === 1 ? '' : 's'} — name, year, category…`"
          autocomplete="off"
        />
        <button v-if="searchQuery" type="button" class="hbs__search-clear" @click="searchQuery = ''" aria-label="Clear search">×</button>
      </div>
      <div class="hbs__filters">
        <TornySelect
          v-model="sortDir"
          label="Sort"
          :options="sortOptions"
        />
        <TornySelect
          v-model="activeCategorySlug"
          label="Category"
          :options="categoryOptions"
        />
      </div>
    </div>

    <!-- Body: rail + table -->
    <div v-if="clubSlug && totalAcrossCategories > 0" class="hbs__grid">
      <aside class="rail" aria-label="Category filter">
        <div class="rail__label">Categories</div>
        <ul class="rail__list">
          <li>
            <button
              type="button"
              class="rail__item"
              :class="{ 'rail__item--active': activeCategorySlug === 'all' }"
              @click="activeCategorySlug = 'all'"
            >
              <span class="rail__item-dot" />
              <span class="rail__item-name">All categories</span>
              <span class="rail__item-count">{{ totalAcrossCategories }}</span>
            </button>
          </li>
          <li v-for="c in categories" :key="c.slug">
            <button
              type="button"
              class="rail__item"
              :class="{ 'rail__item--active': activeCategorySlug === c.slug }"
              @click="activeCategorySlug = c.slug"
            >
              <span class="rail__item-dot" :style="{ background: paletteFor(c.slug).from } as any" />
              <span class="rail__item-name">{{ c.name }}</span>
              <span class="rail__item-count">{{ c.entry_count }}</span>
            </button>
          </li>
        </ul>
      </aside>

      <section class="results">
        <header class="results__head">
          <div class="results__eyebrow">
            {{ activeCategoryLabel }}<template v-if="yearRange"> · {{ yearRange }}</template>
          </div>
          <div class="results__title-row">
            <h3 class="results__title">
              <span class="results__count">{{ total }}</span>
              champion{{ total === 1 ? '' : 's' }}
            </h3>
            <div v-if="debouncedSearch" class="results__hint">Filtered by "{{ debouncedSearch }}"</div>
          </div>
        </header>

        <div v-if="entriesLoading && entries.length === 0" class="results__skel">
          <div class="results__skel-header">
            <Skeleton width="60px" />
            <Skeleton width="120px" />
            <Skeleton width="120px" />
            <Skeleton width="80px" />
            <Skeleton width="90px" />
          </div>
          <div v-for="n in 5" :key="n" class="results__skel-row">
            <Skeleton width="42px" />
            <div class="results__skel-champ">
              <Skeleton width="32px" height="32px" radius="pill" />
              <Skeleton :width="`${60 - n * 4}%`" />
            </div>
            <Skeleton :width="`${40 - n * 3}%`" />
            <Skeleton width="52px" />
            <Skeleton width="72px" />
          </div>
        </div>

        <div v-else-if="entries.length === 0" class="results__empty">
          <div class="results__empty-title">No results.</div>
          <p>Try a different category or clear the search.</p>
        </div>

        <table v-else class="results__table">
          <thead>
            <tr>
              <th class="col-year">Year</th>
              <th class="col-champ">Champion</th>
              <th class="col-awarded">Awarded</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="e in entries" :key="e.entry_id" class="row">
              <td class="col-year">
                <div class="row__year">{{ e.year ?? '—' }}</div>
                <div v-if="activeCategorySlug === 'all'" class="row__cat">{{ e.category_name }}</div>
              </td>
              <td class="col-champ">
                <div class="row__champ">
                  <span
                    class="row__avatar"
                    :style="{
                      backgroundImage: `linear-gradient(160deg, ${paletteFor(teamKey(e)).from} 0%, ${paletteFor(teamKey(e)).to} 100%)`,
                      boxShadow: `0 2px 8px ${paletteFor(teamKey(e)).ring}55`,
                    } as any"
                  >{{ initialsOf(e.players[0]?.display_name ?? '') }}</span>
                  <div class="row__names">
                    <div class="row__name">
                      <!-- Clicking a player name re-filters this very
                           page to their name (populates the search
                           input + updates the SEO meta). Used to point
                           at /players/:userId but that route is
                           per-club and often unpublished. -->
                      <template v-for="(p, i) in e.players" :key="p.user_id ?? p.display_name">
                        <a
                          v-if="p.display_name"
                          :href="`/honour-board?q=${encodeURIComponent(p.display_name)}`"
                          class="row__player-link"
                        >{{ p.display_name }}</a>
                        <span v-else>{{ p.display_name }}</span>
                        <span v-if="i < e.players.length - 1">, </span>
                      </template>
                    </div>
                    <div v-if="e.players.length > 1" class="row__positions">
                      <template v-for="(p, i) in e.players" :key="`${p.user_id ?? p.display_name}-pos`">
                        <span v-if="p.position">{{ p.position }}</span>
                        <span v-if="i < e.players.length - 1 && p.position" class="row__positions-sep">·</span>
                      </template>
                    </div>
                    <div v-if="e.note" class="row__note">{{ e.note }}</div>
                  </div>
                </div>
                <!-- Mobile-only summary row: shows the awarded placement
                     (1st / 2nd / etc.). Hidden on desktop where it has
                     its own column. -->
                <div v-if="e.score" class="row__meta-mobile">{{ e.score }}</div>
              </td>
              <td class="col-awarded">{{ e.score || '—' }}</td>
            </tr>
          </tbody>
        </table>

        <footer v-if="hasMore" class="results__foot">
          <button type="button" class="results__load" :disabled="entriesLoading" @click="loadMore">
            {{ entriesLoading ? 'Loading…' : 'Load older' }}
          </button>
        </footer>
      </section>
    </div>

    <div v-else-if="clubSlug" class="hbs__empty">
      <div class="hbs__empty-title">Honour board is coming together.</div>
      <p>Once results are recorded, they'll show up here — championship winners, pennant sides, life members.</p>
    </div>
  </section>
</template>

<style scoped>
.hbs {
  display: flex;
  flex-direction: column;
  gap: 40px;
  /* Match HeroBlock + HonourBoardBlock + EventListBlock: break out of the
     parent .page-blocks max-width so the block spans the viewport.
     Horizontal padding aligns the inner rail + table with the site's
     reading rhythm on ultrawide. */
  width: 100vw;
  margin-left: calc(50% - 50vw);
  margin-right: calc(50% - 50vw);
  padding: 64px max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
  box-sizing: border-box;
}

.hbs__head { display: flex; flex-direction: column; gap: 12px; max-width: 720px; }
.hbs__eyebrow { font-family: var(--font-mono); font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--text-muted); font-weight: 700; }
.hbs__title { font-family: var(--font-display); font-size: clamp(40px, 5vw, 64px); font-weight: var(--weight-semibold, 600); letter-spacing: -0.02em; margin: 0; color: var(--text-primary); line-height: 1.05; }
.hbs__sub { font-family: var(--font-body); font-size: 15px; color: var(--color-graphite); margin: 0; line-height: 1.55; max-width: 560px; }

.hbs__placeholder { padding: 40px; text-align: center; background: var(--surface-raised); border: 1px dashed var(--border); border-radius: var(--radius-md, 16px); font-family: var(--font-body); color: var(--color-graphite); }
.hbs__placeholder-title { font-family: var(--font-display); font-size: 18px; font-weight: 700; color: var(--text-primary); margin-bottom: 6px; }

.hbs__toolbar { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.hbs__search { position: relative; flex: 1; min-width: 280px; }
.hbs__search-icon { position: absolute; left: 14px; top: 50%; transform: translateY(-50%); color: var(--text-muted); pointer-events: none; }
.hbs__search-input { width: 100%; padding: 12px 44px 12px 42px; border: 1px solid var(--border); border-radius: var(--radius-md, 10px); font-family: var(--font-body); font-size: 14px; background: #fff; color: var(--text-primary); }
.hbs__search-input:focus { outline: none; border-color: var(--brand); box-shadow: 0 0 0 3px color-mix(in oklab, var(--brand) 15%, transparent); }
.hbs__search-clear { position: absolute; right: 10px; top: 50%; transform: translateY(-50%); background: transparent; border: 0; font-size: 20px; color: var(--text-muted); cursor: pointer; padding: 0 6px; line-height: 1; }
.hbs__filters { display: flex; gap: 10px; }

.hbs__grid { display: grid; grid-template-columns: 220px 1fr; gap: 24px; align-items: start; }

.rail { position: sticky; top: 24px; padding: 12px 8px; background: #fff; border: 1px solid var(--border); border-radius: var(--radius-md, 14px); }
.rail__label { font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--text-muted); font-weight: 700; padding: 6px 12px 10px; }
.rail__list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 2px; }
.rail__item { display: flex; align-items: center; gap: 10px; width: 100%; padding: 9px 12px; background: transparent; border: 0; border-radius: var(--radius-sm, 8px); cursor: pointer; text-align: left; font-family: var(--font-body); font-size: 13px; color: var(--color-graphite); }
.rail__item:hover { background: var(--surface-raised); color: var(--text-primary); }
.rail__item--active { background: color-mix(in oklab, var(--brand) 12%, transparent); color: var(--text-primary); font-weight: 600; }
.rail__item-dot { width: 6px; height: 6px; border-radius: var(--radius-pill, 999px); background: var(--border); flex-shrink: 0; }
.rail__item--active .rail__item-dot { background: var(--brand); }
.rail__item-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rail__item-count { font-family: var(--font-mono); font-size: 11px; color: var(--text-muted); flex-shrink: 0; }
.rail__item--active .rail__item-count { color: var(--color-graphite); }

.results { position: relative; min-width: 0; background: #fff; border: 1px solid var(--border); border-radius: var(--radius-md, 14px); overflow: hidden; }
.results::before { content: ''; position: absolute; top: 0; left: 0; right: 0; height: 3px; background: linear-gradient(90deg, #F5A623 0%, #E85D5D 30%, #7C3AED 60%, #0EA5E9 100%); }
.results__head { padding: 20px 20px 16px; border-bottom: 1px solid var(--border); }
.results__eyebrow { font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--text-muted); font-weight: 700; margin-bottom: 8px; }
.results__title-row { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.results__title { font-family: var(--font-display); font-size: 28px; font-weight: 700; letter-spacing: -0.02em; color: var(--text-primary); margin: 0; }
.results__count { color: var(--brand); }
.results__hint { font-family: var(--font-body); font-size: 12px; color: var(--text-muted); }

.results__table { width: 100%; border-collapse: collapse; font-family: var(--font-body); }
.results__table thead th { padding: 12px 16px; background: var(--surface-raised); font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--text-muted); text-align: left; border-bottom: 1px solid var(--border); }
.results__table tbody tr { border-bottom: 1px solid var(--border); }
.results__table tbody tr:last-child { border-bottom: 0; }
.results__table td { padding: 14px 16px; vertical-align: middle; color: var(--text-primary); font-size: 14px; }

.col-year { width: 100px; font-family: var(--font-mono); font-weight: 700; font-size: 15px; }
.col-year .row__cat { font-family: var(--font-body); font-size: 11px; color: var(--text-muted); font-weight: 500; margin-top: 4px; }
.col-champ { min-width: 240px; }
.row__champ { display: flex; align-items: center; gap: 12px; }
.row__avatar { width: 32px; height: 32px; border-radius: var(--radius-pill, 999px); display: inline-flex; align-items: center; justify-content: center; color: #fff; font-family: var(--font-display); font-size: 11px; font-weight: 700; flex-shrink: 0; }
.row__names { min-width: 0; }
.row__name { font-family: var(--font-display); font-weight: 600; color: var(--text-primary); }
.row__player-link { color: inherit; text-decoration: none; border-bottom: 1px solid transparent; transition: border-color 120ms; }
.row__player-link:hover { border-bottom-color: var(--brand); }
.row__positions { font-family: var(--font-mono); font-size: 10px; color: var(--text-muted); letter-spacing: 0.06em; text-transform: uppercase; margin-top: 3px; display: flex; gap: 6px; flex-wrap: wrap; }
.row__positions-sep { opacity: 0.5; }
.row__note { font-family: var(--font-body); font-size: 12px; color: var(--text-muted); margin-top: 4px; font-style: italic; }
.row__meta-mobile { display: none; font-family: var(--font-mono); font-size: 11px; color: var(--text-muted); margin-top: 4px; padding-left: 44px; }
.row__meta-mobile-sep { color: var(--text-muted); }
.col-awarded { font-family: var(--font-mono); font-weight: 600; color: var(--color-graphite); width: 120px; white-space: nowrap; }

.results__loading, .results__empty { padding: 48px 20px; text-align: center; color: var(--text-muted); font-family: var(--font-body); }
.results__empty-title { font-family: var(--font-display); font-size: 18px; font-weight: 600; color: var(--text-primary); margin-bottom: 6px; }

/* Skeleton table body — matches the real thead + row layout so the swap
   doesn't reflow when data lands. */
.results__skel { display: flex; flex-direction: column; }
.results__skel-header { display: grid; grid-template-columns: 100px minmax(240px, 1fr) 160px 100px 130px; gap: 16px; align-items: center; padding: 14px 16px; background: var(--surface-raised); border-bottom: 1px solid var(--border); }
.results__skel-row { display: grid; grid-template-columns: 100px minmax(240px, 1fr) 160px 100px 130px; gap: 16px; align-items: center; padding: 16px; border-bottom: 1px solid var(--border); }
.results__skel-row:last-child { border-bottom: 0; }
.results__skel-champ { display: flex; align-items: center; gap: 12px; min-width: 0; }

.rail--skel { pointer-events: none; }
.rail__item--skel { padding: 12px 12px; pointer-events: none; }

@media (max-width: 900px) {
  .results__skel-header, .results__skel-row { grid-template-columns: 70px minmax(160px, 1fr) 80px; }
  .results__skel-header > :nth-child(n+4), .results__skel-row > :nth-child(n+4) { display: none; }
}

.results__foot { padding: 16px 20px; border-top: 1px solid var(--border); display: flex; justify-content: center; }
.results__load { padding: 10px 20px; background: var(--color-accent, var(--surface-ink)); color: #fff; border: 0; border-radius: var(--radius-pill, 999px); font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; }
.results__load:hover:not(:disabled) { background: var(--color-graphite); }
.results__load:disabled { opacity: 0.5; cursor: default; }

.hbs__empty { padding: 48px; text-align: center; background: var(--surface-raised); border: 1px dashed var(--border); border-radius: var(--radius-md, 16px); font-family: var(--font-body); color: var(--text-muted); }
.hbs__empty-title { font-family: var(--font-display); font-size: 18px; font-weight: 600; color: var(--text-primary); margin-bottom: 6px; }

@media (max-width: 900px) {
  .hbs__grid { grid-template-columns: 1fr; }
  .rail { position: static; }
  .rail__list { flex-direction: row; overflow-x: auto; gap: 6px; padding-bottom: 6px; }
  .rail__item { flex-shrink: 0; padding: 8px 14px; background: var(--surface-raised); border-radius: var(--radius-pill, 999px); }
  .rail__item--active { background: var(--color-accent, var(--surface-ink)); color: #fff; }
  .rail__item--active .rail__item-count { color: rgba(255,255,255,0.7); }
  .rail__item-dot { display: none; }
}

/* ─────────────────────────────────────────────────────────────────
   Mobile (≤640px) — stacked card list.
   See Paper mobile artboard "Honour Board · Full page · Mobile".
   Table → vertical list, each champion as a row with year | avatar +
   name on the right and a combined mono meta line (score · runner-up
   · awarded) underneath. Rail dropdowns-only — no chip bar.
───────────────────────────────────────────────────────────────── */
@media (max-width: 640px) {
  .hbs {
    gap: 20px;
    padding: 32px 20px 48px;
    width: 100vw;
    max-width: 100vw;
    box-sizing: border-box;
    overflow-x: hidden;
  }
  /* Guard against any descendant element forcing horizontal overflow. */
  .hbs * { max-width: 100%; }
  .hbs__head { gap: 10px; }
  .hbs__title { font-size: 40px; line-height: 100%; }
  .hbs__sub { font-size: 14px; }

  .hbs__toolbar {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  }
  .hbs__search {
    min-width: 0;
    flex: none;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  }
  .hbs__search-input {
    width: 100%;
    max-width: 100%;
    height: 44px;
    padding: 0 44px 0 42px;
    border-radius: var(--radius-md, 10px);
    box-sizing: border-box;
  }
  .hbs__filters {
    gap: 8px;
    display: flex;
    flex-wrap: nowrap;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  }
  /* Stretch the TornySelect triggers to share the row 50/50 on narrow
     screens — the component itself is `display: inline-flex` so it
     needs the flex sizing from the row. */
  .hbs__filters > * {
    flex: 1 1 0;
    min-width: 0;
    max-width: 100%;
  }
  .hbs__filters :deep(.ts-trigger) {
    width: 100%;
    justify-content: space-between;
  }

  /* Hide the horizontal category chip rail — use the dropdown instead
     so the page can breathe on narrow screens. */
  .rail { display: none; }

  /* Flatten the card chrome and the gradient top rail. The list reads
     better as inline rows than a boxed table on a 390px canvas. */
  .results {
    background: transparent;
    border: 0;
    border-radius: 0;
    overflow: visible;
  }
  .results::before { display: none; }

  .results__head {
    padding: 20px 0 10px;
    border-bottom: 0;
  }
  .results__eyebrow { font-size: 10px; margin-bottom: 2px; }
  .results__title-row { flex-direction: row; align-items: flex-end; gap: 10px; }
  .results__title { font-size: 28px; letter-spacing: -0.02em; }

  /* Rip the table layout so each row becomes a stacked card. thead is
     redundant on mobile (one row = one card).
     Specificity note: all per-td rules below need to beat the generic
     `.results__table td` block/width setter, so they're prefixed
     accordingly. */
  .results__table { border-collapse: separate; border-spacing: 0; display: block; }
  .results__table thead { display: none; }
  .results__table tbody { display: block; }
  .results__table tbody tr {
    display: flex;
    gap: 14px;
    padding: 14px 0;
    border-top: 1px solid var(--border);
    border-bottom: 0;
    align-items: flex-start;
  }
  .results__table tbody tr:first-child { border-top: 0; }

  /* Year lane — fixed 58px for 4-digit years at 20px Space Grotesk. */
  .results__table .col-year {
    display: block;
    width: 58px;
    flex-shrink: 0;
    flex-grow: 0;
    padding: 0;
    font-family: var(--font-display);
    font-size: 20px;
    font-weight: 700;
    letter-spacing: -0.01em;
    color: var(--text-primary);
    align-self: center;
  }
  .results__table .col-year .row__cat {
    margin-top: 2px;
    font-size: 10px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    font-family: var(--font-mono);
    color: var(--text-muted);
    font-weight: 500;
  }

  .results__table .col-champ {
    display: block;
    padding: 0;
    min-width: 0;
    flex: 1 1 auto;
    width: auto;
  }
  .row__avatar { width: 28px; height: 28px; font-size: 10px; }
  .row__champ { gap: 10px; }
  .row__name { font-family: var(--font-body); font-size: 15px; font-weight: 500; letter-spacing: -0.005em; }

  /* Hide the dedicated "Awarded" column on mobile — its value is
     surfaced in .row__meta-mobile under the champion name instead. */
  .results__table .col-awarded { display: none; }

  .row__meta-mobile {
    display: block;
  }

  /* Load-more sits inline, not inside a card footer. */
  .results__foot { padding: 20px 0 0; }
  .results__load { height: 44px; padding: 0 20px; font-size: 14px; }
}
</style>
