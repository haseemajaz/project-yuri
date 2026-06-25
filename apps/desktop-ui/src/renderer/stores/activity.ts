import { create } from 'zustand'

export type ActivityKind = 'tool' | 'think' | 'job' | 'task' | 'mcp' | 'error' | 'system'
export type ActivityStatus = 'running' | 'ok' | 'failed' | 'info'

export interface ActivityEvent {
  id: string
  ts: number
  kind: ActivityKind
  title: string
  detail?: string
  status: ActivityStatus
  refId?: string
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
