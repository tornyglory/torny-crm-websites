/**
 * Shared flag that any view can flip to ask the CrmShell left sidebar
 * to collapse to an icons-only strip. Mirrors what Shopify's Theme
 * Editor does — admin needs screen width for the preview, so shell
 * chrome steps back.
 *
 * Why a module-level ref (not Pinia, not provide/inject):
 *   - Writes come from one place at a time (whichever view is in
 *     "compact-shell mode" right now).
 *   - Reads come from the shell layout which mounts once.
 *   - No cross-session persistence needed — the compact state is a
 *     per-visit decision tied to the view that requested it.
 *
 * Consumers MUST reset the flag on unmount so a navigation out of the
 * requesting view hands the sidebar back to normal. `useCompactShellWhile`
 * does that automatically from a reactive source.
 */
import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

const compactShell = ref(false)

export function useCrmShellCompact(): Ref<boolean> {
  return compactShell
}

/**
 * Keeps the shell compact for as long as `source.value === true`.
 * Resets the flag on unmount too so leaving the view (e.g. via router)
 * restores the default sidebar.
 */
export function useCompactShellWhile(source: Ref<boolean>): void {
  watch(source, (next) => { compactShell.value = next }, { immediate: true })
  onBeforeUnmount(() => { compactShell.value = false })
}
