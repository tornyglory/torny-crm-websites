<script setup lang="ts">
/**
 * PreviewApp — the Vue root mounted inside the preview iframe.
 *
 * Responsibilities:
 *   - Listen for `layout` messages from the parent (CRM editor) and
 *     swap the reactive blocks ref. Vue handles the re-render.
 *   - Render each block via BlockRenderer from @torny/content-blocks.
 *   - Wire click-to-select: every rendered block gets a wrapper with a
 *     `data-preview-block` attribute carrying its id, so a single
 *     delegated click handler on the root can look up which block was
 *     clicked and post it back.
 *   - Signal `ready` on mount so the parent knows it can replay the
 *     latest layout.
 *
 * Intentionally NOT handled yet (day 2):
 *   - Token / font injection from the tenant's /site payload
 *   - BlockContext with live club data (events, members, etc.)
 *   - Scroll preservation across layout re-renders
 */
import { computed, onBeforeUnmount, onMounted, provide, ref } from 'vue'
import {
  BlockRenderer,
  BLOCK_CONTEXT_KEY,
  type Block,
  type BlockContext,
} from '@torny/content-blocks'
import {
  PREVIEW_ORIGIN_TAG,
  isTornyPreviewMessage,
  type HostMessage,
  type PreviewReadyMessage,
  type PreviewBlockClickMessage,
} from './protocol'
import { applyTheme } from './applyTheme'

const blocks = ref<Block[]>([])
const selectedBlockId = ref<string | null>(null)

/** Shared BlockContext across every rendered block. Starts empty — the
 *  host posts the real values on `ready`, so blocks mount with empty
 *  arrays and populate once the first context message lands.
 *
 *  Provided as a computed so blocks that destructure context (via
 *  `isRef(ctx) ? ctx.value : ctx`) see the shape they expect. */
const blockContext = ref<BlockContext>({})
provide(BLOCK_CONTEXT_KEY, computed(() => blockContext.value))

function onHostMessage(event: MessageEvent<unknown>) {
  if (!isTornyPreviewMessage(event.data)) return
  const msg = event.data as HostMessage
  switch (msg.kind) {
    case 'layout':
      blocks.value = msg.blocks
      selectedBlockId.value = msg.selectedBlockId
      break
    case 'theme':
      applyTheme(msg)
      break
    case 'context':
      blockContext.value = msg.context
      break
    case 'scroll-to-block': {
      // Defer to next frame so a layout update + scroll fired together
      // (common when the admin clicks a new block in the sidebar) lets
      // the DOM settle before we measure.
      requestAnimationFrame(() => {
        const el = document.querySelector<HTMLElement>(
          `[data-preview-block="${CSS.escape(msg.blockId)}"]`,
        )
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      })
      break
    }
  }
}

function onPreviewClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null
  const wrapper = target?.closest<HTMLElement>('[data-preview-block]')
  if (!wrapper) return
  const blockId = wrapper.dataset.previewBlock
  if (!blockId) return
  // Don't block links from working — only intercept when the admin
  // clicks chrome (padding, backgrounds, empty space). This matches the
  // Shopify editor heuristic.
  if (target && target.closest('a, button')) return
  event.preventDefault()
  const msg: PreviewBlockClickMessage = {
    kind: 'block-click',
    origin: PREVIEW_ORIGIN_TAG,
    blockId,
  }
  window.parent.postMessage(msg, '*')
}

onMounted(() => {
  window.addEventListener('message', onHostMessage)
  const ready: PreviewReadyMessage = {
    kind: 'ready',
    origin: PREVIEW_ORIGIN_TAG,
  }
  window.parent.postMessage(ready, '*')
})

onBeforeUnmount(() => {
  window.removeEventListener('message', onHostMessage)
})
</script>

<template>
  <div class="preview" @click="onPreviewClick">
    <div
      v-for="block in blocks"
      :key="block.id"
      :data-preview-block="block.id"
      :data-preview-selected="block.id === selectedBlockId ? 'true' : 'false'"
    >
      <BlockRenderer :block="block" />
    </div>
  </div>
</template>

<style scoped>
.preview {
  min-height: 100vh;
  width: 100%;
  background: var(--color-ground, #ffffff);
}
</style>
