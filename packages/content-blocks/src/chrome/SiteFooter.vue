<script setup lang="ts">
/**
 * Slug-router shell for the four footer variants (brief 129).
 *
 * Reads `variantSlug` from the `/site` payload (via
 * `club.chrome.footer.slug` once the Nuxt layout plumbs it through)
 * and mounts the matching component from `./footers/`. Falls back to
 * `ColumnsFooter` for anything unknown.
 *
 * `variantSlug` is optional so pre-brief-129 callers keep rendering
 * the columns footer identically to before.
 */
import { computed } from 'vue'
import type { SiteFooterProps } from '../types'
import ColumnsFooter from './footers/ColumnsFooter.vue'
import MinimalFooter from './footers/MinimalFooter.vue'
import AddressFooter from './footers/AddressFooter.vue'
import SignupFooter from './footers/SignupFooter.vue'

type FooterVariantSlug = 'columns' | 'minimal' | 'address' | 'signup'

interface SiteFooterShellProps extends SiteFooterProps {
  variantSlug?: FooterVariantSlug | string
}

// `withDefaults` here is load-bearing — the template does `v-bind="$props"`
// to forward every key to the variant. Without a default on the shell,
// `poweredBy` enters here as `undefined` and gets spread to the variant
// as an explicit `undefined`, which bypasses the variant's own
// `withDefaults({ poweredBy: true })`. Result: no "Powered by Torny" mark.
// Keep every forwardable default here in sync with the variant defaults.
const props = withDefaults(defineProps<SiteFooterShellProps>(), {
  poweredBy: true,
})

const map = {
  columns: ColumnsFooter,
  minimal: MinimalFooter,
  address: AddressFooter,
  signup: SignupFooter,
} as const satisfies Record<FooterVariantSlug, unknown>

const Component = computed(() => {
  const key = (props.variantSlug ?? 'columns') as FooterVariantSlug
  return (map as Record<string, typeof ColumnsFooter | undefined>)[key] ?? ColumnsFooter
})
</script>

<template>
  <component :is="Component" v-bind="$props" />
</template>
