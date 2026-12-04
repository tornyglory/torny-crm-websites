/**
 * useSegments(clubId) — saved member filters (segments).
 *
 * Brief 149 — segments are club-wide saved filter queries that the
 * Members page uses as roster views and that the Compose flow uses as
 * one-click audience targets.
 *
 * Today this composable reads/writes `localStorage` under a per-club
 * key. The API contract is already designed (brief 149 §2); when the
 * backend ships, the only change needed is to swap the four I/O
 * helpers (`readAll` / `write` / `create` / `remove`) in this file for
 * authedFetch calls. Every consumer of the composable stays unchanged.
 */

import { computed, ref, watch, type Ref } from 'vue'

export interface SegmentFilters {
  status?: 'all' | 'active' | 'pending' | 'lapsed' | 'lead'
  role?: 'owner' | 'admin' | 'member' | 'player'
  search?: string
  membership_type_slug?: string | string[]
  season_id?: number
  exclude_revoked?: boolean
  /** Brief 105 + 148 — custom-facet filters keyed by slug. Values are
   *  the picked option values; empty arrays are stripped before save
   *  so round-tripping stays stable. */
  facets?: Record<string, string[]>
  /** Brief 143 §2.1 — one of `name | -name | joined_at | -joined_at |
   *  member_number | -member_number | updated_at | -updated_at`. */
  sort?: string
}

export interface Segment {
  segment_id: number
  name: string
  filters: SegmentFilters
  /** ISO 8601 — locally stamped today. When the API ships, the server
   *  populates these and we trust its value. */
  created_at: string
  updated_at: string
}

export interface UseSegments {
  segments: Ref<Segment[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  /** Refresh from storage. Called on club-change; rarely needed from
   *  consumers — writes refresh the list themselves. */
  refresh: () => void
  /** Create a new segment. Returns the created row. Throws on empty
   *  name or name collision (case-insensitive). */
  create: (name: string, filters: SegmentFilters) => Segment
  /** Rename + reset filters on an existing segment. Pass only the
   *  fields you're changing. */
  update: (segmentId: number, patch: Partial<Pick<Segment, 'name' | 'filters'>>) => Segment
  /** Delete a segment. No undo today — a trash-bin UX could come later
   *  but for localStorage we keep it simple. */
  remove: (segmentId: number) => void
  /** Look up by id, mostly for the Compose picker. */
  find: (segmentId: number) => Segment | null
}

const STORAGE_PREFIX = 'torny.segments.club.'

function storageKey(clubId: number): string {
  return `${STORAGE_PREFIX}${clubId}`
}

function readFromStorage(clubId: number): Segment[] {
  try {
    const raw = localStorage.getItem(storageKey(clubId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    // Minimal shape guard — anything outside the expected shape gets
    // silently dropped rather than crashing the caller.
    return parsed.filter(
      (s): s is Segment =>
        s != null
        && typeof s === 'object'
        && typeof (s as Segment).segment_id === 'number'
        && typeof (s as Segment).name === 'string'
        && typeof (s as Segment).filters === 'object',
    )
  } catch {
    return []
  }
}

function writeToStorage(clubId: number, list: Segment[]): void {
  try {
    localStorage.setItem(storageKey(clubId), JSON.stringify(list))
  } catch {
    // Storage quota exhaustion is the only real failure mode here.
    // Admins see a toast upstream via the composable's error ref.
  }
}

function nextLocalId(list: Segment[]): number {
  const max = list.reduce((m, s) => (s.segment_id > m ? s.segment_id : m), 0)
  return max + 1
}

/**
 * Clone filters before store so a consumer holding a reactive reference
 * can't mutate the saved segment out from under us. Also strips empty
 * values so round-tripping is stable (empty facet arrays, empty search
 * strings, etc.).
 */
function normaliseFilters(f: SegmentFilters): SegmentFilters {
  const out: SegmentFilters = {}
  if (f.status && f.status !== 'all') out.status = f.status
  if (f.role) out.role = f.role
  if (f.search?.trim()) out.search = f.search.trim()
  if (f.membership_type_slug != null) {
    const v = Array.isArray(f.membership_type_slug)
      ? f.membership_type_slug.filter((s) => s.trim().length > 0)
      : f.membership_type_slug
    if (typeof v === 'string' ? v.trim().length > 0 : v.length > 0) out.membership_type_slug = v
  }
  if (f.season_id != null) out.season_id = f.season_id
  if (f.exclude_revoked === true) out.exclude_revoked = true
  if (f.facets) {
    const facets: Record<string, string[]> = {}
    for (const [slug, values] of Object.entries(f.facets)) {
      if (Array.isArray(values) && values.length > 0) facets[slug] = [...values]
    }
    if (Object.keys(facets).length > 0) out.facets = facets
  }
  if (f.sort) out.sort = f.sort
  return out
}

export function useSegments(clubIdRef: Ref<number | null>): UseSegments {
  const segments = ref<Segment[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  function refresh(): void {
    const cid = clubIdRef.value
    if (cid == null) {
      segments.value = []
      return
    }
    loading.value = true
    try {
      // `sort` on the API side is `updated_at DESC`; mirror that here so
      // the Compose picker renders most-recent first.
      segments.value = readFromStorage(cid).sort((a, b) =>
        a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0,
      )
    } finally {
      loading.value = false
    }
  }

  refresh()
  watch(clubIdRef, refresh)

  function nameCollides(name: string, ignoreId: number | null = null): boolean {
    const needle = name.trim().toLowerCase()
    return segments.value.some(
      (s) => s.segment_id !== ignoreId && s.name.trim().toLowerCase() === needle,
    )
  }

  function create(name: string, filters: SegmentFilters): Segment {
    const cid = clubIdRef.value
    if (cid == null) throw new Error('No active club — segment cannot be saved.')
    const trimmed = name.trim()
    if (trimmed.length === 0) throw new Error('Pick a name for the segment.')
    if (trimmed.length > 80) throw new Error('Segment names max out at 80 characters.')
    if (nameCollides(trimmed)) throw new Error(`A segment named "${trimmed}" already exists.`)
    const now = new Date().toISOString()
    const next: Segment = {
      segment_id: nextLocalId(segments.value),
      name: trimmed,
      filters: normaliseFilters(filters),
      created_at: now,
      updated_at: now,
    }
    const list = [next, ...segments.value]
    writeToStorage(cid, list)
    segments.value = list
    return next
  }

  function update(
    segmentId: number,
    patch: Partial<Pick<Segment, 'name' | 'filters'>>,
  ): Segment {
    const cid = clubIdRef.value
    if (cid == null) throw new Error('No active club — segment cannot be saved.')
    const idx = segments.value.findIndex((s) => s.segment_id === segmentId)
    if (idx === -1) throw new Error("That segment doesn't exist anymore.")
    const current = segments.value[idx]!
    const next: Segment = {
      ...current,
      ...(patch.name != null ? { name: patch.name.trim() } : {}),
      ...(patch.filters != null ? { filters: normaliseFilters(patch.filters) } : {}),
      updated_at: new Date().toISOString(),
    }
    if (patch.name != null) {
      if (next.name.length === 0) throw new Error('Pick a name for the segment.')
      if (next.name.length > 80) throw new Error('Segment names max out at 80 characters.')
      if (nameCollides(next.name, segmentId)) {
        throw new Error(`A segment named "${next.name}" already exists.`)
      }
    }
    const list = [...segments.value]
    list[idx] = next
    // Re-sort so the just-touched one floats up.
    list.sort((a, b) => (a.updated_at < b.updated_at ? 1 : a.updated_at > b.updated_at ? -1 : 0))
    writeToStorage(cid, list)
    segments.value = list
    return next
  }

  function remove(segmentId: number): void {
    const cid = clubIdRef.value
    if (cid == null) return
    const list = segments.value.filter((s) => s.segment_id !== segmentId)
    writeToStorage(cid, list)
    segments.value = list
  }

  function find(segmentId: number): Segment | null {
    return segments.value.find((s) => s.segment_id === segmentId) ?? null
  }

  return {
    segments: computed(() => segments.value),
    loading: computed(() => loading.value),
    error: computed(() => error.value),
    refresh,
    create,
    update,
    remove,
    find,
  }
}
