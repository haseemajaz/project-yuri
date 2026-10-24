/** Shared by the Home view-models. `now` is always passed in; the zone is the Mac's current one. */

/** [start, end) of the local day containing `now`. */
export function dayBounds(now: number): { start: number; end: number } {
  const d = new Date(now)
  return {
    start: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(),
    end: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(),
  }
}

export function isToday(at: number, now: number): boolean {
  const { start, end } = dayBounds(now)
  return at >= start && at < end
}

/** 24-hour local "HH:MM". */
export function clock(at: number): string {
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** 12-hour local "4:10 PM" (no leading zero), for the calendar's times. */
export function clock12(at: number): string {
  const d = new Date(at)
  const h = d.getHours() % 12 || 12
  return `${h}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'AM' : 'PM'}`
}

/** "in 42 min", "in 2h 5m", or "now" when it is under a minute away (or past). */
export function untilText(at: number, now: number): string {
  const mins = Math.floor((at - now) / 60_000)
  if (mins < 1) return 'now'
  if (mins < 60) return `in ${mins} min`
  return `in ${Math.floor(mins / 60)}h ${mins % 60}m`
}

export function firstLine(s: string | null | undefined): string {
  return (s ?? '').split('\n').map((l) => l.trim()).find((l) => l) ?? ''
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** "Fri 24 Oct" for the local day of `now`. */
export function dayLabel(now: number): string {
  const d = new Date(now)
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`
}

/** When something finished, briefly: "today 08:02", "yesterday", "Wed" (this week), else "17 Oct". */
export function whenText(at: number, now: number): string {
  const { start } = dayBounds(now)
  if (at >= start) return `today ${clock(at)}`
  const d = new Date(now)
  const yesterday = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1).getTime()
  if (at >= yesterday) return 'yesterday'
  const weekAgo = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 6).getTime()
  const a = new Date(at)
  if (at >= weekAgo) return DAYS[a.getDay()]
  return `${a.getDate()} ${MONTHS[a.getMonth()]}`
}
