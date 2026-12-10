// Per-page SEO meta tags. Reads from the /site payload (brief 26) and
// emits <title>, <meta description>, and open-graph + twitter equivalents.
//
// The backend already resolves the fallback chain (page meta → site
// default → derived), so this composable just consumes what it's given.
// Falls back to a page-label derived title on cold loads before the /site
// payload lands, so cold SSR never emits an empty <title>.

import type { PageSlug, SystemPageSlug } from '~/server/utils/tornyApi'

const SYSTEM_LABEL: Record<SystemPageSlug, string> = {
  home: '',
  about: 'About',
  membership: 'Membership',
  events: 'Events',
  'honour-board': 'Honour board',
  contact: 'Contact',
}

/** Turn a kebab-case slug into a human label ("meet-the-team" → "Meet the team"). */
function labelForSlug(slug: string): string {
  if (slug in SYSTEM_LABEL) return SYSTEM_LABEL[slug as SystemPageSlug]
  return slug
    .split('-')
    .filter(Boolean)
    .map((w, i) => (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
    .join(' ')
}

export function usePageMeta(slug: PageSlug) {
  const club = useClub()
  const { data: site } = useSite()
  const heroImage = useFirstHeroImage(slug)

  useSeoMeta({
    // The layout's `titleTemplate` appends " — {clubName}" to every <title>,
    // so this chunk stays club-name-free. Server-stored page titles still
    // win because an admin who wrote "About the Kapiti crew" probably meant
    // that to be the final visible title — the template still appends the
    // club once, giving "About the Kapiti crew — Kapiti Island BC".
    title: () => {
      const stored = site.value?.pages?.[slug]?.meta?.title
      if (stored) return stored
      const label = labelForSlug(slug)
      return label || (site.value?.club?.name ?? club.value?.name ?? 'Torny')
    },
    description: () => {
      const stored = site.value?.pages?.[slug]?.meta?.description
      if (stored) return stored
      return site.value?.club?.short_description ?? undefined
    },
    ogTitle: () => {
      const stored = site.value?.pages?.[slug]?.meta?.title
      if (stored) return stored
      const clubName = site.value?.club?.name ?? club.value?.name ?? 'Torny'
      const label = labelForSlug(slug)
      return label ? `${label} — ${clubName}` : clubName
    },
    ogDescription: () => {
      const stored = site.value?.pages?.[slug]?.meta?.description
      if (stored) return stored
      return site.value?.club?.short_description ?? undefined
    },
    ogImage: () => heroImage.value ?? site.value?.club?.logo_url ?? undefined,
    twitterCard: 'summary_large_image',
    twitterImage: () => heroImage.value ?? site.value?.club?.logo_url ?? undefined,
    twitterTitle: () => {
      const stored = site.value?.pages?.[slug]?.meta?.title
      if (stored) return stored
      const clubName = site.value?.club?.name ?? club.value?.name ?? 'Torny'
      const label = labelForSlug(slug)
      return label ? `${label} — ${clubName}` : clubName
    },
    twitterDescription: () => {
      const stored = site.value?.pages?.[slug]?.meta?.description
      if (stored) return stored
      return site.value?.club?.short_description ?? undefined
    },
  })
}
