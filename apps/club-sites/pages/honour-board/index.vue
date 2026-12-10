<script setup lang="ts">
/**
 * Honour board — searchable full-page experience.
 *
 * Backed by brief 31's public endpoints:
 *   GET /public/clubs/:slug/honour-categories
 *   GET /public/clubs/:slug/honour-entries?category_slug=&search=&sort=&limit=&offset=
 *
 * Rendered inside <PageRenderer> so a club that publishes a custom
 * honour-board layout in the CRM overrides this fallback. New clubs
 * get an empty seed for /honour-board so they land on this page.
 */
import { computed, ref, watch } from 'vue'
import {
  honourBoard,
  type PublicHonourCategory,
  type PublicHonourEntry,
  type PublicHonourEntriesResponse,
} from '@torny/api-client'

const club = useClub()
const { data: site } = await useSite()
const route = useRoute()
const accent = computed(() => site.value?.club.brand_primary ?? club.value?.brand_primary ?? '#2563EB')
const clubName = computed(() => site.value?.club?.name ?? club.value?.name ?? 'the club')

usePageMeta('honour-board')

// Seed the search input from `?q=<player>` so a click on a player's
// name elsewhere (hero block, decade strip, another row on this page)
// deep-links to their filtered list of wins. Trimmed; empty string
// collapses back to the full list.
const queryPlayer = computed<string>(() => {
  const raw = route.query.q
  if (typeof raw !== 'string') return ''
  return raw.trim()
})

// Dynamic SEO — when a specific player is being filtered, the page's
// title + meta start ranking for "{player} at {club}" instead of the
// generic club honour board. Sends crawlers the right story and
// respects deep links shared externally.
// The layout's `titleTemplate` appends " — {clubName}" to every <title>,
// so the `title` / `ogTitle` / `twitterTitle` chunks here stay club-name-free.
// Everything else (description, OG/Twitter) is a standalone string and names
// the club explicitly.
useSeoMeta({
  title: computed(() => queryPlayer.value
    ? `${queryPlayer.value} — Honour Board`
    : 'Honour Board'),
  description: computed(() => queryPlayer.value
    ? `Trophies, championship wins and club achievements recorded for ${queryPlayer.value} at ${clubName.value} — searchable by category, year and format.`
    : `Past champions, winners and club achievements at ${clubName.value} — every title claimed on the honour board, searchable by name, year or category.`),
  ogTitle: computed(() => queryPlayer.value
    ? `${queryPlayer.value} at ${clubName.value}`
    : `Honour Board — ${clubName.value}`),
  ogDescription: computed(() => queryPlayer.value
    ? `Every championship win and club achievement recorded for ${queryPlayer.value} on ${clubName.value}'s honour board — trophies, titles and winning teams.`
    : `Past champions, winners and club achievements at ${clubName.value}. Honour board of every title claimed, searchable by name, year or category.`),
  ogImage: computed(() => queryPlayer.value
    ? `/og.svg?label=${encodeURIComponent(`${queryPlayer.value.toUpperCase()} · HONOUR BOARD`)}`
    : '/og.svg?label=Honour+Board'),
  twitterTitle: computed(() => queryPlayer.value
    ? `${queryPlayer.value} at ${clubName.value}`
    : `Honour Board — ${clubName.value}`),
  twitterImage: computed(() => queryPlayer.value
    ? `/og.svg?label=${encodeURIComponent(`${queryPlayer.value.toUpperCase()} · HONOUR BOARD`)}`
    : '/og.svg?label=Honour+Board'),
})

// Brief 110 — honour-board lives on the SAM stack and keys on the
// routing subdomain, not the canonical `clubs_data.slug`. For the ~2
// drift clubs those differ (e.g. Naenae: slug `nae-nae-bowling-club`
// vs subdomain `naenae-bowling-club`). Prefer subdomain, fall back to
// slug for clubs where the two still match or `subdomain` is absent.
const clubSlug = computed(() =>
  club.value?.subdomain ?? club.value?.slug ?? site.value?.club?.slug ?? '',
)

// ── Filter / search / sort / paging state ──────────────────────
type SortDir = 'year_desc' | 'year_asc'
const activeCategorySlug = ref<string | 'all'>('all')
// Seed the input from `?q=` so an external deep link (brief 141 hero
// block or an in-page player link) opens pre-filtered. Later route
// changes feed through the watcher below.
const searchQuery = ref(queryPlayer.value)
const sortDir = ref<SortDir>('year_desc')
const PAGE_SIZE = 50
const offset = ref(0)

watch(queryPlayer, (next) => {
  if (searchQuery.value !== next) searchQuery.value = next
})

// Reset paging whenever a filter changes so the "Load older" button
// isn't offset into a stale page.
watch([activeCategorySlug, sortDir], () => { offset.value = 0 })

// Debounced search so keystrokes don't hammer the endpoint. Pre-seeded
// with the `?q=` value so the first entries fetch filters immediately
// — no 250 ms "full list, then snap to filtered" flash on deep links.
const debouncedSearch = ref(queryPlayer.value)
let searchDebounce: ReturnType<typeof setTimeout> | null = null
watch(searchQuery, (q) => {
  if (searchDebounce) clearTimeout(searchDebounce)
  searchDebounce = setTimeout(() => {
    debouncedSearch.value = q.trim()
    offset.value = 0
  }, 250)
})

// ── Categories (rail) — one fetch on load, revalidates via /site ─
const { data: rawCategories } = await useAsyncData<PublicHonourCategory[]>(
  () => `hb-cats:${clubSlug.value || 'unknown'}`,
  async () => {
    if (!clubSlug.value) return []
    try {
      return await honourBoard.publicListCategories(clubSlug.value)
    } catch {
      return []
    }
  },
  { watch: [clubSlug] },
)
const categories = computed(() => rawCategories.value ?? [])
const totalAcrossCategories = computed(() =>
  categories.value.reduce((sum, c) => sum + (c.entry_count ?? 0), 0),
)

// ── Entries — refetches on filter / search / sort / offset ─────
const entryKey = computed(
  () =>
    `hb-entries:${clubSlug.value || 'unknown'}` +
    `|c:${activeCategorySlug.value}` +
    `|q:${debouncedSearch.value}` +
    `|s:${sortDir.value}` +
    `|o:${offset.value}`,
)

const { data: entryResp, pending: entriesPending } =
  await useAsyncData<PublicHonourEntriesResponse | null>(
    () => entryKey.value,
    async () => {
      if (!clubSlug.value) return null
      try {
        return await honourBoard.publicListEntries(clubSlug.value, {
          categorySlug: activeCategorySlug.value === 'all' ? undefined : activeCategorySlug.value,
          search: debouncedSearch.value || undefined,
          sort: sortDir.value,
          limit: PAGE_SIZE,
          offset: offset.value,
        })
      } catch {
        return null
      }
    },
    { watch: [entryKey] },
  )

const entries = computed<PublicHonourEntry[]>(() => entryResp.value?.entries ?? [])
const total = computed(() => entryResp.value?.total ?? 0)
const hasMore = computed(() => entryResp.value?.has_more ?? false)

const activeCategoryLabel = computed(() =>
  activeCategorySlug.value === 'all'
    ? 'All categories'
    : (categories.value.find((c) => c.slug === activeCategorySlug.value)?.name ?? 'Category'),
)

const yearRange = computed<string | null>(() => {
  if (activeCategorySlug.value !== 'all') {
    const c = categories.value.find((c) => c.slug === activeCategorySlug.value)
    if (c?.earliest_year && c.latest_year) {
      return c.earliest_year === c.latest_year ? `${c.latest_year}` : `${c.earliest_year}–${c.latest_year}`
    }
  } else {
    const earliest = categories.value.reduce<number | null>(
      (acc, c) => (c.earliest_year != null && (acc == null || c.earliest_year < acc) ? c.earliest_year : acc),
      null,
    )
    const latest = categories.value.reduce<number | null>(
      (acc, c) => (c.latest_year != null && (acc == null || c.latest_year > acc) ? c.latest_year : acc),
      null,
    )
    if (earliest && latest) return earliest === latest ? `${latest}` : `${earliest}–${latest}`
  }
  return null
})

// ── Display helpers ────────────────────────────────────────────
function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => (w[0] ?? '').toUpperCase())
    .join('')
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
  <PageRenderer slug="honour-board">
    <div class="hb" :style="{ '--brand': accent } as any">
      <!-- Head -->
      <header class="hb__head">
        <div class="hb__eyebrow">
          <template v-if="categories.length && yearRange">
            {{ categories.length }} categor{{ categories.length === 1 ? 'y' : 'ies' }} · {{ yearRange }}
          </template>
          <template v-else>Honour board</template>
        </div>
        <h1 class="hb__title">The honour board.</h1>
        <p class="hb__sub">Every winner of every event since we opened. Names on the wall, names on this page.</p>
      </header>

      <!-- Search + filters -->
      <div class="hb__toolbar" v-if="totalAcrossCategories > 0">
        <div class="hb__search">
          <svg class="hb__search-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
          </svg>
          <input
            v-model="searchQuery"
            class="hb__search-input"
            :placeholder="`Search ${totalAcrossCategories} champion${totalAcrossCategories === 1 ? '' : 's'} — name, year, category…`"
            autocomplete="off"
          />
          <button v-if="searchQuery" type="button" class="hb__search-clear" @click="searchQuery = ''" aria-label="Clear search">×</button>
        </div>
        <div class="hb__filters">
          <label class="hb__select">
            <span>Sort</span>
            <select v-model="sortDir">
              <option value="year_desc">Newest first</option>
              <option value="year_asc">Oldest first</option>
            </select>
          </label>
          <label class="hb__select">
            <span>Category</span>
            <select v-model="activeCategorySlug">
              <option value="all">All</option>
              <option v-for="c in categories" :key="c.slug" :value="c.slug">{{ c.name }}</option>
            </select>
          </label>
        </div>
      </div>

      <!-- Body: rail + table -->
      <div v-if="totalAcrossCategories > 0" class="hb__grid">
        <!-- Category rail -->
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
                <span class="rail__item-dot" />
                <span class="rail__item-name">{{ c.name }}</span>
                <span class="rail__item-count">{{ c.entry_count }}</span>
              </button>
            </li>
          </ul>
        </aside>

        <!-- Results table -->
        <section class="results">
          <header class="results__head">
            <div class="results__eyebrow">
              {{ activeCategoryLabel }}<template v-if="yearRange"> · {{ yearRange }}</template>
            </div>
            <div class="results__title-row">
              <h2 class="results__title">
                <span class="results__count">{{ total }}</span>
                champion{{ total === 1 ? '' : 's' }}
              </h2>
              <div v-if="debouncedSearch" class="results__hint">Filtered by "{{ debouncedSearch }}"</div>
            </div>
          </header>

          <div v-if="entriesPending && entries.length === 0" class="results__loading">Loading…</div>

          <div v-else-if="entries.length === 0" class="results__empty">
            <div class="results__empty-title">No results.</div>
            <p>Try a different category or clear the search.</p>
          </div>

          <table v-else class="results__table">
            <thead>
              <tr>
                <th class="col-year">Year</th>
                <th class="col-champ">Champion</th>
                <th class="col-runner">Runner-up</th>
                <th class="col-score">Score</th>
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
                    <span class="row__avatar" :style="{ background: accent } as any">{{ initialsOf(e.players[0]?.display_name ?? '') }}</span>
                    <div class="row__names">
                      <div class="row__name">
                        <!-- Clicking a player on their own honour-board row
                             re-filters this page to just their results.
                             Preserves the current sort + collapses pagination
                             back to the first page. -->
                        <template v-for="(p, i) in e.players" :key="p.user_id ?? p.display_name">
                          <NuxtLink
                            v-if="p.display_name"
                            :to="{ path: '/honour-board', query: { q: p.display_name } }"
                            class="row__player-link"
                          >{{ p.display_name }}</NuxtLink>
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
                  <!-- Mobile-only combined meta row: score · runner-up · awarded. Hidden on desktop
                       where these live in their own columns. -->
                  <div class="row__meta-mobile">
                    <template v-if="e.score || e.runner_up">
                      <span v-if="e.score">{{ e.score }}</span>
                      <span v-if="e.score && e.runner_up"> vs </span>
                      <span v-if="e.runner_up">{{ e.runner_up }}</span>
                      <span class="row__meta-mobile-sep" v-if="(e.score || e.runner_up) && e.awarded_at"> · </span>
                    </template>
                    <span v-if="e.awarded_at">{{ formatAwarded(e.awarded_at) }}</span>
                  </div>
                </td>
                <td class="col-runner">{{ e.runner_up || '—' }}</td>
                <td class="col-score">{{ e.score || '—' }}</td>
                <td class="col-awarded">{{ formatAwarded(e.awarded_at) }}</td>
              </tr>
            </tbody>
          </table>

          <footer v-if="hasMore" class="results__foot">
            <button type="button" class="results__load" :disabled="entriesPending" @click="loadMore">
              {{ entriesPending ? 'Loading…' : 'Load older' }}
            </button>
          </footer>
        </section>
      </div>

      <!-- Empty state — no entries at all -->
      <div v-else class="hb__empty">
        <div class="hb__empty-title">Honour board is coming together.</div>
        <p>Once results are recorded, they'll show up here — championship winners, pennant sides, life members.</p>
      </div>
    </div>
  </PageRenderer>
</template>

<style scoped>
.hb { display: flex; flex-direction: column; gap: 40px; padding: 64px max(48px, calc((100vw - var(--container-content, 1280px)) / 2)) 96px; }

.hb__head { display: flex; flex-direction: column; gap: 12px; max-width: 720px; }
.hb__eyebrow { font-family: var(--font-mono); font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); font-weight: 700; }
.hb__title { font-family: var(--font-display); font-size: clamp(40px, 5vw, 64px); font-weight: 700; letter-spacing: -0.02em; margin: 0; color: var(--color-ink); line-height: 1.05; }
.hb__sub { font-family: var(--font-body); font-size: 15px; color: var(--color-graphite); margin: 0; line-height: 1.55; max-width: 560px; }

.hb__toolbar { display: flex; align-items: center; gap: 16px; flex-wrap: wrap; }
.hb__search { position: relative; flex: 1; min-width: 280px; }
.hb__search-icon { position: absolute; left: 14px; top: 50%; transform: translateY(-50%); color: var(--color-fog); pointer-events: none; }
.hb__search-input { width: 100%; padding: 12px 44px 12px 42px; border: 1px solid var(--color-hairline); border-radius: var(--radius-md, 10px); font-family: var(--font-body); font-size: 14px; background: #fff; color: var(--color-ink); }
.hb__search-input:focus { outline: none; border-color: var(--brand); box-shadow: 0 0 0 3px color-mix(in oklab, var(--brand) 15%, transparent); }
.hb__search-clear { position: absolute; right: 10px; top: 50%; transform: translateY(-50%); background: transparent; border: 0; font-size: 20px; color: var(--color-fog); cursor: pointer; padding: 0 6px; line-height: 1; }
.hb__filters { display: flex; gap: 10px; }
.hb__select { display: flex; align-items: center; gap: 8px; padding: 8px 12px; background: #fff; border: 1px solid var(--color-hairline); border-radius: var(--radius-md, 10px); }
.hb__select span { font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); font-weight: 700; }
.hb__select select { border: 0; background: transparent; font-family: var(--font-body); font-size: 13px; color: var(--color-ink); font-weight: 600; cursor: pointer; }
.hb__select select:focus { outline: none; }

.hb__grid { display: grid; grid-template-columns: 220px 1fr; gap: 24px; align-items: start; }

/* Rail */
.rail { position: sticky; top: 24px; padding: 12px 8px; background: #fff; border: 1px solid var(--color-hairline); border-radius: var(--radius-md, 14px); }
.rail__label { font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); font-weight: 700; padding: 6px 12px 10px; }
.rail__list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 2px; }
.rail__item { display: flex; align-items: center; gap: 10px; width: 100%; padding: 9px 12px; background: transparent; border: 0; border-radius: var(--radius-sm, 8px); cursor: pointer; text-align: left; font-family: var(--font-body); font-size: 13px; color: var(--color-graphite); }
.rail__item:hover { background: var(--color-surface); color: var(--color-ink); }
.rail__item--active { background: color-mix(in oklab, var(--brand) 12%, transparent); color: var(--color-ink); font-weight: 600; }
.rail__item-dot { width: 6px; height: 6px; border-radius: var(--radius-pill, 999px); background: var(--color-hairline); flex-shrink: 0; }
.rail__item--active .rail__item-dot { background: var(--brand); }
.rail__item-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rail__item-count { font-family: var(--font-mono); font-size: 11px; color: var(--color-fog); flex-shrink: 0; }
.rail__item--active .rail__item-count { color: var(--color-graphite); }

/* Results */
.results { min-width: 0; background: #fff; border: 1px solid var(--color-hairline); border-radius: var(--radius-md, 14px); overflow: hidden; }
.results__head { padding: 20px 20px 16px; border-bottom: 1px solid var(--color-hairline); }
.results__eyebrow { font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.12em; text-transform: uppercase; color: var(--color-fog); font-weight: 700; margin-bottom: 8px; }
.results__title-row { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.results__title { font-family: var(--font-display); font-size: 28px; font-weight: 700; letter-spacing: -0.02em; color: var(--color-ink); margin: 0; }
.results__count { color: var(--brand); }
.results__hint { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); }

.results__table { width: 100%; border-collapse: collapse; font-family: var(--font-body); }
.results__table thead th { padding: 12px 16px; background: var(--color-surface); font-family: var(--font-mono); font-size: 10px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--color-fog); text-align: left; border-bottom: 1px solid var(--color-hairline); }
.results__table tbody tr { border-bottom: 1px solid var(--color-hairline); }
.results__table tbody tr:last-child { border-bottom: 0; }
.results__table td { padding: 14px 16px; vertical-align: middle; color: var(--color-ink); font-size: 14px; }

.col-year { width: 100px; font-family: var(--font-mono); font-weight: 700; font-size: 15px; }
.col-year .row__cat { font-family: var(--font-body); font-size: 11px; color: var(--color-fog); font-weight: 500; margin-top: 4px; }
.col-champ { min-width: 240px; }
.row__champ { display: flex; align-items: center; gap: 12px; }
.row__avatar { width: 32px; height: 32px; border-radius: var(--radius-pill, 999px); display: inline-flex; align-items: center; justify-content: center; color: #fff; font-family: var(--font-display); font-size: 11px; font-weight: 700; flex-shrink: 0; }
.row__names { min-width: 0; }
.row__name { font-family: var(--font-display); font-weight: 600; color: var(--color-ink); }
.row__player-link { color: inherit; text-decoration: none; border-bottom: 1px solid transparent; transition: border-color 120ms; }
.row__player-link:hover { border-bottom-color: var(--brand); }
.row__positions { font-family: var(--font-mono); font-size: 10px; color: var(--color-fog); letter-spacing: 0.06em; text-transform: uppercase; margin-top: 3px; display: flex; gap: 6px; flex-wrap: wrap; }
.row__positions-sep { opacity: 0.5; }
.row__note { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); margin-top: 4px; font-style: italic; }
.row__meta-mobile { display: none; font-family: var(--font-mono); font-size: 11px; color: var(--color-fog); margin-top: 4px; padding-left: 44px; }
.row__meta-mobile-sep { color: var(--color-mute); }
.col-runner { color: var(--color-graphite); min-width: 140px; }
.col-score { font-family: var(--font-mono); font-weight: 600; color: var(--color-graphite); width: 100px; }
.col-awarded { font-family: var(--font-mono); font-size: 12px; color: var(--color-fog); width: 130px; white-space: nowrap; }

.results__loading, .results__empty { padding: 48px 20px; text-align: center; color: var(--color-fog); font-family: var(--font-body); }
.results__empty-title { font-family: var(--font-display); font-size: 18px; font-weight: 600; color: var(--color-ink); margin-bottom: 6px; }

.results__foot { padding: 16px 20px; border-top: 1px solid var(--color-hairline); display: flex; justify-content: center; }
.results__load { padding: 10px 20px; background: var(--color-ink); color: #fff; border: 0; border-radius: var(--radius-pill, 999px); font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; }
.results__load:hover:not(:disabled) { background: var(--color-graphite); }
.results__load:disabled { opacity: 0.5; cursor: default; }

.hb__empty { padding: 48px; text-align: center; background: var(--color-surface); border: 1px dashed var(--color-hairline); border-radius: var(--radius-md, 16px); font-family: var(--font-body); color: var(--color-fog); }
.hb__empty-title { font-family: var(--font-display); font-size: 18px; font-weight: 600; color: var(--color-ink); margin-bottom: 6px; }

@media (max-width: 900px) {
  .hb__grid { grid-template-columns: 1fr; }
  .rail { position: static; }
  .rail__list { flex-direction: row; overflow-x: auto; gap: 6px; padding-bottom: 6px; }
  .rail__item { flex-shrink: 0; padding: 8px 14px; background: var(--color-surface); border-radius: var(--radius-pill, 999px); }
  .rail__item--active { background: var(--color-ink); color: #fff; }
  .rail__item--active .rail__item-count { color: rgba(255,255,255,0.7); }
  .rail__item-dot { display: none; }
  .col-runner { display: none; }
  .col-awarded { display: none; }
}

/* ─────────────────────────────────────────────────────────────────
   Mobile (≤640px) — stacked list, no sidebar rail, combined meta.
   Mirrors the HonourBoardSearchBlock mobile breakpoint so the
   dedicated /honour-board route matches the Paper mobile artboard.
───────────────────────────────────────────────────────────────── */
@media (max-width: 640px) {
  .hb {
    gap: 20px;
    padding: 32px 20px 48px;
    width: 100%;
    max-width: 100vw;
    box-sizing: border-box;
    overflow-x: hidden;
  }
  /* Guard against any descendant element causing horizontal scroll. */
  .hb * { max-width: 100%; }
  .hb__head { gap: 10px; }
  .hb__title { font-size: 40px; line-height: 100%; }
  .hb__sub { font-size: 14px; }

  .hb__toolbar {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  }
  .hb__search {
    min-width: 0;
    flex: none;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  }
  .hb__search-input {
    width: 100%;
    max-width: 100%;
    height: 44px;
    padding: 0 44px 0 42px;
    border-radius: var(--radius-md, 10px);
    font-size: 14px;
    box-sizing: border-box;
  }
  .hb__filters {
    gap: 8px;
    display: flex;
    flex-wrap: nowrap;
    width: 100%;
    max-width: 100%;
    box-sizing: border-box;
  }
  .hb__select {
    flex: 1 1 0;
    min-width: 0;
    max-width: 100%;
    justify-content: space-between;
    padding: 10px 14px;
    border-radius: var(--radius-pill, 999px);
    box-sizing: border-box;
    overflow: hidden;
  }
  .hb__select select {
    min-width: 0;
    max-width: 100%;
    text-overflow: ellipsis;
    overflow: hidden;
    white-space: nowrap;
  }

  /* Hide the horizontal category chip rail — use the dropdown instead. */
  .rail { display: none; }

  /* Flatten the results card. */
  .results {
    background: transparent;
    border: 0;
    border-radius: 0;
    overflow: visible;
  }
  .results__head {
    padding: 20px 0 10px;
    border-bottom: 0;
  }
  .results__eyebrow { font-size: 10px; margin-bottom: 2px; }
  .results__title-row { flex-direction: row; align-items: flex-end; gap: 10px; }
  .results__title { font-size: 28px; letter-spacing: -0.02em; }

  /* Table → stacked rows. Specificity-prefixed to beat the generic
     `.results__table td` cascade. */
  .results__table { border-collapse: separate; border-spacing: 0; display: block; }
  .results__table thead { display: none; }
  .results__table tbody { display: block; }
  .results__table tbody tr {
    display: flex;
    gap: 14px;
    padding: 14px 0;
    border-top: 1px solid var(--color-hairline);
    border-bottom: 0;
    align-items: flex-start;
  }
  .results__table tbody tr:first-child { border-top: 0; }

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
    color: var(--color-ink);
    align-self: center;
  }
  .results__table .col-year .row__cat {
    margin-top: 2px;
    font-size: 10px;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    font-family: var(--font-mono);
    color: var(--color-fog);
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
  .results__table .col-runner,
  .results__table .col-score,
  .results__table .col-awarded { display: none; }

  .row__meta-mobile { display: block; }

  /* Load-more sits inline. */
  .results__foot { padding: 20px 0 0; }
  .results__load { height: 44px; padding: 0 20px; font-size: 14px; }
}
</style>
