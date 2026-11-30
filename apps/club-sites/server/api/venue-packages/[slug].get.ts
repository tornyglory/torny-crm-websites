import { defineEventHandler, getRouterParam, setResponseHeader, createError } from 'h3'
import { fetchVenuePackages } from '~/server/utils/tornyApi'

/**
 * Proxies `GET /public/clubs/:slug/venue-packages` for the public site.
 * Only returns the summary fields BlockContext consumes (id, slug, name,
 * hero_image_url) — blocks that want richer package data should still
 * use the Venue API directly.
 *
 * Why this exists: VenueSpacesBlock's `space.imageUrl` field is admin-
 * authored per-space in the block JSON. Many admins already uploaded a
 * hero image on the Venue Packages page but haven't re-added it in the
 * block inspector. BlockContext.venuePackages carries the hero URLs so
 * the block can fall back to a matching package's image when its own
 * imageUrl is empty.
 */
export default defineEventHandler(async (event) => {
  const slug = getRouterParam(event, 'slug')
  if (!slug) throw createError({ statusCode: 400, statusMessage: 'slug required' })

  const packages = await fetchVenuePackages(slug)

  // Short cache so admins editing a package's hero see the change on the
  // public block quickly. 30s matches the custom-facets endpoint.
  setResponseHeader(event, 'Cache-Control', 'public, max-age=30, stale-while-revalidate=300')
  return packages
})
