<script setup lang="ts">
/**
 * Per-block error boundary for the preview iframe. Catches render-time
 * exceptions from a single BlockRenderer invocation so one buggy
 * block's crash doesn't blank the whole preview.
 *
 * Why this exists in the preview specifically (not in the public site):
 * on a published page, a block that throws is a bug worth seeing.
 * Inside the preview, the admin is actively editing — mid-edit state
 * can produce temporarily-invalid props (e.g. empty required fields,
 * half-typed URLs). The preview should degrade gracefully to a
 * placeholder card for just that block and keep painting the rest.
 *
 * Reports to the parent via a custom event on window so the host can
 * surface a toast or decorate the inspector field that caused it — not
 * wired to that yet, but the hook is here.
 */
import { onErrorCaptured, ref } from 'vue'

const props = defineProps<{
  /** Block id for diagnostic display + future host notifications. */
  blockId: string
  /** Block type label for the fallback card. */
  blockType: string
}>()

const error = ref<Error | null>(null)

onErrorCaptured((err) => {
  error.value = err as Error
  // Bubble to window so a future host listener (devtools, Sentry in
  // preview mode, inspector decorator) can pick it up.
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('torny-preview-block-error', {
      detail: { blockId: props.blockId, blockType: props.blockType, message: (err as Error).message },
    }))
  }
  // Return false so Vue stops propagation — we've handled it.
  return false
})

function clear() { error.value = null }
</script>

<template>
  <slot v-if="!error" />
  <!-- Fallback card. Intentionally mono + muted so it reads as
       "developer-ish" rather than brand chrome — admins know this is
       a diagnostic. -->
  <div v-else class="pbe">
    <div class="pbe__eyebrow">PREVIEW ERROR</div>
    <div class="pbe__title">{{ blockType }} couldn't render</div>
    <div class="pbe__msg">{{ error.message || 'Unknown error' }}</div>
    <div class="pbe__hint">Fix the field in the inspector; the preview will recover on the next edit.</div>
    <button type="button" class="pbe__retry" @click="clear">Try again</button>
  </div>
</template>

<style scoped>
.pbe {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 24px max(48px, calc((100vw - var(--container-content, 1280px)) / 2));
  padding: 20px 24px;
  background: var(--color-surface, #f6f5f1);
  border: 1px dashed var(--color-mute, #c4c4c4);
  border-radius: 10px;
  font-family: var(--font-body, system-ui, sans-serif);
  color: var(--color-ink, #0a0a0b);
}
.pbe__eyebrow {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: var(--color-danger, #c2410c);
}
.pbe__title {
  font-size: 15px;
  font-weight: 600;
}
.pbe__msg {
  font-family: var(--font-mono, ui-monospace, monospace);
  font-size: 12px;
  color: var(--color-graphite, #555);
  word-break: break-word;
}
.pbe__hint {
  font-size: 12px;
  color: var(--color-fog, #6b6b72);
  margin-top: 4px;
}
.pbe__retry {
  align-self: flex-start;
  margin-top: 8px;
  padding: 6px 12px;
  background: var(--color-ink, #0a0a0b);
  color: #fff;
  border: 0;
  border-radius: 6px;
  font-family: var(--font-body, system-ui, sans-serif);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
</style>
