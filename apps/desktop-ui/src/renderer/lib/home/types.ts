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
