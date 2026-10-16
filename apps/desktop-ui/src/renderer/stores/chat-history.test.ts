import { describe, it, expect, beforeEach } from 'vitest'
import { useChatHistoryStore } from './chat-history'
import type { ThreadDay, ThreadMessage } from '../lib/thread'

const T = '2026-10-16'
const Y = '2026-10-15'
const d = (day: string): ThreadDay => ({ day, messageCount: 1, archived: false })
const m = (id: string, day: string): ThreadMessage => ({ id, role: 'user', content: id, ts: Number(id), day })
const page = (over: Partial<Parameters<ReturnType<typeof useChatHistoryStore.getState>['applyThread']>[0]> = {}) => ({
  days: [], messages: [], hasMore: true, today: T, yesterday: Y, ...over,
})

describe('chat-history store', () => {
  const initial = useChatHistoryStore.getState()
  beforeEach(() => useChatHistoryStore.setState(initial, true))

  it('replaces on a first page, prepends when before is set, and tracks archives', () => {
    const s = useChatHistoryStore.getState()
    s.applyThread(page({ days: [d(T)] }))
    useChatHistoryStore.getState().requestOlder()
    expect(useChatHistoryStore.getState().loadingOlder).toBe(true)
    useChatHistoryStore.getState().applyThread(page({ days: [d('2026-10-01')], before: T, hasMore: false }))
    const st = useChatHistoryStore.getState()
    expect(st.days.map((x) => x.day)).toEqual(['2026-10-01', T])
    expect(st.loadingOlder).toBe(false)
    expect(st.hasMore).toBe(false)
    expect(st.loaded).toBe(true)
    st.markArchiveLoading('2026-10-01')
    expect(useChatHistoryStore.getState().archives['2026-10-01']).toBe('loading')
    useChatHistoryStore.getState().applyArchive('2026-10-01', [m('9', '2026-10-01')])
    expect(useChatHistoryStore.getState().archives['2026-10-01']).toHaveLength(1)
    useChatHistoryStore.getState().collapse('2026-10-01')
    expect(useChatHistoryStore.getState().archives['2026-10-01']).toBeUndefined()
  })

  it('a replace page resets the list', () => {
    useChatHistoryStore.getState().applyThread(page({ days: [d(Y)], messages: [m('1', Y)] }))
    useChatHistoryStore.getState().reopen() // a loaded thread would merge instead
    useChatHistoryStore.getState().applyThread(page({ days: [d(T)], messages: [m('2', T)] }))
    expect(useChatHistoryStore.getState().messages.map((x) => x.id)).toEqual(['2'])
  })

  it('a refresh page on a loaded thread merges: keeps older days, takes fresher counts, keeps hasMore', () => {
    const st = useChatHistoryStore.getState()
    st.applyThread(page({ days: [d(T)], messages: [m('1', T)] }))
    useChatHistoryStore.getState().applyThread(page({ days: [d('2026-10-01')], before: T, hasMore: false }))
    useChatHistoryStore.getState().applyThread(
      page({ days: [{ ...d(T), messageCount: 2 }], messages: [m('1', T), m('2', T)], hasMore: true }),
    )
    const s = useChatHistoryStore.getState()
    expect(s.days.map((x) => x.day)).toEqual(['2026-10-01', T])
    expect(s.days[1].messageCount).toBe(2)
    expect(s.messages.map((x) => x.id).sort()).toEqual(['1', '2'])
    expect(s.hasMore).toBe(false)
  })

  it('ignores an archive reply once the card was collapsed', () => {
    const st = useChatHistoryStore.getState()
    st.markArchiveLoading('2026-10-01')
    useChatHistoryStore.getState().collapse('2026-10-01')
    useChatHistoryStore.getState().applyArchive('2026-10-01', [m('9', '2026-10-01')])
    expect(useChatHistoryStore.getState().archives['2026-10-01']).toBeUndefined()
  })

  it('cancelOlder clears a stuck loadingOlder', () => {
    useChatHistoryStore.getState().requestOlder()
    useChatHistoryStore.getState().cancelOlder()
    expect(useChatHistoryStore.getState().loadingOlder).toBe(false)
  })

  it('cancelOlder pauses older paging until the next thread reply', () => {
    useChatHistoryStore.getState().applyThread(page({ days: [d(T)] }))
    useChatHistoryStore.getState().requestOlder()
    useChatHistoryStore.getState().cancelOlder()
    expect(useChatHistoryStore.getState().olderPaused).toBe(true)
    useChatHistoryStore.getState().applyThread(page({ days: [d(T)] }))
    expect(useChatHistoryStore.getState().olderPaused).toBe(false)
  })

  it('cancelOlder pauses older paging until the link is back up; with nothing in flight it does not', () => {
    useChatHistoryStore.getState().cancelOlder()
    expect(useChatHistoryStore.getState().olderPaused).toBe(false)
    useChatHistoryStore.getState().requestOlder()
    useChatHistoryStore.getState().cancelOlder()
    expect(useChatHistoryStore.getState().olderPaused).toBe(true)
    useChatHistoryStore.getState().resumeOlder()
    expect(useChatHistoryStore.getState().olderPaused).toBe(false)
  })

  it('reopen makes the next reply a replace that clears archives and loadingOlder', () => {
    const st = useChatHistoryStore.getState()
    st.applyThread(page({ days: [d(Y)], messages: [m('1', Y)] }))
    useChatHistoryStore.getState().applyArchive('x', [])
    useChatHistoryStore.getState().markArchiveLoading('2026-10-01')
    useChatHistoryStore.getState().requestOlder()
    useChatHistoryStore.getState().reopen()
    expect(useChatHistoryStore.getState().loaded).toBe(false)
    useChatHistoryStore.getState().applyThread(page({ days: [d(T)], messages: [m('2', T)] }))
    const s = useChatHistoryStore.getState()
    expect(s.messages.map((x) => x.id)).toEqual(['2'])
    expect(s.archives).toEqual({})
    expect(s.loadingOlder).toBe(false)
  })

  it('bumpRefresh increments the tick', () => {
    useChatHistoryStore.getState().bumpRefresh()
    expect(useChatHistoryStore.getState().refreshTick).toBe(1)
  })
})
