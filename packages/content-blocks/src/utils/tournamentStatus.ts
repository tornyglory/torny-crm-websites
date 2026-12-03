/**
 * Tournament entry-status helpers — brief 139.
 *
 * One source of truth for "can the user enter this tournament, and if
 * not, why?". Every FE surface that renders a status chip, an Enter
 * CTA, or an entry-close countdown reads from here — no component-local
 * timestamp math, no inline string literals.
 *
 * The helpers accept the minimum shape they need (just the three fields
 * they inspect) rather than the full `Tournament` type. That keeps them
 * usable against both the admin `Tournament` and the public card /
 * detail types, which carry slightly different shapes.
 */

/** Raw tournament status column, mirrored from the backend enum.
 *  See `TournamentStatus` in `@torny/api-client`. */
export type TournamentStatusLike =
  | 'draft'
  | 'published'
  | 'entries_closed'
  | 'in_progress'
  | 'complete'
  | 'cancelled'

/** Minimum fields required to compute an entry status. Card + detail
 *  + admin tournament shapes all satisfy this once the `status` +
 *  `entries_open_at` fields are widened onto the public card
 *  (brief 139 §1 — backend already ships them). */
export interface TournamentLike {
  status: TournamentStatusLike
  entries_open_at: string | null
  entries_close_at: string | null
}

/**
 * Derived user-facing status. A superset of the backend enum: adds
 * `'coming_soon'` (published but before `entries_open_at`) and
 * flattens `'published' + window elapsed` back to `'entries_closed'`.
 */
export type EntryStatus =
  | 'draft'
  | 'coming_soon'
  | 'taking_entries'
  | 'entries_closed'
  | 'in_progress'
  | 'complete'
  | 'cancelled'

/**
 * The single "can the user enter?" predicate. Every CTA + route guard
 * reads from here.
 */
export function entriesOpen(t: TournamentLike, now: number = Date.now()): boolean {
  if (t.status !== 'published') return false
  if (t.entries_open_at == null) return false
  if (t.entries_close_at == null) return false
  const open = new Date(t.entries_open_at).getTime()
  const close = new Date(t.entries_close_at).getTime()
  return now >= open && now <= close
}

/**
 * Derive the user-facing entry status from a tournament row. Chip
 * labels, CTA visibility, and countdown copy all key off the return
 * value — never off the raw `t.status`.
 */
export function entryStatus(t: TournamentLike, now: number = Date.now()): EntryStatus {
  switch (t.status) {
    case 'draft':          return 'draft'
    case 'in_progress':    return 'in_progress'
    case 'complete':       return 'complete'
    case 'cancelled':      return 'cancelled'
    case 'entries_closed': return 'entries_closed'
    case 'published': {
      if (t.entries_open_at == null || t.entries_close_at == null) {
        return 'coming_soon'
      }
      const open = new Date(t.entries_open_at).getTime()
      const close = new Date(t.entries_close_at).getTime()
      if (now < open) return 'coming_soon'
      if (now > close) return 'entries_closed'
      return 'taking_entries'
    }
  }
}

/** Chip tone — maps to the surrounding block's own tone / badge CSS.
 *  Kept intentionally generic so each block can map tones to its own
 *  palette ('mint' → feature-mint on one block, 'success' on another). */
export type EntryStatusTone =
  | 'info'
  | 'success'
  | 'warning'
  | 'muted'
  | 'danger'

export interface EntryStatusCopy {
  label: string
  tone: EntryStatusTone
}

/**
 * Canonical label + tone per derived status. If this ever drifts, the
 * public site will be out of sync — so blocks MUST import, never
 * inline their own labels.
 */
export const ENTRY_STATUS_COPY: Record<EntryStatus, EntryStatusCopy> = {
  draft:          { label: 'Draft',          tone: 'muted'   },
  coming_soon:    { label: 'Coming soon',    tone: 'info'    },
  taking_entries: { label: 'Taking entries', tone: 'success' },
  entries_closed: { label: 'Entries closed', tone: 'muted'   },
  in_progress:    { label: 'In progress',    tone: 'info'    },
  complete:       { label: 'Complete',       tone: 'muted'   },
  cancelled:      { label: 'Cancelled',      tone: 'danger'  },
}

/** Convenience — the user-facing chip copy for a tournament in one call. */
export function entryStatusCopy(t: TournamentLike, now: number = Date.now()): EntryStatusCopy {
  return ENTRY_STATUS_COPY[entryStatus(t, now)]
}
