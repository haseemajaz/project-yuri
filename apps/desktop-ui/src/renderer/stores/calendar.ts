import { create } from 'zustand'
import type { CalendarEvent } from '../lib/home/types'

export type { CalendarEvent }

/** Today's calendar as the daemon read it through the connector hub. Filled by the socket. */
export interface CalendarGlanceState {
  status: 'ok' | 'not_connected' | 'error'
  events: CalendarEvent[]
  fetchedAt: number | null
  error?: string
}

interface CalendarStore {
  /** null until the daemon has said anything; Home treats that like "not connected". */
  glance: CalendarGlanceState | null
  setGlance: (g: CalendarGlanceState | null) => void
}

export const useCalendarStore = create<CalendarStore>((set) => ({
  glance: null,
  setGlance: (glance) => set({ glance }),
}))
