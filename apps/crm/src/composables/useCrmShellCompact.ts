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

const USER_PREF_KEY = 'torny.crm.shell-compact'

/** User-driven preference (toggle button in the sidebar). Persists to
 *  localStorage so the choice survives reloads. */
function readUserPref(): boolean {
  if (typeof localStorage === 'undefined') return false
  return localStorage.getItem(USER_PREF_KEY) === '1'
}

const userWantsCompact = ref<boolean>(readUserPref())
const forceCompactReasons = ref(0)

/** Final computed state: compact when the user asked for it OR when at
 *  least one view is force-asking (e.g. live-preview mode). Written as
 *  a ref the CrmShell + consumers can bind to directly. */
const compactShell = ref(false)

function recompute() {
  compactShell.value = userWantsCompact.value || forceCompactReasons.value > 0
}
watch([userWantsCompact, forceCompactReasons], recompute, { immediate: true })

watch(userWantsCompact, (v) => {
  try { localStorage.setItem(USER_PREF_KEY, v ? '1' : '0') } catch { /* ignore */ }
})

export function useCrmShellCompact(): {
  compact: Ref<boolean>
  userPref: Ref<boolean>
  toggle: () => void
} {
  return {
    compact: compactShell,
    userPref: userWantsCompact,
    toggle: () => { userWantsCompact.value = !userWantsCompact.value },
  }
}

/**
 * Keeps the shell compact for as long as `source.value === true`.
 * Uses a counter so overlapping views don't stomp on each other and so
 * leaving a view restores whatever the previous state was (user pref
 * or another forcing view).
 */
export function useCompactShellWhile(source: Ref<boolean>): void {
  let active = false
  const setActive = (next: boolean) => {
    if (next === active) return
    active = next
    forceCompactReasons.value += next ? 1 : -1
  }
  watch(source, setActive, { immediate: true })
  onBeforeUnmount(() => { setActive(false) })
}
