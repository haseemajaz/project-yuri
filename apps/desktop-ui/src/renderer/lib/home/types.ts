/** A calendar event as the Home cards see it. Times are epoch ms. */
export interface CalendarEvent {
  id: string
  title: string
  start: number
  end: number
  where?: string
  people?: number
  link?: string
}

/** What `create_routine` takes (mirrors the daemon's RoutineInput; `once.at` is local wall time, no zone). */
export interface RoutineInputUI {
  name: string
  instruction: string
  schedule: { type: 'once'; at: string } | { type: 'daily'; time: string }
  delivery: 'now' | 'next_greeting' | 'quiet'
  allowChanges: boolean
}
