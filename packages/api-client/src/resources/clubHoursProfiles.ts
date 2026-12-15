// Named opening-hours profiles — backend brief 167.
//
// Lets a club save one or more named weekly-hours sets (Bistro, Pro shop,
// Winter …) and reference them from `OpeningHoursBlock` instances. Routed
// through DRAWS_BASE — VenueStack was at the CFN 500-resource cap when
// brief 167 shipped, so the four routes were parked on DrawsStack.
//
// On every write the backend fires revalidateClubSite({ purge: 'all' }) so
// the public `/site` cache picks up `hours_profiles` on the next render.

import { DRAWS_BASE } from '../config'
import { authedFetch } from '../http'

/** One open/close pair inside a day's windows array. `HH:MM` 24-hour.
 *  `"00:00"` on `close` means end-of-day (midnight rollover); when
 *  present it must be the LAST window of the day. */
export interface HoursWindow {
  open: string
  close: string
}

/** Brief 167 §3 — profile rows carry a `windows` array (0–3 entries) so
 *  a bistro can model lunch + dinner on the same day. Canonical wire
 *  shape for reads; the backend accepts legacy `{open, close}` shorthand
 *  on writes and wraps it into a 1-window array server-side. */
export interface HoursProfileRow {
  day: 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun'
  is_open: boolean
  /** Empty when `is_open: false`; 1–3 entries when `is_open: true`.
   *  Sorted ascending by `open`; windows must not overlap. */
  windows: HoursWindow[]
}

export interface HoursProfile {
  /** Immutable per brief §2.2 — renaming updates `name` only. */
  slug: string
  name: string
  hours: HoursProfileRow[]
  created_at?: string
  updated_at?: string
}

export interface HoursProfileCreate {
  name: string
  /** Optional on create — omit and the server derives `slug` from `name`
   *  (lowercase + kebab). Send explicitly to lock a specific slug. */
  slug?: string
  /** Full 7-row set. Missing days are normalised to `{ is_open: false,
   *  windows: [] }` server-side. */
  hours: HoursProfileRow[]
}

export interface HoursProfilePatch {
  /** Rename — slug is immutable per brief §2.2. */
  name?: string
  /** Full-replacement per brief §2.4 — partial sends would wipe
   *  unspecified days silently. */
  hours?: HoursProfileRow[]
}

export type HoursProfileErrorCode =
  | 'name_invalid'
  | 'slug_invalid'
  | 'slug_taken'
  | 'hours_invalid'
  | 'profiles_too_many'
  | 'profile_not_found'
  | 'forbidden'
  | 'forbidden_permission'
  | 'bad_json'

interface Envelope<T> {
  status: 'success'
  message?: string
  data: T
}

export async function list(
  clubId: number,
  opts: { signal?: AbortSignal } = {},
): Promise<HoursProfile[]> {
  const res = await authedFetch<Envelope<HoursProfile[]>>(
    `${DRAWS_BASE}/clubs/${clubId}/hours-profiles`,
    { method: 'GET', signal: opts.signal },
  )
  return res.data
}

export async function create(
  clubId: number,
  payload: HoursProfileCreate,
  opts: { signal?: AbortSignal } = {},
): Promise<HoursProfile> {
  const res = await authedFetch<Envelope<HoursProfile>>(
    `${DRAWS_BASE}/clubs/${clubId}/hours-profiles`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: opts.signal,
    },
  )
  return res.data
}

export async function patch(
  clubId: number,
  slug: string,
  patchBody: HoursProfilePatch,
  opts: { signal?: AbortSignal } = {},
): Promise<HoursProfile> {
  const res = await authedFetch<Envelope<HoursProfile>>(
    `${DRAWS_BASE}/clubs/${clubId}/hours-profiles/${encodeURIComponent(slug)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(patchBody),
      signal: opts.signal,
    },
  )
  return res.data
}

export async function remove(
  clubId: number,
  slug: string,
  opts: { signal?: AbortSignal } = {},
): Promise<void> {
  await authedFetch<Envelope<unknown> | null>(
    `${DRAWS_BASE}/clubs/${clubId}/hours-profiles/${encodeURIComponent(slug)}`,
    { method: 'DELETE', signal: opts.signal },
  )
}
