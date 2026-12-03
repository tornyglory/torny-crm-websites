/**
 * Calendar overlap primitives — brief 141.
 *
 * The month calendar used to place events by `starts_at.getDate()`, which
 * drops any event whose start isn't in the visible month. Now that the
 * backend ships overlap data, these helpers let the FE honour the span
 * properly without mutating the API payload.
 */

/** The subset of fields the overlap math needs. Keeps the helpers usable
 *  against any event-shaped record (brief 33 `EventEntry`, future
 *  calendar entries, etc.) without coupling to a specific type. */
export interface CalendarRange {
  starts_at: string
  ends_at?: string | null
}

export function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 0, 0, 0)
}

export function endOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59, 999)
}

export function startOfMonth(year: number, month: number): Date {
  return new Date(year, month, 1, 0, 0, 0, 0)
}

export function endOfMonth(year: number, month: number): Date {
  // JS trick — day 0 of the next month = last day of this month.
  return new Date(year, month + 1, 0, 23, 59, 59, 999)
}

/**
 * True when the event's `[starts_at, ends_at]` range overlaps the given
 * day cell. Events without `ends_at` are treated as single-day (end =
 * start). Matches the brief 141 §2 overlap predicate.
 */
export function eventOverlapsDay(e: CalendarRange, day: Date): boolean {
  const dayStart = startOfDay(day).getTime()
  const dayEnd = endOfDay(day).getTime()
  const start = new Date(e.starts_at).getTime()
  const end = e.ends_at ? new Date(e.ends_at).getTime() : start
  return start <= dayEnd && end >= dayStart
}

/**
 * True when the event's range overlaps the whole visible month (any day
 * within it). Used to filter the fetched set down to events that should
 * appear on the current month's chips / highlights / counters.
 */
export function eventOverlapsMonth(e: CalendarRange, year: number, month: number): boolean {
  const mStart = startOfMonth(year, month).getTime()
  const mEnd = endOfMonth(year, month).getTime()
  const start = new Date(e.starts_at).getTime()
  const end = e.ends_at ? new Date(e.ends_at).getTime() : start
  return start <= mEnd && end >= mStart
}

/**
 * True when the event started before the visible month — i.e. it's a
 * continuation / "in progress" rather than something kicking off this
 * month. Variant B (brief 141 §3.2) renders these pinned to day 1 with
 * an ongoing badge.
 */
export function eventIsOngoingFromPriorMonth(e: CalendarRange, year: number, month: number): boolean {
  return new Date(e.starts_at) < startOfMonth(year, month)
}

/**
 * Pick the day-of-month the event should render on for a given visible
 * month. For events that started in-month: their real start day.
 * For events that started before the visible month: pinned to day 1
 * (Variant B — simplest renderer-friendly placement; no span bars).
 */
export function renderDayForMonth(e: CalendarRange, year: number, month: number): number {
  const mStart = startOfMonth(year, month)
  const start = new Date(e.starts_at)
  return start < mStart ? 1 : start.getDate()
}
