<script setup lang="ts">
/**
 * Slug-router shell for the four header variants (brief 129).
 *
 * Reads `variantSlug` from the `/site` payload (via `club.chrome.header.slug`
 * once the Nuxt layout plumbs it through) and mounts the matching
 * component from `./headers/`. Falls back to `ClassicHeader` for
 * anything unknown — backend validates on write, so this fallback is
 * belt-and-braces rather than a hot path.
 *
 * `variantSlug` is optional so pre-brief-129 callers (which don't
 * know chrome variants exist yet) keep rendering the classic header
 * identically to before.
 */
import { computed } from 'vue'
import type { SiteHeaderProps } from '../types'
import ClassicHeader from './headers/ClassicHeader.vue'
import CenteredHeader from './headers/CenteredHeader.vue'
import MinimalHeader from './headers/MinimalHeader.vue'
import BillboardHeader from './headers/BillboardHeader.vue'

type HeaderVariantSlug = 'classic' | 'centered' | 'minimal' | 'billboard'

interface SiteHeaderShellProps extends SiteHeaderProps {
  variantSlug?: HeaderVariantSlug | string
}

const props = defineProps<SiteHeaderShellProps>()
const emit = defineEmits<{ (e: 'toggle-drawer'): void }>()

const map = {
  classic: ClassicHeader,
  centered: CenteredHeader,
  minimal: MinimalHeader,
  billboard: BillboardHeader,
} as const satisfies Record<HeaderVariantSlug, unknown>

const Component = computed(() => {
  const key = (props.variantSlug ?? 'classic') as HeaderVariantSlug
  return (map as Record<string, typeof ClassicHeader | undefined>)[key] ?? ClassicHeader
})
</script>

<template>
  <component
    :is="Component"
    v-bind="$props"
    @toggle-drawer="emit('toggle-drawer')"
  />
</template>
