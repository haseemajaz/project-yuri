import type { CalendarEvent } from './types'
import { untilText } from './time'

/** The next (or current) event, up to two after it, and how far away the first is. */
export function nextUp(events: CalendarEvent[], now: number): { next: CalendarEvent | null; later: CalendarEvent[]; inText: string } {
  const live = events.filter((e) => e.end > now).sort((a, b) => a.start - b.start)
  const [next = null, ...rest] = live
  return { next, later: rest.slice(0, 2), inText: next ? untilText(next.start, now) : '' }
}
