import { create } from 'zustand'
import { mergeThreadPage, type ThreadDay, type ThreadMessage } from '../lib/thread'

interface ThreadPage {
  days: ThreadDay[]
  messages: ThreadMessage[]
  hasMore: boolean
  today: string
  yesterday: string
  /** Set on a page of older days; absent on the first page. */
  before?: string
}

interface ChatHistoryState {
  days: ThreadDay[]
  messages: ThreadMessage[]
  hasMore: boolean
  loaded: boolean
  loadingOlder: boolean
  today?: string
  yesterday?: string
  /** Opened archived days: their messages, or 'loading' while the request is out. */
  archives: Record<string, ThreadMessage[] | 'loading'>
  /** Bumped when a turn lands, so an open Chat view can refresh itself. */
  refreshTick: number
  bumpRefresh: () => void
  /**
   * A cancelled older page leaves the sentinel in view, so the observer would ask again at once
   * (and again on every error). Paging waits for the next thread reply or the link coming back.
   */
  olderPaused: boolean
  /** Drop a stuck older-page request (link dropped, error). */
  cancelOlder: () => void
  /** The link is back up: older pages may be asked for again. */
  resumeOlder: () => void
  /** The view was (re)opened: the next first-page reply replaces everything. */
  reopen: () => void
  applyThread: (p: ThreadPage) => void
  requestOlder: () => void
  markArchiveLoading: (day: string) => void
  applyArchive: (day: string, messages: ThreadMessage[]) => void
  collapse: (day: string) => void
}

export const useChatHistoryStore = create<ChatHistoryState>((set) => ({
  days: [],
  messages: [],
  hasMore: false,
  loaded: false,
  loadingOlder: false,
  olderPaused: false,
  archives: {},
  refreshTick: 0,
  bumpRefresh: () => set((s) => ({ refreshTick: s.refreshTick + 1 })),
  // Only a request that was actually out pauses paging; an unrelated error leaves it alone.
  cancelOlder: () => set((s) => (s.loadingOlder ? { loadingOlder: false, olderPaused: true } : s)),
  resumeOlder: () => set({ olderPaused: false }),
  reopen: () => set({ loaded: false, loadingOlder: false }),
  applyThread: (p) =>
    set((s) => {
      const base = { today: p.today, yesterday: p.yesterday, olderPaused: false }
      if (p.before) {
        return { ...mergeThreadPage(s, p, 'prepend'), ...base, hasMore: p.hasMore, loaded: true, loadingOlder: false }
      }
      if (s.loaded) {
        // A refresh of a thread already shown: merge, and leave hasMore to the oldest page.
        return { ...mergeThreadPage(s, p, 'refresh'), ...base }
      }
      return {
        ...mergeThreadPage(s, p, 'replace'), ...base,
        hasMore: p.hasMore, loaded: true, loadingOlder: false, archives: {},
      }
    }),
  requestOlder: () => set({ loadingOlder: true }),
  markArchiveLoading: (day) => set((s) => ({ archives: { ...s.archives, [day]: 'loading' } })),
  // Only while still loading: a reply to a card collapsed meanwhile must not reopen it.
  applyArchive: (day, messages) =>
    set((s) => (s.archives[day] === 'loading' ? { archives: { ...s.archives, [day]: messages } } : s)),
  collapse: (day) =>
    set((s) => {
      const { [day]: _dropped, ...rest } = s.archives
      return { archives: rest }
    }),
}))
