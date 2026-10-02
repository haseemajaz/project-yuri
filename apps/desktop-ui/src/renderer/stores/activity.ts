import { create } from 'zustand'

export type ActivityKind = 'tool' | 'think' | 'job' | 'task' | 'mcp' | 'error' | 'system'
export type ActivityStatus = 'running' | 'ok' | 'failed' | 'info'

/** The evidence behind an entry, shown when it is expanded. Mirrors the
 *  daemon's ActivityDebug (apps/daemon/src/activity-log.ts). */
export interface ActivityDebug {
  error?: string
  output?: string
  facts?: Record<string, string | number | boolean>
  trace?: string[]
  logFile?: string
}

export interface ActivityEvent {
  id: string
  ts: number
  kind: ActivityKind
  title: string
  detail?: string
  status: ActivityStatus
  refId?: string
  debug?: ActivityDebug
}

interface ActivityState {
  events: ActivityEvent[]
  upsertEvent: (e: ActivityEvent) => void
  setSnapshot: (events: ActivityEvent[]) => void
  clear: () => void
}

const CAP = 200

export const useActivityStore = create<ActivityState>((set) => ({
  events: [],
  upsertEvent: (e) => set((s) => {
    const key = e.refId ?? e.id
    const idx = s.events.findIndex((x) => (x.refId ?? x.id) === key)
    let next: ActivityEvent[]
    if (idx >= 0) { next = [...s.events]; next[idx] = e }
    else next = [...s.events, e]
    if (next.length > CAP) next = next.slice(-CAP)
    return { events: next }
  }),
  setSnapshot: (events) => set({ events: events.slice(-CAP) }),
  clear: () => set({ events: [] }),
}))
