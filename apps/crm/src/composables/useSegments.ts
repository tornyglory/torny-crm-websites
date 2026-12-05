/**
 * useSegments(clubId) — saved member filters (segments).
 *
 * Brief 149 — segments are club-wide saved filter queries that the
 * Members page uses as roster views and that the Compose flow uses as
 * one-click audience targets.
 *
 * Backend is now live (`docs/backend-briefs/149-saved-member-segments-live.md`).
 * This composable reads / writes the Venue API's `/clubs/{cid}/segments`
 * endpoints via `@torny/api-client`.
 *
 * Migration from the earlier localStorage stub: on first call per club
 * we hydrate the server list, then push any local-only segments up and
 * blank the localStorage key. The pre-swap composable kept a sync
 * surface because localStorage is sync — the API-backed surface is
 * async. Callers already `void`-wrapped the mutation calls (no in-flight
 * loading state exposed), so the async swap is drop-in.
 */

import { computed, ref, watch, type Ref } from 'vue'
import {
  ApiError,
  segments as segmentsApi,
  type Segment,
  type SegmentFilters,
} from '@torny/api-client'

export type { Segment, SegmentFilters }

export interface UseSegments {
  segments: Ref<Segment[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  /** True once the per-club hydration + list fetch has completed at
   *  least once. Consumers that want "wait before rendering an empty
   *  state" can gate on this instead of `loading`. */
  ready: Ref<boolean>
  /** Read-only mode means the caller is non-admin on the club — the
   *  API returned 403 so we're serving the last-known localStorage
   *  list without accepting writes. All mutation calls throw. */
  readOnly: Ref<boolean>
  refresh: () => Promise<void>
  create: (name: string, filters: SegmentFilters) => Promise<Segment>
  /** PATCH — send `name`, `filters`, or both. Throws on empty patch. */
  update: (segmentId: number, patch: { name?: string; filters?: SegmentFilters }) => Promise<Segment>
  remove: (segmentId: number) => Promise<void>
  find: (segmentId: number) => Segment | null
}

const STORAGE_PREFIX = 'torny.segments.club.'
const HYDRATED_PREFIX = 'torny.segments.hydrated.club.'

function storageKey(clubId: number): string { return `${STORAGE_PREFIX}${clubId}` }
function hydratedKey(clubId: number): string { return `${HYDRATED_PREFIX}${clubId}` }

/** Rows persisted by the pre-API composable. Same shape as `Segment`
 *  but without the server's `created_by` + canonical ids. */
interface LocalSegment {
  segment_id: number
  name: string
  filters: SegmentFilters
  created_at: string
  updated_at: string
}

function readLocalSegments(clubId: number): LocalSegment[] {
  try {
    const raw = localStorage.getItem(storageKey(clubId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (s): s is LocalSegment =>
        s != null
        && typeof s === 'object'
        && typeof (s as LocalSegment).name === 'string'
        && typeof (s as LocalSegment).filters === 'object',
    )
  } catch {
    return []
  }
}

function clearLocalSegments(clubId: number): void {
  try { localStorage.removeItem(storageKey(clubId)) } catch { /* noop */ }
}

function markHydrated(clubId: number): void {
  try { localStorage.setItem(hydratedKey(clubId), '1') } catch { /* noop */ }
}

function wasHydrated(clubId: number): boolean {
  try { return localStorage.getItem(hydratedKey(clubId)) === '1' } catch { return false }
}

/** Map an ApiError body onto a short human string. Falls back to the
 *  ApiError's own message when the code isn't one we specialise. */
function formatError(err: unknown): string {
  if (err instanceof ApiError) {
    const body = (err.body ?? {}) as { code?: string; slug?: string; season_id?: number; message?: string }
    switch (body.code) {
      case 'name_missing':        return 'Pick a name for the segment.'
      case 'name_too_long':       return 'Segment names max out at 80 characters.'
      case 'name_in_use':         return `A segment with that name already exists.`
      case 'invalid_filter_shape':return 'Those filters aren’t valid — try removing one.'
      case 'invalid_facet_slug':  return `Facet "${body.slug ?? '?'}" isn’t active on this club anymore.`
      case 'invalid_season_id':   return `Season ${body.season_id ?? '?'} isn’t on this club.`
      case 'invalid_sort':        return 'That sort key isn’t supported.'
      case 'empty_patch':         return 'Nothing to update.'
      case 'forbidden':           return 'You don’t have permission to manage segments.'
      case 'not_found':           return 'That segment doesn’t exist anymore.'
      default:                    return body.message ?? err.message
    }
  }
  if (err instanceof Error) return err.message
  return 'Something went wrong.'
}

/** Push every local-only segment to the API. 409s get a `" (local)"`
 *  suffix retry so a local segment whose name collides with a server
 *  one survives the migration instead of vanishing. Returns the push
 *  count for callers that want to toast it. */
async function hydrateFromLocalStorage(
  clubId: number,
  serverList: Segment[],
): Promise<number> {
  const local = readLocalSegments(clubId)
  if (local.length === 0) {
    markHydrated(clubId)
    return 0
  }
  const serverNames = new Set(serverList.map((s) => s.name.trim().toLowerCase()))
  let pushed = 0
  for (const seg of local) {
    const needle = seg.name.trim().toLowerCase()
    if (serverNames.has(needle)) continue
    try {
      await segmentsApi.create(clubId, { name: seg.name, filters: seg.filters })
      pushed++
    } catch (err) {
      if (err instanceof ApiError && ((err.body ?? {}) as { code?: string }).code === 'name_in_use') {
        try {
          await segmentsApi.create(clubId, { name: `${seg.name} (local)`, filters: seg.filters })
          pushed++
        } catch { /* give up on this one — admin can re-save manually */ }
      }
    }
  }
  clearLocalSegments(clubId)
  markHydrated(clubId)
  return pushed
}

export function useSegments(clubIdRef: Ref<number | null>): UseSegments {
  const segments = ref<Segment[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  const ready = ref(false)
  const readOnly = ref(false)

  async function refresh(): Promise<void> {
    const cid = clubIdRef.value
    if (cid == null) {
      segments.value = []
      ready.value = true
      return
    }
    loading.value = true
    error.value = null
    try {
      const list = await segmentsApi.list(cid)
      segments.value = list
      readOnly.value = false
      // One-shot migration: on the first successful list per club,
      // push any local-only segments up.
      if (!wasHydrated(cid)) {
        await hydrateFromLocalStorage(cid, list)
        // Re-read so the pushed rows appear with their server ids.
        segments.value = await segmentsApi.list(cid)
      }
    } catch (err) {
      // Non-admin → render the last known localStorage list as
      // read-only. Any mutation throws the same forbidden error.
      if (err instanceof ApiError && ((err.body ?? {}) as { code?: string }).code === 'forbidden') {
        readOnly.value = true
        segments.value = readLocalSegments(cid).map((s): Segment => ({
          ...s,
          created_by: { user_id: 0, name: null },
        }))
      } else {
        error.value = formatError(err)
      }
    } finally {
      loading.value = false
      ready.value = true
    }
  }

  // Initial load + re-run when the club changes.
  void refresh()
  watch(clubIdRef, () => { void refresh() })

  async function create(name: string, filters: SegmentFilters): Promise<Segment> {
    const cid = clubIdRef.value
    if (cid == null) throw new Error('No active club.')
    if (readOnly.value) throw new Error('Read-only mode — admin+ required to create segments.')
    try {
      const created = await segmentsApi.create(cid, { name: name.trim(), filters })
      segments.value = [created, ...segments.value.filter((s) => s.segment_id !== created.segment_id)]
      return created
    } catch (err) {
      throw new Error(formatError(err))
    }
  }

  async function update(
    segmentId: number,
    body: { name?: string; filters?: SegmentFilters },
  ): Promise<Segment> {
    const cid = clubIdRef.value
    if (cid == null) throw new Error('No active club.')
    if (readOnly.value) throw new Error('Read-only mode — admin+ required to update segments.')
    try {
      const next = await segmentsApi.patch(cid, segmentId, {
        ...(body.name != null ? { name: body.name.trim() } : {}),
        ...(body.filters != null ? { filters: body.filters } : {}),
      })
      // Patch bumps `updated_at`; re-sort DESC so the just-touched one
      // floats to the top — matches the server's list order.
      const rest = segments.value.filter((s) => s.segment_id !== segmentId)
      segments.value = [next, ...rest].sort((a, b) =>
        a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0,
      )
      return next
    } catch (err) {
      throw new Error(formatError(err))
    }
  }

  async function remove(segmentId: number): Promise<void> {
    const cid = clubIdRef.value
    if (cid == null) return
    if (readOnly.value) throw new Error('Read-only mode — admin+ required to delete segments.')
    try {
      await segmentsApi.remove(cid, segmentId)
      segments.value = segments.value.filter((s) => s.segment_id !== segmentId)
    } catch (err) {
      throw new Error(formatError(err))
    }
  }

  function find(segmentId: number): Segment | null {
    return segments.value.find((s) => s.segment_id === segmentId) ?? null
  }

  return {
    segments: computed(() => segments.value) as Ref<Segment[]>,
    loading: computed(() => loading.value) as Ref<boolean>,
    error: computed(() => error.value) as Ref<string | null>,
    ready: computed(() => ready.value) as Ref<boolean>,
    readOnly: computed(() => readOnly.value) as Ref<boolean>,
    refresh,
    create,
    update,
    remove,
    find,
  }
}
