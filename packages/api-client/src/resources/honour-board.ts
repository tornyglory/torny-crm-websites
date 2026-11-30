// Honour board — categories + multi-player entries.
// See docs/backend-briefs/28-honour-board-crud.md (shipped 2026-08-24)
// and 128-honour-board-sport-agnostic-formats-live.md (shipped 2026-11-30).
//
// Base URLs in play:
//   MEDIA_BASE — categories + entries CRUD and the legacy
//                `/honour-categories/seed-defaults` endpoint
//                (TornyCdkStack, `s3vagc0pma...`). Name is historical.
//   VENUE_BASE — brief 128 §1: every honour-board-formats route (GET
//                / POST / PATCH / DELETE) + the new category-presets
//                routes live here (TornyVenueStack, `tbqlfxlc0e...`).
//   CRM_BASE   — reverse index at `/players/:userId/honour-board` and
//                the club `/site` payload.
//
// Backend returns envelopes as `{ status: 'success', data: T }`.

import { CRM_BASE, MEDIA_BASE, VENUE_BASE } from '../config'
import { authedFetch, publicFetch } from '../http'

// ── Types ─────────────────────────────────────────────────────────

export interface HonourCategory {
  category_id: number
  name: string
  format_id: number | null
  /** 'mens' | 'womens' | 'mixed' | 'open' | 'na' | custom string */
  gender: string | null
  description: string | null
  sort_order: number
  /** Backend returns 0/1 — coerce on the caller side if you need a real bool. */
  is_visible: number | boolean
}

export interface HonourCategoryCreateInput {
  name: string
  format_id?: number | null
  gender?: string | null
  description?: string | null
  sort_order?: number
  is_visible?: boolean | number
}

export type HonourCategoryUpdateInput = Partial<HonourCategoryCreateInput>

export interface EntryPlayer {
  entry_player_id: number
  entry_id: number
  /** null for guests / historic wins */
  user_id: number | null
  /** Canonical when `user_id` is null; otherwise a display override. */
  display_name: string
  /** 'Skip' | 'Third' | 'Second' | 'Lead' | custom */
  position: string | null
  sort_order: number
}

export interface HonourEntry {
  entry_id: number
  category_id: number
  /** null for undated entries (e.g. Life Members). */
  year: number | null
  note: string | null
  /** ISO date the trophy was awarded / competition ran. */
  awarded_at?: string | null
  /** Runner-up team / player. Free text ≤ 255 chars server-side. */
  runner_up?: string | null
  /** Final score. Free text ≤ 80 chars server-side. */
  score?: string | null
  sort_order: number
  players: EntryPlayer[]
  created_at?: string
  updated_at?: string | null
}

/** Player row shape accepted by POST/PUT — omit `user_id` for a guest. */
export interface EntryPlayerInput {
  user_id?: number | null
  display_name: string
  position?: string | null
  sort_order?: number
}

export interface HonourEntryCreateInput {
  category_id: number
  year?: number | null
  note?: string | null
  awarded_at?: string | null
  runner_up?: string | null
  score?: string | null
  sort_order?: number
  players: EntryPlayerInput[]
}

export type HonourEntryUpdateInput = Partial<Omit<HonourEntryCreateInput, 'category_id'>> & {
  category_id?: number
}

export interface HonourFormat {
  format_id: number
  sport_id: number | null
  /** Brief 128 — null when the row is a global preset shared across
   *  every club on the sport; set to the owning club's id when the
   *  row was authored by that club. */
  club_id?: number | null
  code: string
  label: string
  player_count: number | null
  sort_order: number
  is_active: boolean | number
  /** Brief 128 — true for club-owned rows the current caller may edit
   *  or delete. Global rows always return false. Absent on pre-brief-128
   *  responses; FE should treat absent as `club_id === club's id`. */
  is_editable?: boolean
}

/** Brief 128 §2.2 — POST body. All fields optional except label. */
export interface HonourFormatCreateInput {
  label: string
  code?: string
  player_count?: number | null
  sort_order?: number | null
}

/** Brief 128 §2.3 — PATCH body. Server rejects empty_patch; at least
 *  one field must be provided. */
export interface HonourFormatPatchInput {
  label?: string
  code?: string
  player_count?: number | null
  sort_order?: number
  is_active?: boolean
}

/** Brief 128 §3 — per-sport seed category. Served from the Venue stack
 *  so admins can bulk-add the standard set in one click. */
export interface HonourCategoryPreset {
  preset_id: number
  name: string
  format_code: string
  gender: 'mens' | 'womens' | 'mixed' | 'open' | 'na' | string
  description: string | null
  sort_order: number
}

/** Brief 128 §3.1 — presets wrapped in sport metadata. `sport_id: null`
 *  + empty presets is the valid "no sport" / "no presets yet" shape. */
export interface HonourCategoryPresetList {
  sport_id: number | null
  sport_label: string | null
  presets: HonourCategoryPreset[]
}

/** Brief 128 §3.2 — apply-presets response. Skipped rows tell the FE
 *  what was rejected and why so toasts can explain per-item. */
export interface ApplyPresetsResult {
  created: Array<{ category_id: number; name: string }>
  skipped: Array<{
    name: string
    reason: 'already_exists' | 'not_found' | 'wrong_sport' | 'format_missing' | string
  }>
}

/** Every brief 128 error code the FE should know how to surface. */
export type HonourFormatErrorCode =
  | 'bad_label'
  | 'bad_player_count'
  | 'bad_sort_order'
  | 'label_conflict'
  | 'code_conflict'
  | 'empty_patch'
  | 'preset_readonly'
  | 'format_in_use'
  | 'not_found'

export type ApplyPresetsErrorCode = 'bad_preset_ids'

/** Public honour-board category shape (from GET /public/clubs/:slug/honour-categories). */
export interface PublicHonourCategory {
  category_id: number
  slug: string
  name: string
  format_slug: 'singles' | 'pairs' | 'triples' | 'fours' | 'other' | string | null
  gender: string | null
  description: string | null
  entry_count: number
  latest_year: number | null
  earliest_year: number | null
}

/** Public honour-board entry (from GET /public/clubs/:slug/honour-entries).
 *  Slightly different shape from the authed HonourEntry — includes
 *  category_slug + name pre-resolved, no sort_order, no entry_player_id. */
export interface PublicHonourEntry {
  entry_id: number
  category_slug: string
  category_name: string
  year: number | null
  awarded_at: string | null
  runner_up: string | null
  score: string | null
  note: string | null
  players: Array<{
    user_id: number | null
    display_name: string
    position: string | null
  }>
}

export interface PublicHonourEntriesResponse {
  entries: PublicHonourEntry[]
  total: number
  has_more: boolean
}

export interface PublicHonourEntriesParams {
  categorySlug?: string
  search?: string
  limit?: number
  offset?: number
  sort?: 'year_desc' | 'year_asc'
}

/** Shape of the /players/:userId/honour-board reverse index. */
export interface PlayerHonourEntry {
  entry_id: number
  year: number | null
  category_slug: string
  category_name: string
  note: string | null
  players: Array<{
    user_id: number | null
    display_name: string
    position: string | null
  }>
}

export interface PlayerHonourClub {
  id: number
  slug: string
  name: string
  logo_url: string | null
  entries: PlayerHonourEntry[]
}

export interface PlayerHonourResponse {
  user_id: number
  clubs: PlayerHonourClub[]
}

interface Envelope<T> {
  status: 'success'
  message?: string
  data: T
}

// ── Categories ────────────────────────────────────────────────────

export async function listCategories(
  clubId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<HonourCategory[]> {
  const res = await authedFetch<Envelope<HonourCategory[]>>(
    `${MEDIA_BASE}/clubs/${clubId}/honour-categories`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data
}

export async function getCategory(
  clubId: number,
  categoryId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<HonourCategory> {
  const res = await authedFetch<Envelope<HonourCategory>>(
    `${MEDIA_BASE}/clubs/${clubId}/honour-categories/${categoryId}`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data
}

export async function createCategory(
  clubId: number,
  input: HonourCategoryCreateInput,
  opts: { signal?: AbortSignal } = {},
): Promise<HonourCategory> {
  const res = await authedFetch<Envelope<HonourCategory>>(
    `${MEDIA_BASE}/clubs/${clubId}/honour-categories`,
    {
      method: 'POST',
      body: JSON.stringify(input),
      signal: opts.signal,
    },
  )
  return res.data
}

export async function updateCategory(
  clubId: number,
  categoryId: number,
  patch: HonourCategoryUpdateInput,
  opts: { signal?: AbortSignal } = {},
): Promise<HonourCategory> {
  const res = await authedFetch<Envelope<HonourCategory>>(
    `${MEDIA_BASE}/clubs/${clubId}/honour-categories/${categoryId}`,
    {
      method: 'PUT',
      body: JSON.stringify(patch),
      signal: opts.signal,
    },
  )
  return res.data
}

export async function deleteCategory(
  clubId: number,
  categoryId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<void> {
  await authedFetch(
    `${MEDIA_BASE}/clubs/${clubId}/honour-categories/${categoryId}`,
    { method: 'DELETE', signal: opts.signal },
  )
}

/** Seeds the standard categories for the club's sport. Safe to re-run
 *  (skips duplicates).
 *
 *  Brief 128 §3.3 — legacy path kept alive. Now reads the same
 *  per-sport preset table as `listCategoryPresets` / `applyCategoryPresets`,
 *  so behaviour is sport-agnostic even though the URL still says
 *  "honour-categories/seed-defaults". New code should prefer the pair
 *  of presets endpoints (the admin gets a multi-select); this stays
 *  as a one-click shortcut and for backwards-compat with any existing
 *  call-site. */
export async function seedDefaults(
  clubId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<HonourCategory[]> {
  const res = await authedFetch<Envelope<HonourCategory[]>>(
    `${MEDIA_BASE}/clubs/${clubId}/honour-categories/seed-defaults`,
    { method: 'POST', body: '{}', signal: opts.signal },
  )
  return res.data
}

// ── Entries ───────────────────────────────────────────────────────

export async function listEntries(
  clubId: number,
  params: { categoryId?: number } = {},
  opts: { signal?: AbortSignal } = {},
): Promise<HonourEntry[]> {
  const qs = params.categoryId !== undefined ? `?category_id=${params.categoryId}` : ''
  const res = await authedFetch<Envelope<HonourEntry[]>>(
    `${MEDIA_BASE}/clubs/${clubId}/honour-entries${qs}`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data
}

export async function createEntry(
  clubId: number,
  input: HonourEntryCreateInput,
  opts: { signal?: AbortSignal } = {},
): Promise<HonourEntry> {
  const res = await authedFetch<Envelope<HonourEntry>>(
    `${MEDIA_BASE}/clubs/${clubId}/honour-entries`,
    {
      method: 'POST',
      body: JSON.stringify(input),
      signal: opts.signal,
    },
  )
  return res.data
}

/**
 * PUT /clubs/:clubId/honour-entries/:entryId — partial update.
 *
 * If `players` is present the whole player list is replaced atomically.
 * Any linked `user_id` must be an active member of the club — else
 * backend returns 400 `member_not_in_club` with the offending id in the body.
 */
export async function updateEntry(
  clubId: number,
  entryId: number,
  patch: HonourEntryUpdateInput,
  opts: { signal?: AbortSignal } = {},
): Promise<HonourEntry> {
  const res = await authedFetch<Envelope<HonourEntry>>(
    `${MEDIA_BASE}/clubs/${clubId}/honour-entries/${entryId}`,
    {
      method: 'PUT',
      body: JSON.stringify(patch),
      signal: opts.signal,
    },
  )
  return res.data
}

export async function deleteEntry(
  clubId: number,
  entryId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<void> {
  await authedFetch(
    `${MEDIA_BASE}/clubs/${clubId}/honour-entries/${entryId}`,
    { method: 'DELETE', signal: opts.signal },
  )
}

// ── Formats (lookup + brief 128 custom CRUD) ─────────────────────

/** GET /clubs/:clubId/honour-board-formats — returns the dedup'd union
 *  of globals (visible to the club's sport) + club-owned custom rows.
 *  Brief 128 §1 cheat-sheet pins this to VENUE_BASE (TornyVenueStack);
 *  a CdkStack mirror exists for non-browser callers but the FE has no
 *  reason to use it now that every write sits on VenueStack too. */
export async function listFormats(
  clubId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<HonourFormat[]> {
  const res = await authedFetch<Envelope<HonourFormat[]>>(
    `${VENUE_BASE}/clubs/${clubId}/honour-board-formats`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data
}

/** POST /clubs/:clubId/honour-board-formats — brief 128 §2.2. Creates a
 *  club-owned custom format. Writes live on VENUE_BASE because the CDK
 *  stack is at the 500-resource cap. */
export async function createFormat(
  clubId: number,
  input: HonourFormatCreateInput,
  opts: { signal?: AbortSignal } = {},
): Promise<HonourFormat> {
  const res = await authedFetch<Envelope<HonourFormat>>(
    `${VENUE_BASE}/clubs/${clubId}/honour-board-formats`,
    { method: 'POST', body: JSON.stringify(input), signal: opts.signal },
  )
  return res.data
}

/** PATCH /clubs/:clubId/honour-board-formats/:formatId — brief 128
 *  §2.3. Rename / recode / repopulate player_count / toggle is_active.
 *  Only works on club-owned rows (403 preset_readonly for globals). */
export async function patchFormat(
  clubId: number,
  formatId: number,
  patch: HonourFormatPatchInput,
  opts: { signal?: AbortSignal } = {},
): Promise<HonourFormat> {
  const res = await authedFetch<Envelope<HonourFormat>>(
    `${VENUE_BASE}/clubs/${clubId}/honour-board-formats/${formatId}`,
    { method: 'PATCH', body: JSON.stringify(patch), signal: opts.signal },
  )
  return res.data
}

/** DELETE /clubs/:clubId/honour-board-formats/:formatId — brief 128
 *  §2.4. Soft-deletes. 409 format_in_use when any category still
 *  references it; the error body carries `data.category_count` so the
 *  FE can say "Reassign the 3 categories using this format first". */
export async function removeFormat(
  clubId: number,
  formatId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<void> {
  await authedFetch(
    `${VENUE_BASE}/clubs/${clubId}/honour-board-formats/${formatId}`,
    { method: 'DELETE', signal: opts.signal },
  )
}

// ── Category presets (brief 128 Phase 2) ──────────────────────────

/** GET /clubs/:clubId/honour-board/category-presets — brief 128 §3.1.
 *  Returns the seed list for the club's sport. `sport_id: null` and
 *  empty presets is the valid "no sport" / "no presets yet" shape;
 *  FE should surface fallback copy rather than treat as error. */
export async function listCategoryPresets(
  clubId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<HonourCategoryPresetList> {
  const res = await authedFetch<Envelope<HonourCategoryPresetList>>(
    `${VENUE_BASE}/clubs/${clubId}/honour-board/category-presets`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data
}

/** POST /clubs/:clubId/honour-board/categories/apply-presets — brief 128
 *  §3.2. Materialises selected presets into club_honour_categories.
 *  `created` is authoritative; `skipped` carries per-row reasons so
 *  the FE can report partial results in one toast. */
export async function applyCategoryPresets(
  clubId: number,
  presetIds: number[],
  opts: { signal?: AbortSignal } = {},
): Promise<ApplyPresetsResult> {
  const res = await authedFetch<Envelope<ApplyPresetsResult>>(
    `${VENUE_BASE}/clubs/${clubId}/honour-board/categories/apply-presets`,
    {
      method: 'POST',
      body: JSON.stringify({ preset_ids: presetIds }),
      signal: opts.signal,
    },
  )
  return res.data
}

// ── Public — full-page honour board (brief 31) ────────────────────

/**
 * GET /public/clubs/:slug/honour-categories — rail data for the public
 * honour-board page. No auth. Cached 5min shared + 30min SWR.
 */
export async function publicListCategories(
  slug: string,
  opts: { signal?: AbortSignal } = {},
): Promise<PublicHonourCategory[]> {
  const res = await publicFetch<Envelope<{ categories: PublicHonourCategory[] }>>(
    `${CRM_BASE}/public/clubs/${encodeURIComponent(slug)}/honour-categories`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data.categories
}

/**
 * GET /public/clubs/:slug/honour-entries — paginated + searchable full
 * honour-board history. No auth. Search matches player display_name,
 * note, runner_up, year, and (when unfiltered) category name.
 */
export async function publicListEntries(
  slug: string,
  params: PublicHonourEntriesParams = {},
  opts: { signal?: AbortSignal } = {},
): Promise<PublicHonourEntriesResponse> {
  const qs = new URLSearchParams()
  if (params.categorySlug) qs.set('category_slug', params.categorySlug)
  if (params.search != null && params.search.length > 0) qs.set('search', params.search)
  if (params.limit != null) qs.set('limit', String(params.limit))
  if (params.offset != null) qs.set('offset', String(params.offset))
  if (params.sort && params.sort !== 'year_desc') qs.set('sort', params.sort)

  const url = qs.toString().length
    ? `${CRM_BASE}/public/clubs/${encodeURIComponent(slug)}/honour-entries?${qs.toString()}`
    : `${CRM_BASE}/public/clubs/${encodeURIComponent(slug)}/honour-entries`

  const res = await publicFetch<Envelope<PublicHonourEntriesResponse>>(url, {
    method: 'GET',
    signal: opts.signal,
  })
  return res.data
}

// ── Reverse index (public) ────────────────────────────────────────

/**
 * GET /players/:userId/honour-board — every trophy a user has won across
 * every club they've competed at. Public, no auth. Lives on CRM_BASE (not
 * MEDIA_BASE) — see the note at the top of this file.
 */
export async function forPlayer(
  userId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<PlayerHonourResponse> {
  const res = await publicFetch<Envelope<PlayerHonourResponse>>(
    `${CRM_BASE}/players/${userId}/honour-board`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data
}
