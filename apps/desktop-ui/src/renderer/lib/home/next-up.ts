import type { CalendarEvent } from './types'
import { dayBounds, untilText } from './time'

export interface NextUp {
  next: CalendarEvent | null
  later: CalendarEvent[]
  inText: string
  /** True when nothing is left today and `next` is tomorrow's first event. */
  tomorrow: boolean
}

/**
 * Today's next (or current) event, up to two after it today, and how far away the first is.
 * With nothing left today: tomorrow's first event alone, flagged `tomorrow`.
 */
export function nextUp(events: CalendarEvent[], now: number): NextUp {
  const { end: todayEnd } = dayBounds(now)
  const { end: tomorrowEnd } = dayBounds(todayEnd)
  const live = events.filter((e) => e.end > now).sort((a, b) => a.start - b.start)
  const today = live.filter((e) => e.start < todayEnd)
  if (today.length > 0) {
    const [next, ...rest] = today
    return { next, later: rest.slice(0, 2), inText: untilText(next.start, now), tomorrow: false }
  }
  const first = live.find((e) => e.start >= todayEnd && e.start < tomorrowEnd)
  if (first) return { next: first, later: [], inText: '', tomorrow: true }
  return { next: null, later: [], inText: '', tomorrow: false }
}
