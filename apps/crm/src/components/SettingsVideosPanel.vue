<script setup lang="ts">
/**
 * Settings → Media → Videos (brief 133).
 *
 * Sibling to `SettingsImagesPanel`. Grid is the shared
 * `ClubVideoLibraryGrid` in manage mode; the delete modal is bespoke
 * because the per-source unlink vocab is different (only `block` today —
 * no `club_setting` or `venue_package` consumers for videos).
 */
import { computed, ref } from 'vue'
import {
  ApiError,
  blockVideos,
  videoLibrary,
  type LibraryVideo,
  type LibraryVideoSource,
} from '@torny/api-client'
import { useClubStore } from '@/stores/club'
import { useToast } from '@/composables/useToast'
import ClubVideoLibraryGrid from '@/components/ClubVideoLibraryGrid.vue'
import CrmModal from '@/components/modals/CrmModal.vue'

const club = useClubStore()
const toast = useToast()
const clubId = computed(() => club.current?.id ?? null)

const gridRef = ref<InstanceType<typeof ClubVideoLibraryGrid> | null>(null)

// ── Delete-modal state ────────────────────────────────────────────

const target = ref<LibraryVideo | null>(null)
const workingSources = ref<LibraryVideoSource[]>([])
const pendingSources = ref<Set<string>>(new Set())
const deleting = ref(false)
const errorMessage = ref<string | null>(null)

const useCount = computed(() => workingSources.value.length)
const canFinalDelete = computed(() => useCount.value === 0 && !deleting.value)

function sourceKey(src: LibraryVideoSource): string {
  // Only `block` today; keep the switch so new kinds (tournament hero, etc.)
  // land cleanly.
  switch (src.kind) {
    case 'block': return `block:${src.page_slug}:${src.block_id}`
  }
}

function sourceLabel(src: LibraryVideoSource): string {
  switch (src.kind) {
    case 'block': return `Website block (${src.page_slug} page)`
  }
}

// ── Open / close ──────────────────────────────────────────────────

function requestDelete(video: LibraryVideo): void {
  target.value = video
  workingSources.value = [...video.sources]
  pendingSources.value = new Set()
  errorMessage.value = null
}

function closeModal(): void {
  if (deleting.value) return
  target.value = null
  workingSources.value = []
  pendingSources.value = new Set()
  errorMessage.value = null
}

// ── Unlink one source ─────────────────────────────────────────────

async function unlinkSource(src: LibraryVideoSource): Promise<void> {
  const video = target.value
  const cid = clubId.value
  if (!video || cid == null) return

  const key = sourceKey(src)
  if (pendingSources.value.has(key)) return

  pendingSources.value.add(key)
  errorMessage.value = null

  try {
    if (src.kind === 'block') {
      // Block-videos DELETE is a plain `/video` endpoint — no per-image-id
      // lookup needed because the row is one-video-per-block. Soft-deletes;
      // the library's live-ref query filters `deleted_at IS NULL` so the
      // use_count ticks down immediately.
      await blockVideos.remove(cid, src.page_slug as never, src.block_id)
    }
    workingSources.value = workingSources.value.filter((s) => sourceKey(s) !== key)
  } catch (err) {
    errorMessage.value = err instanceof ApiError
      ? (err.message || 'Could not unlink this reference.')
      : err instanceof Error ? err.message : 'Could not unlink this reference.'
  } finally {
    pendingSources.value.delete(key)
  }
}

// ── Final delete ──────────────────────────────────────────────────

async function finalise(): Promise<void> {
  const video = target.value
  const cid = clubId.value
  if (!video || cid == null || deleting.value) return
  deleting.value = true
  errorMessage.value = null

  try {
    const outcome = await videoLibrary.remove(cid, video.backend, video.backend_id)
    if (outcome.ok) {
      gridRef.value?.dropVideo(video.backend, video.backend_id)
      toast.success('Video deleted.')
      target.value = null
      workingSources.value = []
    } else {
      workingSources.value = outcome.sources
      errorMessage.value = 'Something else just linked to this video. Re-check the list.'
    }
  } catch (err) {
    // Idempotent racy retry — treat 403/404 as already-gone.
    if (err instanceof ApiError && (err.status === 403 || err.status === 404)) {
      gridRef.value?.dropVideo(video.backend, video.backend_id)
      toast.success('Video deleted.')
      target.value = null
      workingSources.value = []
      return
    }
    errorMessage.value = err instanceof ApiError
      ? (err.message || 'Delete failed.')
      : err instanceof Error ? err.message : 'Delete failed.'
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <div class="vids">
    <ClubVideoLibraryGrid
      ref="gridRef"
      mode="manage"
      @request-delete="requestDelete"
    />

    <!-- Confirm-delete modal: mirrors the images-panel pattern so the
         two media surfaces feel identical. Only the kind vocabulary
         changes. -->
    <CrmModal
      :open="target !== null"
      eyebrow="Video library"
      :title="useCount === 0 ? 'Delete this video?' : 'This video is still in use'"
      :width="useCount === 0 ? 'sm' : 'md'"
      @close="closeModal"
    >
      <template v-if="target">
        <div class="confirm">
          <div class="confirm__preview">
            <img
              v-if="target.thumbnail_url"
              :src="target.thumbnail_url"
              :alt="target.title || target.original_filename || ''"
              class="confirm__thumb"
            />
            <div v-else class="confirm__thumb confirm__thumb--placeholder" aria-hidden="true">
              <svg width="24" height="24" viewBox="0 0 16 16" fill="none"><polygon points="5,3 5,13 13,8" fill="currentColor" /></svg>
            </div>
            <div class="confirm__meta">
              <div class="confirm__name">{{ target.original_filename || target.title || 'Untitled video' }}</div>
              <div class="confirm__sub">{{ useCount === 0 ? 'Not used anywhere' : `Used in ${useCount} ${useCount === 1 ? 'place' : 'places'}` }}</div>
            </div>
          </div>

          <p v-if="useCount === 0" class="confirm__body">
            This permanently removes the video from Cloudflare. You can't undo it, and any direct links to the URL will stop working.
          </p>

          <template v-else>
            <p class="confirm__body">
              Unlink this video from everywhere it's wired before you can delete it.
            </p>
            <ul class="src-list">
              <li
                v-for="src in workingSources"
                :key="sourceKey(src)"
                class="src"
              >
                <span class="src__label">{{ sourceLabel(src) }}</span>
                <button
                  type="button"
                  class="src__btn"
                  :disabled="pendingSources.has(sourceKey(src))"
                  @click="unlinkSource(src)"
                >
                  {{ pendingSources.has(sourceKey(src)) ? 'Unlinking…' : 'Unlink' }}
                </button>
              </li>
            </ul>
          </template>

          <div v-if="errorMessage" class="confirm__error" role="alert">{{ errorMessage }}</div>
        </div>
      </template>

      <template #footer>
        <button type="button" class="btn btn--outline" :disabled="deleting" @click="closeModal">Cancel</button>
        <button
          type="button"
          class="btn btn--primary confirm__danger"
          :disabled="!canFinalDelete"
          @click="finalise"
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M3 4h10M6 4V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1M5 4l1 9a1 1 0 0 0 1 1h2a1 1 0 0 0 1-1l1-9" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
          {{ deleting ? 'Deleting…' : 'Delete permanently' }}
        </button>
      </template>
    </CrmModal>
  </div>
</template>

<style scoped>
.vids { display: flex; flex-direction: column; gap: 20px; }

.confirm { display: flex; flex-direction: column; gap: 14px; }

.confirm__preview { display: flex; gap: 14px; align-items: center; padding: 10px; border: 1px solid var(--color-hairline); border-radius: 10px; background: var(--color-surface); }
.confirm__thumb { width: 96px; aspect-ratio: 16 / 9; object-fit: cover; border-radius: 8px; background: #fff; flex-shrink: 0; }
.confirm__thumb--placeholder { display: flex; align-items: center; justify-content: center; color: var(--color-fog); }
.confirm__meta { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.confirm__name { font-family: var(--font-body); font-size: 13px; font-weight: 600; color: var(--color-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.confirm__sub { font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--color-fog); }

.confirm__body { font-family: var(--font-body); font-size: 13px; line-height: 1.5; color: var(--color-ink); margin: 0; }

.src-list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 6px; }
.src { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 12px; background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 10px; }
.src__label { font-family: var(--font-body); font-size: 12px; font-weight: 500; color: var(--color-ink); }
.src__btn {
  padding: 5px 12px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 999px;
  font-family: var(--font-body);
  font-size: 11px;
  font-weight: 600;
  color: var(--color-ink);
  cursor: pointer;
}
.src__btn:hover:not(:disabled) { border-color: var(--color-accent); color: var(--color-accent); }
.src__btn:disabled { opacity: 0.6; cursor: wait; }

.confirm__error { padding: 8px 12px; background: #FEE2E2; color: #991B1B; border-radius: 8px; font-family: var(--font-body); font-size: 12px; }

/* Button vocabulary — mirrors the Images panel. */
.btn { display: inline-flex; align-items: center; gap: 6px; padding: 8px 16px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; border: 0; white-space: nowrap; }
.btn--outline { background: #fff; color: var(--color-ink); border: 1px solid var(--color-hairline); }
.btn--outline:hover:not(:disabled) { background: var(--color-surface); }
.btn--outline:disabled { opacity: 0.5; cursor: not-allowed; }
.btn--primary { background: var(--color-ink); color: #fff; transition: background 0.15s ease; }
.btn--primary:hover:not(:disabled) { background: var(--color-graphite); }
.btn--primary:disabled { opacity: 0.5; cursor: not-allowed; }

.confirm__danger { background: #991B1B; color: #fff; }
.confirm__danger:not(:disabled):hover { background: #7F1D1D; }
.confirm__danger:disabled { background: #991B1B; opacity: 0.6; cursor: not-allowed; }
</style>
