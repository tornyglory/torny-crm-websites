// Walks a page's published blocks and returns the first image URL that
// would make a sensible og:image — hero photo, full-bleed image/media,
// venue-hire card photo, media-split photo. Returns `undefined` when
// the page has no blocks or no block carries a usable image.
//
// Used by `usePageMeta` so Facebook/Twitter/LinkedIn preview cards get
// the admin-curated hero photo instead of the generic branded SVG.

import type { PageSlug } from '~/server/utils/tornyApi'

type BlockLike = { type?: string } & Record<string, unknown>

const IMAGE_FIELDS: Record<string, string[]> = {
  hero: ['imageUrl'],
  fullBleedImage: ['imageUrl'],
  fullBleedMedia: ['imageUrl'],
  mediaSplit: ['imageUrl'],
  venueHireHero: ['cardImageUrl'],
  upcomingTournamentHero: ['imageUrl'],
}

function pickImage(block: BlockLike): string | undefined {
  const fields = IMAGE_FIELDS[block.type ?? ''] ?? []
  for (const field of fields) {
    const val = block[field]
    if (typeof val === 'string' && val.trim()) return val
  }
  return undefined
}

export function useFirstHeroImage(slug: PageSlug | Ref<string> | string) {
  const { data: site } = useSite()
  return computed<string | undefined>(() => {
    const key = typeof slug === 'object' && 'value' in slug ? slug.value : slug
    const blocks = site.value?.pages?.[key]?.blocks as unknown as BlockLike[] | undefined
    if (!blocks?.length) return undefined
    for (const block of blocks) {
      const url = pickImage(block)
      if (url) return url
    }
    return undefined
  })
}
