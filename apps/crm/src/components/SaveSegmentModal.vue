<script setup lang="ts">
/**
 * Save-as-segment modal — shared by the Members page + Compose
 * recipients step.
 *
 * Collects a name, calls `useSegments.create(name, filters)`, and
 * emits `saved` with the created row so the caller can toast / route /
 * refresh its own state. All error presentation is inline (409
 * `name_in_use` lands on the field, not a toast) so the admin can
 * retype without losing focus.
 */
import { computed, nextTick, ref, watch, type Ref } from 'vue'
import type { Segment, SegmentFilters } from '@torny/api-client'
import CrmModal from '@/components/modals/CrmModal.vue'
import { useSegments } from '@/composables/useSegments'

const props = defineProps<{
  open: boolean
  clubId: number | null
  /** The filter stack to persist. Captured at modal-open; parent is
   *  free to keep mutating state underneath without racing the save. */
  filters: SegmentFilters
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'saved': [segment: Segment]
}>()

const clubIdRef = computed<number | null>(() => props.clubId)
const { create } = useSegments(clubIdRef as Ref<number | null>)

const name = ref('')
const saving = ref(false)
const error = ref<string | null>(null)
const input = ref<HTMLInputElement | null>(null)

// Reset + focus on open.
watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return
    name.value = ''
    error.value = null
    saving.value = false
    void nextTick(() => input.value?.focus())
  },
)

async function save(): Promise<void> {
  const trimmed = name.value.trim()
  if (trimmed.length === 0) { error.value = 'Pick a name.'; return }
  if (trimmed.length > 80) { error.value = 'Names max out at 80 characters.'; return }
  saving.value = true
  error.value = null
  try {
    const created = await create(trimmed, props.filters)
    emit('saved', created)
    emit('update:open', false)
  } catch (err) {
    error.value = err instanceof Error ? err.message : 'Save failed.'
  } finally {
    saving.value = false
  }
}

function close(): void {
  if (saving.value) return
  emit('update:open', false)
}

// Live preview of what's being saved — a plain-English readout of the
// filter stack so the admin double-checks before naming it.
const filterSummary = computed<string[]>(() => {
  const out: string[] = []
  const f = props.filters
  if (f.status && f.status !== 'all') out.push(`Lifecycle: ${f.status}`)
  if (f.role) out.push(`Role: ${f.role}`)
  if (f.season_id != null) out.push(`Season: #${f.season_id}`)
  if (f.membership_type_slug) {
    const slugs = Array.isArray(f.membership_type_slug) ? f.membership_type_slug : [f.membership_type_slug]
    if (slugs.length > 0) out.push(`Tier: ${slugs.join(', ')}`)
  }
  if (f.facets) {
    for (const [slug, values] of Object.entries(f.facets)) {
      if (values.length > 0) out.push(`${slug}: ${values.join(', ')}`)
    }
  }
  if (f.exclude_revoked) out.push('Exclude revoked')
  if (f.search) out.push(`Search: "${f.search}"`)
  return out
})
</script>

<template>
  <CrmModal
    :open="open"
    eyebrow="New segment"
    title="Save these filters"
    width="sm"
    @close="close"
  >
    <p class="desc">
      Give the filter stack a name — it becomes a one-click view on the
      Members tab and a one-click audience in Compose.
    </p>

    <label class="field">
      <span class="field__label">Name</span>
      <input
        ref="input"
        v-model="name"
        type="text"
        class="field__input"
        maxlength="80"
        placeholder="e.g. Pennant Squad A"
        @keydown.enter.prevent="save"
      />
      <span class="field__counter">{{ name.length }} / 80</span>
    </label>
    <p v-if="error" class="field__error">{{ error }}</p>

    <div class="preview">
      <div class="preview__head">What's being saved</div>
      <ul v-if="filterSummary.length > 0" class="preview__list">
        <li v-for="(item, i) in filterSummary" :key="i">{{ item }}</li>
      </ul>
      <p v-else class="preview__empty">
        No filters active — this segment matches the full roster.
      </p>
    </div>

    <template #footer>
      <button
        type="button"
        class="modal-btn modal-btn--outline"
        :disabled="saving"
        @click="close"
      >Cancel</button>
      <button
        type="button"
        class="modal-btn modal-btn--primary"
        :disabled="saving"
        @click="save"
      >{{ saving ? 'Saving…' : 'Save segment' }}</button>
    </template>
  </CrmModal>
</template>

<style scoped>
.desc { font-family: var(--font-body); font-size: 13px; color: var(--color-fog); line-height: 1.55; margin: 0 0 16px; }

.field { display: flex; flex-direction: column; gap: 6px; position: relative; }
.field__label { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); }
.field__input { width: 100%; box-sizing: border-box; padding: 11px 14px; border: 1.5px solid var(--color-hairline); border-radius: 10px; font-family: var(--font-body); font-size: 14px; color: var(--color-ink); background: #fff; outline: none; }
.field__input:focus { border-color: var(--color-ink); }
.field__counter { position: absolute; right: 12px; bottom: 11px; font-family: var(--font-mono); font-size: 10px; color: var(--color-mute); pointer-events: none; }
.field__error { font-family: var(--font-body); font-size: 12px; color: var(--color-danger); margin: 6px 0 0; }

.preview { margin-top: 20px; padding: 14px 16px; background: var(--color-surface); border: 1px solid var(--color-hairline); border-radius: 12px; }
.preview__head { font-family: var(--font-body); font-size: 10px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--color-fog); margin-bottom: 8px; }
.preview__list { list-style: none; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 4px; }
.preview__list li { font-family: var(--font-body); font-size: 13px; color: var(--color-ink); }
.preview__empty { font-family: var(--font-body); font-size: 12px; color: var(--color-fog); margin: 0; font-style: italic; }

.modal-btn { padding: 9px 16px; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; border: 0; display: inline-flex; align-items: center; gap: 6px; }
.modal-btn--primary { background: var(--color-ink); color: #fff; }
.modal-btn--primary:disabled { opacity: 0.5; cursor: not-allowed; }
.modal-btn--outline { background: transparent; color: var(--color-ink); border: 1px solid var(--color-hairline); }
</style>
