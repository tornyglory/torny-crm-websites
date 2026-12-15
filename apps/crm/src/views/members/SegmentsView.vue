<script setup lang="ts">
/**
 * Segments — saved member filter views.
 *
 * Brief 149 live. Reads from the Venue API's `/clubs/{cid}/segments`
 * routes via `useSegments(clubId)`. Create flow lives on the Members
 * page (apply filters → "Save as segment"); this view is the manager —
 * rename, delete, re-apply.
 */
import { computed, ref, type Ref } from 'vue'
import { useRouter } from 'vue-router'
import type { Segment, SegmentFilters } from '@torny/api-client'
import CrmModal from '@/components/modals/CrmModal.vue'
import Skeleton from '@/components/Skeleton.vue'
import { useToast } from '@/composables/useToast'
import { useSegments } from '@/composables/useSegments'
import { useClubStore } from '@/stores/club'

const router = useRouter()
const toast = useToast()
const clubStore = useClubStore()

const clubIdRef = computed<number | null>(() => clubStore.current?.id ?? null)
const { segments, loading, error, ready, readOnly, refresh, update, remove } =
  useSegments(clubIdRef as Ref<number | null>)

// ── Rename modal ──────────────────────────────────────────────────

const renameOpen = ref(false)
const renameTarget = ref<Segment | null>(null)
const renameValue = ref('')
const renameSaving = ref(false)
const renameError = ref<string | null>(null)

function openRename(s: Segment): void {
  renameTarget.value = s
  renameValue.value = s.name
  renameError.value = null
  renameOpen.value = true
}
async function saveRename(): Promise<void> {
  const target = renameTarget.value
  if (target == null) return
  const next = renameValue.value.trim()
  if (next.length === 0) { renameError.value = 'Pick a name.'; return }
  if (next === target.name) { renameOpen.value = false; return }
  renameSaving.value = true
  renameError.value = null
  try {
    await update(target.segment_id, { name: next })
    toast.success(`Renamed to "${next}".`)
    renameOpen.value = false
  } catch (err) {
    renameError.value = err instanceof Error ? err.message : 'Rename failed.'
  } finally {
    renameSaving.value = false
  }
}

// ── Delete confirm ────────────────────────────────────────────────

const deleteOpen = ref(false)
const deleteTarget = ref<Segment | null>(null)
const deleteSaving = ref(false)

function openDelete(s: Segment): void {
  deleteTarget.value = s
  deleteOpen.value = true
}
async function confirmDelete(): Promise<void> {
  const target = deleteTarget.value
  if (target == null) return
  deleteSaving.value = true
  try {
    await remove(target.segment_id)
    toast.success(`Deleted "${target.name}".`)
    deleteOpen.value = false
  } catch (err) {
    toast.error(err instanceof Error ? err.message : 'Delete failed.')
  } finally {
    deleteSaving.value = false
  }
}

// ── Filter chip preview — mirrors the Members page's chip style ───

interface Chip { label: string }
function filterChips(f: SegmentFilters): Chip[] {
  const out: Chip[] = []
  if (f.status && f.status !== 'all') out.push({ label: `${cap(f.status)}` })
  if (f.role) out.push({ label: `Role · ${cap(f.role)}` })
  if (f.season_id != null) out.push({ label: `Season · #${f.season_id}` })
  if (f.membership_type_slug) {
    const slugs = Array.isArray(f.membership_type_slug)
      ? f.membership_type_slug
      : [f.membership_type_slug]
    if (slugs.length > 0) out.push({ label: `Tier · ${slugs.join(', ')}` })
  }
  if (f.facets) {
    for (const [slug, values] of Object.entries(f.facets)) {
      if (values.length === 0) continue
      out.push({ label: `${slug} · ${values.join(', ')}` })
    }
  }
  if (f.exclude_revoked) out.push({ label: 'Exclude revoked' })
  if (f.search) out.push({ label: `Search · "${f.search}"` })
  if (out.length === 0) out.push({ label: 'All active members' })
  return out
}
function cap(s: string): string { return s.charAt(0).toUpperCase() + s.slice(1) }

// ── Apply segment → Members page ──────────────────────────────────

/** For now, "Apply" just routes the admin to the Members page — the
 *  cross-page handshake to hydrate the filter rail from a segment id
 *  needs a shared store, which the next sweep adds. We still want the
 *  CTA on the card to signal the intent. */
function applySegment(s: Segment): void {
  void router.push({
    name: 'members',
    query: { segment: String(s.segment_id) },
  })
}

function goCreate(): void {
  void router.push({ name: 'members' })
}

function fmtDate(iso: string): string {
  try { return new Date(iso).toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric' }) }
  catch { return iso }
}
</script>

<template>
  <div class="seg">
    <header class="seg__head">
      <div>
        <div class="seg__eyebrow">Members</div>
        <h1 class="seg__title">Segments</h1>
        <p class="seg__sub">
          Saved filter views you can reuse on the Members tab and in Compose.
          Build one by applying filters on the Members page and tapping
          <strong>Save as segment</strong>.
        </p>
      </div>
      <div class="seg__actions">
        <button type="button" class="btn btn--ghost" @click="refresh()" :disabled="loading">
          <template v-if="loading">Refreshing…</template>
          <template v-else>Refresh</template>
        </button>
        <button type="button" class="btn btn--ink" :disabled="readOnly" @click="goCreate">
          + Build a segment
        </button>
      </div>
    </header>

    <!-- Read-only banner -->
    <div v-if="readOnly" class="banner banner--muted">
      You can view segments but not edit them — managing segments needs an
      admin+ role on this club.
    </div>

    <!-- Error -->
    <div v-if="error" class="banner banner--error">
      {{ error }}
      <button type="button" class="banner__retry" @click="refresh()">Retry</button>
    </div>

    <!-- Loading skeleton — matches the loaded card shape (name + meta +
         chips row) so the real card swaps in without reflow. -->
    <ul v-if="!ready && loading" class="seg__list" aria-busy="true">
      <li v-for="i in 3" :key="`sk-seg-${i}`" class="card card--sk">
        <div class="card__main">
          <Skeleton width="40%" height="20px" radius="sm" />
          <Skeleton width="30%" height="12px" radius="sm" style="margin-top: 8px;" />
          <div class="sk-chips">
            <Skeleton width="80px" height="20px" radius="pill" />
            <Skeleton width="110px" height="20px" radius="pill" />
            <Skeleton width="68px" height="20px" radius="pill" />
          </div>
        </div>
      </li>
    </ul>

    <!-- Empty state -->
    <div v-else-if="ready && segments.length === 0" class="empty">
      <div class="empty__eyebrow">No segments yet</div>
      <p class="empty__body">
        Head to the Members tab, pick a filter stack you'd reuse — "Life
        members", "Pennant Squad A", "Lapsed this season" — and save it
        here.
      </p>
      <button type="button" class="btn btn--ink" :disabled="readOnly" @click="goCreate">
        Open the Members tab
      </button>
    </div>

    <!-- List -->
    <ul v-else class="seg__list">
      <li v-for="s in segments" :key="s.segment_id" class="card">
        <div class="card__main">
          <h2 class="card__name">{{ s.name }}</h2>
          <div class="card__meta">
            <span>Updated {{ fmtDate(s.updated_at) }}</span>
            <span v-if="s.created_by.name" class="card__meta-dot">·</span>
            <span v-if="s.created_by.name">by {{ s.created_by.name }}</span>
          </div>
          <div class="card__chips">
            <span v-for="(c, i) in filterChips(s.filters)" :key="i" class="chip">{{ c.label }}</span>
          </div>
        </div>
        <div class="card__actions">
          <button type="button" class="btn btn--ghost btn--sm" @click="applySegment(s)">
            Apply
          </button>
          <button
            type="button"
            class="btn btn--ghost btn--sm"
            :disabled="readOnly"
            @click="openRename(s)"
          >Rename</button>
          <button
            type="button"
            class="btn btn--ghost btn--sm btn--danger"
            :disabled="readOnly"
            @click="openDelete(s)"
          >Delete</button>
        </div>
      </li>
    </ul>

    <!-- Rename modal -->
    <CrmModal
      :open="renameOpen"
      eyebrow="Rename segment"
      :title="renameTarget?.name ?? ''"
      width="sm"
      @close="renameOpen = false"
    >
      <label class="field">
        <span class="field__label">New name</span>
        <input
          v-model="renameValue"
          type="text"
          class="field__input"
          maxlength="80"
          autofocus
          @keydown.enter.prevent="saveRename"
        />
      </label>
      <p v-if="renameError" class="field__error">{{ renameError }}</p>
      <template #footer>
        <button type="button" class="modal-btn modal-btn--outline" :disabled="renameSaving" @click="renameOpen = false">Cancel</button>
        <button type="button" class="modal-btn modal-btn--primary" :disabled="renameSaving" @click="saveRename">
          {{ renameSaving ? 'Saving…' : 'Save' }}
        </button>
      </template>
    </CrmModal>

    <!-- Delete confirm -->
    <CrmModal
      :open="deleteOpen"
      eyebrow="Delete segment"
      :title="deleteTarget?.name ?? ''"
      width="sm"
      @close="deleteOpen = false"
    >
      <p class="confirm__body">
        Deleting removes "{{ deleteTarget?.name }}" from the Members tab and
        from every admin's Compose picker. The filter itself still works if
        you rebuild it — the server soft-deletes so the name is reusable
        straight away.
      </p>
      <template #footer>
        <button type="button" class="modal-btn modal-btn--outline" :disabled="deleteSaving" @click="deleteOpen = false">Cancel</button>
        <button type="button" class="modal-btn modal-btn--danger" :disabled="deleteSaving" @click="confirmDelete">
          {{ deleteSaving ? 'Deleting…' : 'Delete' }}
        </button>
      </template>
    </CrmModal>
  </div>
</template>

<style scoped>
.seg { max-width: 1280px; }

/* ── Head ──────────────────────────────────────────────────── */
.seg__head { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-bottom: 24px; }
.seg__eyebrow { font-family: var(--font-body); font-size: 11px; font-weight: 600; letter-spacing: 0.16em; text-transform: uppercase; color: var(--color-fog); }
.seg__title { font-family: var(--font-display); font-size: 32px; font-weight: 700; letter-spacing: -0.02em; margin: 4px 0 6px; color: var(--color-ink); }
.seg__sub { font-family: var(--font-body); font-size: 14px; color: var(--color-graphite); margin: 0; max-width: 680px; }
.seg__sub strong { font-weight: 600; color: var(--color-ink); }
.seg__actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }

/* ── Banner ────────────────────────────────────────────────── */
.banner { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 16px; border-radius: 12px; font-family: var(--font-body); font-size: 13px; margin-bottom: 20px; }
.banner--muted { background: var(--color-surface); color: var(--color-graphite); border: 1px solid var(--color-hairline); }
.banner--error { background: #FEF2F2; color: #B91C1C; border: 1px solid #FECACA; }
.banner__retry { border: 0; background: transparent; color: inherit; font-weight: 600; text-decoration: underline; text-underline-offset: 3px; cursor: pointer; padding: 0; }

/* ── Skeleton ──────────────────────────────────────────────── */
.card--sk { cursor: default; }
.card--sk:hover { border-color: var(--color-hairline); }
.sk-chips { display: flex; gap: 6px; margin-top: 12px; flex-wrap: wrap; }

/* ── Empty ─────────────────────────────────────────────────── */
.empty { padding: 48px 40px; background: #fff; border: 1px dashed var(--color-hairline); border-radius: 16px; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 12px; }
.empty__eyebrow { font-family: var(--font-mono); font-size: 10px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--color-fog); }
.empty__body { font-family: var(--font-body); font-size: 14px; color: var(--color-graphite); line-height: 1.55; max-width: 480px; margin: 0; }

/* ── List + card ───────────────────────────────────────────── */
.seg__list { list-style: none; padding: 0; margin: 0; display: grid; grid-template-columns: 1fr; gap: 12px; }
.card { display: flex; align-items: flex-start; justify-content: space-between; gap: 20px; padding: 18px 22px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 14px; transition: border-color 0.12s ease; }
.card:hover { border-color: var(--color-ink); }
.card__main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 8px; }
.card__name { font-family: var(--font-display); font-size: 18px; font-weight: 600; letter-spacing: -0.005em; margin: 0; color: var(--color-ink); }
.card__meta { display: flex; align-items: center; gap: 6px; font-family: var(--font-body); font-size: 12px; color: var(--color-fog); }
.card__meta-dot { opacity: 0.5; }
.card__chips { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 4px; }
.chip { display: inline-flex; align-items: center; padding: 3px 10px; background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 999px; font-family: var(--font-body); font-size: 11px; color: var(--color-ink); }
.card__actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }

/* ── Buttons ───────────────────────────────────────────────── */
.btn { display: inline-flex; align-items: center; gap: 6px; padding: 9px 14px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; border: 1px solid transparent; transition: border-color 0.12s ease, background 0.12s ease, color 0.12s ease; }
.btn--sm { padding: 7px 12px; font-size: 12px; }
.btn--ghost { background: transparent; color: var(--color-ink); border-color: var(--color-hairline); }
.btn--ghost:hover:not(:disabled) { border-color: var(--color-ink); background: var(--color-surface); }
.btn--ink { background: var(--color-ink); color: #fff; border-color: var(--color-ink); }
.btn--ink:hover:not(:disabled) { background: var(--color-graphite); border-color: var(--color-graphite); }
.btn--danger { color: var(--color-danger); border-color: var(--color-hairline); }
.btn--danger:hover:not(:disabled) { border-color: var(--color-danger); background: #FEF2F2; }
.btn:disabled { opacity: 0.5; cursor: not-allowed; }

/* ── Modal bits ────────────────────────────────────────────── */
.field { display: flex; flex-direction: column; gap: 6px; }
.field__label { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); }
.field__input { width: 100%; box-sizing: border-box; padding: 10px 14px; border: 1px solid var(--color-hairline); border-radius: 10px; font-family: var(--font-body); font-size: 14px; color: var(--color-ink); background: #fff; outline: none; }
.field__input:focus { border-color: var(--color-ink); }
.field__error { font-family: var(--font-body); font-size: 12px; color: var(--color-danger); margin: 6px 0 0; }

.confirm__body { font-family: var(--font-body); font-size: 14px; color: var(--color-graphite); line-height: 1.55; margin: 0; }

.modal-btn { padding: 9px 16px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; border: 0; display: inline-flex; align-items: center; gap: 6px; }
.modal-btn--primary { background: var(--color-ink); color: #fff; }
.modal-btn--primary:disabled { opacity: 0.5; cursor: not-allowed; }
.modal-btn--outline { background: transparent; color: var(--color-ink); border: 1px solid var(--color-hairline); }
.modal-btn--danger { background: var(--color-danger); color: #fff; }
.modal-btn--danger:disabled { opacity: 0.5; cursor: not-allowed; }
</style>
