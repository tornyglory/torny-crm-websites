<script setup lang="ts">
import { computed } from 'vue'
import type { RichTextProps } from '../types'
import { sanitizeWebsiteHtml } from '../utils/sanitizeHtml'

const props = defineProps<RichTextProps>()
// Author-supplied HTML — sanitise before rendering on the public
// site. See docs/production-readiness/01b-xss-sanitize-content-blocks.md.
const safeHtml = computed(() => sanitizeWebsiteHtml(props.html))
</script>

<template>
  <div class="rich-text" v-html="safeHtml"  :data-block-tone="tone"/>
</template>

<style scoped>
.rich-text { font-family: var(--font-body); font-size: 16px; line-height: 1.65; color: var(--text-primary); max-width: 68ch; }
.rich-text :deep(h2) { font-family: var(--font-display); font-size: 28px; font-weight: 700; letter-spacing: -0.02em; margin: 32px 0 12px; }
.rich-text :deep(h3) { font-family: var(--font-display); font-size: 20px; font-weight: 600; margin: 24px 0 8px; }
.rich-text :deep(p) { margin: 0 0 16px; }
.rich-text :deep(a) { color: var(--accent); text-decoration: underline; }
.rich-text :deep(ul), .rich-text :deep(ol) { padding-left: 20px; margin: 0 0 16px; }
</style>
