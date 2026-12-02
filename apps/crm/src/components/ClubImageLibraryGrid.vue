<script setup lang="ts">
/**
 * ClubImageLibraryGrid — the thumbnail grid shared by the `ImagePicker`
 * library tab and the Settings → Images screen (brief 132).
 *
 * The grid itself owns: layout, filter row, debounced search, infinite
 * scroll, loading states, empty state. It does NOT own: the delete modal,
 * the pick-emit side effects (reuse_from_library confirm, URL emission).
 * Parents wire those behaviours into the `pick` / `requestDelete` emits.
 *
 * `mode` decides the click behaviour:
 *   - 'pick'   → thumbnail click emits `pick`. No delete affordance.
 *   - 'manage' → each thumbnail gets a ⋯ delete button; click emits
 *                `requestDelete`. Clicking the thumbnail does nothing.
 *
 * `selectedUrl` is a hint — if the parent already has one image wired
 * (the picker's current value), the matching library row renders with
 * an "Active" border so the user sees what's currently in use.
 */
import { computed, onMounted, ref, watch } from 'vue'
import { useClubStore } from '@/stores/club'
import { useClubImageLibrary } from '@/composables/useClubImageLibrary'
import type { LibraryImage } from '@torny/api-client'
import Skeleton from '@/components/Skeleton.vue'
import TornySelect from '@/components/TornySelect.vue'

type Mode = 'pick' | 'manage'

const props = withDefaults(defineProps<{
  mode: Mode
  /**
   * Preset filter. In pick mode, defaults to the picker's current
   * `contentType` so the grid shows apples-to-apples assets by default.
   * The "Show all" toggle widens this at runtime.
   */
  contentType?: string | null
  /** URL currently wired upstream — highlighted so the user can spot it. */
  selectedUrl?: string | null
  /**
   * When false, clicking a thumbnail in pick mode shows a local notice
   * instead of emitting `pick`. Used when the grid is shown as a
   * secondary tab inside a picker whose domain doesn't match (e.g.
   * images shown inside the Video picker's modal).
   */
  canPick?: boolean
  /** Copy for the notice when `canPick` is false. */
  pickDisabledMessage?: string
}>(), {
  contentType: null,
  selectedUrl: null,
  canPick: true,
  pickDisabledMessage: '',
})

const emit = defineEmits<{
  /** Pick mode only — user wants to use this image. */
  pick: [image: LibraryImage]
  /** Manage mode only — user clicked a thumbnail to open the detail view. */
  inspect: [image: LibraryImage]
  /** Manage mode only — user clicked the ⋯ delete button directly. */
  requestDelete: [image: LibraryImage]
}>()

// ── State ─────────────────────────────────────────────────────────

const club = useClubStore()
const library = useClubImageLibrary(() => club.current?.id ?? null)

// Default narrowed to the caller's content type, if any.
const filter = ref<string | null>(props.contentType)
const searchInput = ref('')
const searchDebounceTimer = ref<ReturnType<typeof setTimeout> | null>(null)

// Human-readable labels for the content_type filter. Kept narrow — the
// backend enum is wider (moment/story/post etc.) but those are legacy
// upload buckets most clubs don't touch; hide them behind "All".
const FILTER_OPTIONS: { value: string | 'all'; label: string }[] = [
  { value: 'all',     label: 'All images' },
  { value: 'gallery', label: 'Gallery' },
  { value: 'hero',    label: 'Hero / banner' },
  { value: 'banner',  label: 'Banner' },
  { value: 'avatar',  label: 'Logo / avatar' },
  { value: 'cover',   label: 'Cover' },
  { value: 'block',   label: 'Website blocks' },
  { value: 'event',   label: 'Events' },
  { value: 'page',    label: 'Page' },
]

const filterValue = computed({
  get: (): string => filter.value ?? 'all',
  set: (v: string) => {
    filter.value = v === 'all' ? null : v
  },
})

// ── Fetch orchestration ───────────────────────────────────────────

async function refetch(): Promise<void> {
  await library.load({
    contentType: filter.value ?? undefined,
    search: searchInput.value.trim() || undefined,
  })
}

async function loadMore(): Promise<void> {
  await library.load({
    contentType: filter.value ?? undefined,
    search: searchInput.value.trim() || undefined,
    append: true,
  })
}

function scheduleSearch(): void {
  if (searchDebounceTimer.value) clearTimeout(searchDebounceTimer.value)
  searchDebounceTimer.value = setTimeout(() => {
    void refetch()
  }, 250)
}

watch(filter, () => { void refetch() })
onMounted(() => { void refetch() })

// Reset search / filter from the outside if props change (e.g. picker
// swaps content type between gallery and avatar on a different block).
watch(() => props.contentType, (next) => {
  filter.value = next
})

// ── Click routing ─────────────────────────────────────────────────

/** Local toast shown when a user clicks a non-pickable thumbnail (e.g.
 *  trying to pick an image inside a video picker's library modal). */
const pickBlockedMessage = ref<string | null>(null)
const pickBlockedTimer = ref<ReturnType<typeof setTimeout> | null>(null)

function showBlockedMessage(msg: string): void {
  pickBlockedMessage.value = msg
  if (pickBlockedTimer.value) clearTimeout(pickBlockedTimer.value)
  pickBlockedTimer.value = setTimeout(() => { pickBlockedMessage.value = null }, 3500)
}

function onThumbnailClick(image: LibraryImage): void {
  if (props.mode === 'pick') {
    if (!props.canPick) {
      showBlockedMessage(props.pickDisabledMessage || "This image can't be used here.")
      return
    }
    emit('pick', image)
  } else {
    emit('inspect', image)
  }
}

function onDeleteClick(image: LibraryImage, e: Event): void {
  e.stopPropagation()
  emit('requestDelete', image)
}

// ── Display helpers ──────────────────────────────────────────────

function displayLabel(image: LibraryImage): string {
  if (image.original_filename && image.original_filename.length > 0) return image.original_filename
  if (image.alt && image.alt.length > 0) return image.alt
  return `Image ${image.cloudflare_image_id.slice(0, 6)}…`
}

function useCountLabel(image: LibraryImage): string {
  if (image.use_count === 0) return 'Unused'
  if (image.use_count === 1) return 'Used in 1 place'
  return `Used in ${image.use_count} places`
}

function isSelected(image: LibraryImage): boolean {
  if (!props.selectedUrl) return false
  return props.selectedUrl === image.public_url
}

// ── Public API ────────────────────────────────────────────────────
// The grid owns its own state (so the picker tab + Settings screen are
// independently wired), but a parent that drives a delete modal needs a
// way to reflect the delete in the grid's list without a full refetch.
// `dropImage` removes one row locally; `reload` re-fetches the first page
// from scratch (used when the modal needs a clean slate — e.g. a race
// with another tab).
defineExpose({
  /** Live list of currently displayed images. Parents (Settings panel's
   *  detail modal) read this for prev/next navigation. */
  images: library.images,
  dropImage(cloudflareImageId: string): void {
    library.images.value = library.images.value.filter(
      (img) => img.cloudflare_image_id !== cloudflareImageId,
    )
  },
  reload(): Promise<void> {
    return refetch()
  },
})
</script>

<template>
  <div class="lib">
    <!-- Filter row -->
    <div class="lib__filters">
      <TornySelect
        v-model="filterValue"
        :options="FILTER_OPTIONS"
        class="lib__select"
        aria-label="Filter by content type"
      />
      <input
        v-model="searchInput"
        type="search"
        placeholder="Search by name, alt text, or caption…"
        class="lib__search"
        aria-label="Search library"
        @input="scheduleSearch"
      />
    </div>

    <!-- Non-blocking notice for cross-type pick attempts -->
    <div v-if="pickBlockedMessage" class="lib__toast" role="status">{{ pickBlockedMessage }}</div>

    <!-- Error -->
    <div v-if="library.error.value" class="lib__error" role="alert">
      {{ library.error.value }}
    </div>

    <!-- Loading first page -->
    <div v-if="library.loading.value && library.images.value.length === 0" class="lib__grid">
      <Skeleton v-for="n in 12" :key="n" height="120px" radius="md" />
    </div>

    <!-- Empty state -->
    <div v-else-if="library.isEmpty.value" class="lib__empty">
      <div class="lib__empty-title">Nothing here yet</div>
      <div v-if="filter !== null || searchInput.length > 0" class="lib__empty-hint">
        Nothing matches that filter.
        <button type="button" class="lib__link" @click="filter = null; searchInput = ''; refetch()">
          Show all images
        </button>
      </div>
      <div v-else class="lib__empty-hint">
        Images you upload to the website, settings, or blocks will show up here.
      </div>
    </div>

    <!-- Grid -->
    <div v-else class="lib__grid">
      <div
        v-for="image in library.images.value"
        :key="image.cloudflare_image_id"
        class="lib__card"
        :class="{ 'lib__card--pickable': true, 'lib__card--selected': isSelected(image) }"
        role="button"
        tabindex="0"
        @click="onThumbnailClick(image)"
        @keydown.enter.prevent="onThumbnailClick(image)"
        @keydown.space.prevent="onThumbnailClick(image)"
      >
        <img
          :src="image.thumbnail_url"
          :alt="image.alt || displayLabel(image)"
          class="lib__thumb"
          loading="lazy"
        />

        <button
          v-if="mode === 'manage'"
          type="button"
          class="lib__kebab"
          aria-label="Delete image"
          @click.stop="onDeleteClick(image, $event)"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 4h10M6 4V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1M5 4l1 9a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1l1-9" />
          </svg>
        </button>

        <div class="lib__meta">
          <div class="lib__name" :title="displayLabel(image)">{{ displayLabel(image) }}</div>
          <div class="lib__use">{{ useCountLabel(image) }}</div>
        </div>

        <span v-if="isSelected(image)" class="lib__chip lib__chip--active">Active</span>
      </div>
    </div>

    <!-- Load more -->
    <div v-if="library.hasMore.value && !library.loading.value" class="lib__more-row">
      <button type="button" class="lib__more" @click="loadMore">
        Show more
      </button>
    </div>
    <div v-else-if="library.loading.value && library.images.value.length > 0" class="lib__more-row lib__more-row--loading">
      Loading…
    </div>
  </div>
</template>

<style scoped>
.lib { display: flex; flex-direction: column; gap: 14px; }

.lib__filters { display: flex; gap: 10px; align-items: center; }
.lib__select { min-width: 180px; max-width: 220px; }
.lib__search {
  flex: 1;
  min-width: 0;
  padding: 10px 14px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
}
.lib__search:focus-visible {
  outline: none;
  border-color: var(--color-accent);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-accent) 20%, transparent);
}

.lib__error {
  padding: 10px 12px;
  background: #FEE2E2;
  color: #991B1B;
  border-radius: 8px;
  font-family: var(--font-body);
  font-size: 12px;
}

.lib__toast {
  padding: 8px 12px;
  background: color-mix(in oklab, var(--color-accent) 14%, #fff);
  color: var(--color-ink);
  border: 1px solid color-mix(in oklab, var(--color-accent) 30%, var(--color-hairline));
  border-radius: 8px;
  font-family: var(--font-body);
  font-size: 12px;
}

.lib__grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 12px;
}

.lib__card {
  position: relative;
  display: flex;
  flex-direction: column;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  overflow: hidden;
  padding: 0;
  cursor: default;
}
.lib__card--pickable { cursor: pointer; }
.lib__card--pickable:hover { border-color: var(--color-accent); }
.lib__card--pickable:focus-visible {
  outline: none;
  border-color: var(--color-accent);
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--color-accent) 20%, transparent);
}
.lib__card--selected { border-color: var(--color-accent); box-shadow: 0 0 0 1px var(--color-accent); }

.lib__thumb { width: 100%; aspect-ratio: 1 / 1; object-fit: cover; display: block; background: var(--color-surface); }

.lib__kebab {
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
.lib__kebab:hover { background: #fff; }

.lib__meta {
  display: flex; flex-direction: column; gap: 2px;
  padding: 8px 10px 10px;
}
.lib__name {
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: 600;
  color: var(--color-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.lib__use {
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-fog);
}

.lib__chip {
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
.lib__chip--active { background: var(--color-accent); color: #fff; }

.lib__empty {
  padding: 32px 24px;
  text-align: center;
  background: var(--color-surface);
  border: 1px dashed var(--color-hairline);
  border-radius: 12px;
}
.lib__empty-title {
  font-family: var(--font-display);
  font-size: 14px;
  font-weight: 600;
  color: var(--color-ink);
  margin-bottom: 4px;
}
.lib__empty-hint {
  font-family: var(--font-body);
  font-size: 12px;
  color: var(--color-fog);
}
.lib__link {
  background: transparent;
  border: 0;
  padding: 0;
  margin-left: 4px;
  color: var(--color-accent);
  font: inherit;
  cursor: pointer;
  text-decoration: underline;
}

.lib__more-row { display: flex; justify-content: center; padding-top: 6px; }
.lib__more-row--loading {
  font-family: var(--font-body);
  font-size: 12px;
  color: var(--color-fog);
}
.lib__more {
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
.lib__more:hover { border-color: var(--color-accent); color: var(--color-accent); }
</style>
