import { create } from 'zustand'
import { cursorFor, isFiltered, mergeOlder, type ActivityFilter } from '../lib/activity-history'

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

/** The daemon's answer to get_activity_page. */
export interface ActivityPageMsg {
  events: ActivityEvent[]
  hasMore: boolean
  request?: { seq?: number }
}

export interface ActivityUi { kind: number; status: number; text: string }

type Send = (msg: Record<string, unknown>) => void

interface ActivityState {
  events: ActivityEvent[]
  /** Older entries from the daemon's persisted log, newest first; separate from the live ring. */
  history: ActivityEvent[]
  hasMore: boolean
  loading: boolean
  /** When Clear was pressed: rows at or before it stay hidden, and no older page is loaded,
   *  until the filter changes (the page contract has no "after"). */
  clearedAt?: number
  filter: ActivityFilter
  /** Chip selection and search box text, kept here so a remounted view shows the real filter. */
  ui: ActivityUi
  setUi: (u: Partial<ActivityUi>) => void
  seq: number
  loadOlder: (send: Send) => void
  setFilter: (f: ActivityFilter, send: Send) => void
  applyPage: (msg: ActivityPageMsg) => void
  upsertEvent: (e: ActivityEvent) => void
  setSnapshot: (events: ActivityEvent[]) => void
  clear: () => void
}

const CAP = 200

export const useActivityStore = create<ActivityState>((set, get) => ({
  events: [],
  history: [],
  hasMore: true,
  loading: false,
  filter: {},
  ui: { kind: 0, status: 0, text: '' },
  setUi: (u) => set((s) => ({ ui: { ...s.ui, ...u } })),
  seq: 0,
  loadOlder: (send) => {
    const s = get()
    if (s.loading || !s.hasMore) return
    // Continue below the last older entry; before any is loaded, below the oldest live one
    // (unfiltered) or from the top (filtered).
    const before = s.history.length ? cursorFor(s.history) : isFiltered(s.filter) ? undefined : cursorFor(s.events)
    const seq = s.seq + 1
    set({ loading: true, seq })
    send({ type: 'get_activity_page', request: { ...s.filter, before, seq } })
  },
  setFilter: (f, send) => {
    const seq = get().seq + 1
    set({ filter: f, history: [], hasMore: true, loading: true, seq, clearedAt: undefined })
    const before = isFiltered(f) ? undefined : cursorFor(get().events)
    send({ type: 'get_activity_page', request: { ...f, before, seq } })
  },
  applyPage: (msg) => set((s) => {
    if (msg.request?.seq !== s.seq) return {} // a newer request superseded this one
    return { history: mergeOlder(s.history, msg.events), hasMore: msg.hasMore, loading: false }
  }),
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
  // hasMore false stops the footer observer reloading the newest page; the seq bump drops a page in flight.
  clear: () => set((s) => ({ events: [], history: [], hasMore: false, loading: false, clearedAt: Date.now(), seq: s.seq + 1 })),
}))
