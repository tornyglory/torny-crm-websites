import type { PublicVenuePackageSummary } from '~/server/utils/tornyApi'

/**
 * Public venue packages for the active tenant. Mirrors
 * usePublicFacets' SSR + hydration pattern. Returns an empty array
 * when the fetch fails or the club has no packages — BlockContext
 * consumers (VenueSpacesBlock, future packages blocks) treat empty
 * arrays as "no fallback available" and render their own defaults.
 *
 * Brief 110 note: venue-packages still keys on the canonical slug, not
 * subdomain. Prefer `slug`; fall back to `subdomain` only if slug is
 * missing (shouldn't happen for a published tenant).
 */
export function useVenuePackages() {
  const club = useClub()
  const nuxtApp = useNuxtApp()

  const { data: packages } = useAsyncData<PublicVenuePackageSummary[]>(
    () => `venue-packages:${club.value?.slug ?? club.value?.subdomain ?? 'unknown'}`,
    async () => {
      const key = club.value?.slug ?? club.value?.subdomain
      if (!key) return []
      return await $fetch<PublicVenuePackageSummary[]>(`/api/venue-packages/${encodeURIComponent(key)}`)
    },
    {
      watch: [() => club.value?.slug, () => club.value?.subdomain],
      default: () => [],
      getCachedData: (key) => {
        const cached = nuxtApp.payload?.data?.[key] ?? nuxtApp.static?.data?.[key]
        return cached ?? undefined
      },
    },
  )

  return { packages }
}
