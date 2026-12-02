<script setup lang="ts">
/**
 * ClubVideoLibraryGrid — the thumbnail grid shared by the `VideoPicker`
 * library modal and the Settings → Media (Videos tab) screen (brief 133).
 *
 * Sibling to ClubImageLibraryGrid. Divergences from the image grid:
 *   - 16:9 thumbnails (not 1:1).
 *   - Duration badge rendered bottom-right of each thumb.
 *   - process_status overlay: spinner for `pending`, red badge for `failed`.
 *   - Pick action blocked on non-ready videos — non-blocking message via
 *     local state (parent sees the `pick` event only when ready).
 *   - Backend + process_status filters instead of content_type.
 *
 * Owns its own state; parents drive via emits. `defineExpose({ videos,
 * dropVideo, reload })` so a parent manage-mode screen can keep a detail
 * modal in sync and drop rows after delete without a refetch.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useClubStore } from '@/stores/club'
import { useClubVideoLibrary, videoKey } from '@/composables/useClubVideoLibrary'
import type { LibraryVideo, VideoBackend, VideoProcessStatus } from '@torny/api-client'
import Skeleton from '@/components/Skeleton.vue'
import TornySelect from '@/components/TornySelect.vue'

type Mode = 'pick' | 'manage'

const props = withDefaults(defineProps<{
  mode: Mode
  /** URL currently wired upstream — highlighted so the user can spot it. */
  selectedUrl?: string | null
  /** When false, clicking a thumbnail in pick mode shows a local notice
   *  instead of emitting `pick` — used when this grid is on a secondary
   *  tab inside a non-video picker's modal. */
  canPick?: boolean
  pickDisabledMessage?: string
}>(), {
  selectedUrl: null,
  canPick: true,
  pickDisabledMessage: '',
})

const emit = defineEmits<{
  pick: [video: LibraryVideo]
  inspect: [video: LibraryVideo]
  requestDelete: [video: LibraryVideo]
}>()

const club = useClubStore()
const library = useClubVideoLibrary(() => club.current?.id ?? null)

const backendFilter = ref<VideoBackend | null>(null)
const statusFilter = ref<VideoProcessStatus | null>(null)
const searchInput = ref('')
const searchDebounceTimer = ref<ReturnType<typeof setTimeout> | null>(null)

/** Local non-blocking message when the user tries to pick a pending /
 *  failed video. Auto-clears a few seconds later. */
const pickMessage = ref<string | null>(null)
const pickMessageTimer = ref<ReturnType<typeof setTimeout> | null>(null)

const BACKEND_OPTIONS: { value: string; label: string }[] = [
  { value: 'all', label: 'Any backend' },
  { value: 'cloudflare_stream', label: 'Cloudflare Stream' },
  { value: 'r2', label: 'R2 direct' },
]

const STATUS_OPTIONS: { value: string; label: string }[] = [
  { value: 'all', label: 'Any status' },
  { value: 'ready', label: 'Ready' },
  { value: 'pending', label: 'Processing' },
  { value: 'failed', label: 'Failed' },
]

const backendValue = computed({
  get: (): string => backendFilter.value ?? 'all',
  set: (v: string) => { backendFilter.value = v === 'all' ? null : (v as VideoBackend) },
})

const statusValue = computed({
  get: (): string => statusFilter.value ?? 'all',
  set: (v: string) => { statusFilter.value = v === 'all' ? null : (v as VideoProcessStatus) },
})

// ── Fetch orchestration ───────────────────────────────────────────

async function refetch(): Promise<void> {
  await library.load({
    backend: backendFilter.value ?? undefined,
    process_status: statusFilter.value ?? undefined,
    search: searchInput.value.trim() || undefined,
  })
}

async function loadMore(): Promise<void> {
  await library.load({
    backend: backendFilter.value ?? undefined,
    process_status: statusFilter.value ?? undefined,
    search: searchInput.value.trim() || undefined,
    append: true,
  })
}

function scheduleSearch(): void {
  if (searchDebounceTimer.value) clearTimeout(searchDebounceTimer.value)
  searchDebounceTimer.value = setTimeout(() => { void refetch() }, 250)
}

watch(backendFilter, () => { void refetch() })
watch(statusFilter, () => { void refetch() })
onMounted(() => { void refetch() })

// ── Click routing ─────────────────────────────────────────────────

function showPickMessage(msg: string): void {
  pickMessage.value = msg
  if (pickMessageTimer.value) clearTimeout(pickMessageTimer.value)
  pickMessageTimer.value = setTimeout(() => { pickMessage.value = null }, 3500)
}

function onThumbnailClick(video: LibraryVideo): void {
  if (props.mode === 'pick') {
    if (!props.canPick) {
      showPickMessage(props.pickDisabledMessage || "This video can't be used here.")
      return
    }
    if (video.process_status === 'pending') {
      showPickMessage('Still processing — try again shortly.')
      return
    }
    if (video.process_status === 'failed') {
      showPickMessage('This video failed to transcode. Pick another or delete it.')
      return
    }
    emit('pick', video)
  } else {
    emit('inspect', video)
  }
}

function onDeleteClick(video: LibraryVideo, e: Event): void {
  e.stopPropagation()
  emit('requestDelete', video)
}

// ── Display helpers ──────────────────────────────────────────────

function displayLabel(video: LibraryVideo): string {
  if (video.original_filename && video.original_filename.length > 0) return video.original_filename
  if (video.title && video.title.length > 0) return video.title
  return `Video ${video.backend_id.slice(0, 6)}…`
}

function useCountLabel(video: LibraryVideo): string {
  if (video.use_count === 0) return 'Unused'
  if (video.use_count === 1) return 'Used in 1 place'
  return `Used in ${video.use_count} places`
}

function durationLabel(video: LibraryVideo): string {
  const s = video.duration_seconds
  if (s == null || s <= 0) return ''
  const total = Math.round(s)
  const m = Math.floor(total / 60)
  const sec = total % 60
  return `${m}:${sec.toString().padStart(2, '0')}`
}

function isSelected(video: LibraryVideo): boolean {
  if (!props.selectedUrl) return false
  return props.selectedUrl === video.playback_url
}

// ── Public API ────────────────────────────────────────────────────

defineExpose({
  videos: library.videos,
  dropVideo(backend: VideoBackend, backendId: string): void {
    library.videos.value = library.videos.value.filter(
      (v) => !(v.backend === backend && v.backend_id === backendId),
    )
  },
  reload(): Promise<void> {
    return refetch()
  },
})
</script>

<template>
  <div class="vlib">
    <!-- Filters -->
    <div class="vlib__filters">
      <TornySelect
        v-model="backendValue"
        :options="BACKEND_OPTIONS"
        class="vlib__select"
        aria-label="Filter by backend"
      />
      <TornySelect
        v-model="statusValue"
        :options="STATUS_OPTIONS"
        class="vlib__select"
        aria-label="Filter by process status"
      />
      <input
        v-model="searchInput"
        type="search"
        placeholder="Search by title, caption, or filename…"
        class="vlib__search"
        aria-label="Search library"
        @input="scheduleSearch"
      />
    </div>

    <!-- Non-blocking toast for pick attempts on non-ready videos -->
    <div v-if="pickMessage" class="vlib__toast" role="status">{{ pickMessage }}</div>

    <!-- Error -->
    <div v-if="library.error.value" class="vlib__error" role="alert">
      {{ library.error.value }}
    </div>

    <!-- Loading first page -->
    <div v-if="library.loading.value && library.videos.value.length === 0" class="vlib__grid">
      <Skeleton v-for="n in 8" :key="n" height="140px" radius="md" />
    </div>

    <!-- Empty state -->
    <div v-else-if="library.isEmpty.value" class="vlib__empty">
      <div class="vlib__empty-title">No videos yet</div>
      <div v-if="backendFilter !== null || statusFilter !== null || searchInput.length > 0" class="vlib__empty-hint">
        Nothing matches that filter.
        <button
          type="button"
          class="vlib__link"
          @click="backendFilter = null; statusFilter = null; searchInput = ''; refetch()"
        >Show all videos</button>
      </div>
      <div v-else class="vlib__empty-hint">
        Add one via the Website editor's video block.
      </div>
    </div>

    <!-- Grid -->
    <div v-else class="vlib__grid">
      <div
        v-for="video in library.videos.value"
        :key="videoKey(video)"
        class="vlib__card"
        :class="{
          'vlib__card--selected': isSelected(video),
          'vlib__card--pending': video.process_status === 'pending',
          'vlib__card--failed':  video.process_status === 'failed',
        }"
        role="button"
        tabindex="0"
        @click="onThumbnailClick(video)"
        @keydown.enter.prevent="onThumbnailClick(video)"
        @keydown.space.prevent="onThumbnailClick(video)"
      >
        <div class="vlib__thumb-wrap">
          <img
            v-if="video.thumbnail_url"
            :src="video.thumbnail_url"
            :alt="video.title || displayLabel(video)"
            class="vlib__thumb"
            loading="lazy"
          />
          <div v-else class="vlib__thumb vlib__thumb--placeholder" aria-hidden="true">
            <svg width="24" height="24" viewBox="0 0 16 16" fill="none"><polygon points="5,3 5,13 13,8" fill="currentColor" /></svg>
          </div>

          <!-- Duration badge -->
          <span v-if="durationLabel(video)" class="vlib__duration">{{ durationLabel(video) }}</span>

          <!-- Status overlay -->
          <div v-if="video.process_status === 'pending'" class="vlib__overlay">
            <span class="vlib__spinner" aria-label="Processing" />
            <span class="vlib__overlay-text">Processing…</span>
          </div>
          <div v-else-if="video.process_status === 'failed'" class="vlib__overlay vlib__overlay--failed">
            <span class="vlib__overlay-text">Failed</span>
          </div>

          <!-- Delete kebab (manage mode only) -->
          <button
            v-if="mode === 'manage'"
            type="button"
            class="vlib__kebab"
            aria-label="Delete video"
            @click.stop="onDeleteClick(video, $event)"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M3 4h10M6 4V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1M5 4l1 9a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1l1-9" />
            </svg>
          </button>
        </div>

        <div class="vlib__meta">
          <div class="vlib__name" :title="displayLabel(video)">{{ displayLabel(video) }}</div>
          <div class="vlib__use">{{ useCountLabel(video) }}</div>
        </div>

        <span v-if="isSelected(video)" class="vlib__chip vlib__chip--active">Active</span>
      </div>
    </div>

    <!-- Load more -->
    <div v-if="library.hasMore.value && !library.loading.value" class="vlib__more-row">
      <button type="button" class="vlib__more" @click="loadMore">Show more</button>
    </div>
    <div v-else-if="library.loading.value && library.videos.value.length > 0" class="vlib__more-row vlib__more-row--loading">
      Loading…
    </div>
  </div>
</template>

<style scoped>
.vlib { display: flex; flex-direction: column; gap: 14px; }

.vlib__filters { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
.vlib__select { min-width: 160px; max-width: 200px; }
.vlib__search {
  flex: 1;
  min-width: 200px;
  padding: 10px 14px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
}
.vlib__search:focus-visible {
  outline: none;
  border-color: var(--color-accent);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-accent) 20%, transparent);
}

.vlib__error {
  padding: 10px 12px;
  background: #FEE2E2;
  color: #991B1B;
  border-radius: 8px;
  font-family: var(--font-body);
  font-size: 12px;
}

.vlib__toast {
  padding: 8px 12px;
  background: color-mix(in oklab, var(--color-accent) 14%, #fff);
  color: var(--color-ink);
  border: 1px solid color-mix(in oklab, var(--color-accent) 30%, var(--color-hairline));
  border-radius: 8px;
  font-family: var(--font-body);
  font-size: 12px;
}

.vlib__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 14px;
}

.vlib__card {
  position: relative;
  display: flex;
  flex-direction: column;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  overflow: hidden;
  cursor: pointer;
}
.vlib__card:hover { border-color: var(--color-accent); }
.vlib__card:focus-visible {
  outline: none;
  border-color: var(--color-accent);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-accent) 20%, transparent);
}
.vlib__card--selected { border-color: var(--color-accent); box-shadow: 0 0 0 1px var(--color-accent); }
.vlib__card--pending,
.vlib__card--failed { cursor: not-allowed; }

.vlib__thumb-wrap {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  background: var(--color-surface);
}
.vlib__thumb { width: 100%; height: 100%; object-fit: cover; display: block; }
.vlib__thumb--placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-fog);
}

.vlib__duration {
  position: absolute;
  bottom: 6px;
  right: 6px;
  padding: 2px 8px;
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
  border-radius: 4px;
  font-family: var(--font-mono);
  font-size: 11px;
  font-weight: 600;
}

.vlib__overlay {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
}
.vlib__overlay--failed { background: rgba(153, 27, 27, 0.72); }
.vlib__overlay-text {
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  font-weight: 700;
}
.vlib__spinner {
  width: 22px;
  height: 22px;
  border: 2px solid rgba(255, 255, 255, 0.4);
  border-top-color: #fff;
  border-radius: 999px;
  animation: vlib-spin 0.9s linear infinite;
}
@keyframes vlib-spin { to { transform: rotate(360deg); } }

.vlib__kebab {
  position: absolute;
  top: 6px; right: 6px;
  width: 26px; height: 26px;
  display: inline-flex; align-items: center; justify-content: center;
  background: rgba(255, 255, 255, 0.9);
  border: 1px solid var(--color-hairline);
  border-radius: 999px;
  color: var(--color-danger);
  cursor: pointer;
}
.vlib__kebab:hover { background: #fff; }

.vlib__meta {
  display: flex; flex-direction: column; gap: 2px;
  padding: 10px 12px 12px;
}
.vlib__name {
  font-family: var(--font-body);
  font-size: 13px;
  font-weight: 600;
  color: var(--color-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.vlib__use {
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-fog);
}

.vlib__chip {
  position: absolute;
  top: 6px; left: 6px;
  padding: 2px 8px;
  border-radius: 999px;
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  font-weight: 700;
}
.vlib__chip--active { background: var(--color-accent); color: #fff; }

.vlib__empty {
  padding: 32px 24px;
  text-align: center;
  background: var(--color-surface);
  border: 1px dashed var(--color-hairline);
  border-radius: 12px;
}
.vlib__empty-title {
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 600;
  color: var(--color-ink);
  margin-bottom: 4px;
}
.vlib__empty-hint {
  font-family: var(--font-body);
  font-size: 12px;
  color: var(--color-fog);
}
.vlib__link {
  background: transparent;
  border: 0;
  padding: 0;
  margin-left: 4px;
  color: var(--color-accent);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
}

.vlib__more-row { display: flex; justify-content: center; padding-top: 6px; }
.vlib__more-row--loading {
  font-family: var(--font-body);
  font-size: 12px;
  color: var(--color-fog);
}
.vlib__more {
  padding: 8px 18px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 999px;
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: 600;
  color: var(--color-ink);
  cursor: pointer;
}
.vlib__more:hover { border-color: var(--color-accent); color: var(--color-accent); }
</style>
