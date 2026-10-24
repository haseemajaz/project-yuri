import { describe, it, expect } from 'vitest'
import { mergeOlder, matches, cursorFor, composeRows } from './activity-history'
import { useActivityStore, type ActivityEvent } from '../stores/activity'

const ev = (id: string, ts: number, over: Partial<ActivityEvent> = {}): ActivityEvent =>
  ({ id, ts, kind: 'tool', title: `t ${id}`, status: 'ok', ...over })

describe('activity-history', () => {
  it('mergeOlder appends older pages without duplicates', () => {
    const cur = [ev('c', 30), ev('b', 20)]
    const out = mergeOlder(cur, [ev('b', 20), ev('a', 10), ev('a2', 10)])
    expect(out.map((e) => e.id)).toEqual(['c', 'b', 'a2', 'a'])
  })

  it('matches applies kinds, statuses and case-insensitive query on title and detail', () => {
    const e = ev('x', 1, { kind: 'error', status: 'failed', title: 'Deploy', detail: 'Timeout in Region' })
    expect(matches(e, {})).toBe(true)
    expect(matches(e, { kinds: ['error'] })).toBe(true)
    expect(matches(e, { kinds: ['tool'] })).toBe(false)
    expect(matches(e, { statuses: ['ok'] })).toBe(false)
    expect(matches(e, { statuses: ['failed'], query: 'deploy' })).toBe(true)
    expect(matches(e, { query: 'REGION' })).toBe(true)
    expect(matches(e, { query: 'nope' })).toBe(false)
  })

  it('a live event that does not match the active filter is not prepended', () => {
    const live = [ev('1', 5, { status: 'ok' }), ev('2', 6, { status: 'failed' })]
    const f = { statuses: ['failed' as const] }
    expect(live.filter((e) => matches(e, f)).map((e) => e.id)).toEqual(['2'])
  })

  it('cursorFor picks the oldest event', () => {
    expect(cursorFor([ev('b', 20), ev('a', 10), ev('c', 30)])).toEqual({ ts: 10, id: 'a' })
    expect(cursorFor([])).toBeUndefined()
  })

  it('composeRows lists live (newest first) then history, unfiltered', () => {
    const rows = composeRows([ev('a', 10), ev('b', 20)], [ev('c', 5), ev('b', 20)], {})
    expect(rows.map((e) => e.id)).toEqual(['b', 'a', 'c'])
  })

  it('a live copy that stops matching hides its stale history copy', () => {
    const live = [ev('x', 10, { status: 'ok' })]
    const hist = [ev('x', 10, { status: 'running' }), ev('y', 5, { status: 'running' })]
    expect(composeRows(live, hist, { statuses: ['running'] }).map((e) => e.id)).toEqual(['y'])
  })

  it('composeRows hides every row at or before clearedAt', () => {
    const rows = composeRows([ev('old', 10), ev('new', 31)], [ev('h', 5), ev('edge', 30)], {}, 30)
    expect(rows.map((e) => e.id)).toEqual(['new'])
  })
})

describe('activity store Clear', () => {
  it('stays cleared: no reload of the newest page, older rows hidden, until the filter changes', () => {
    const sent: Record<string, unknown>[] = []
    const send = (m: Record<string, unknown>) => { sent.push(m) }
    const st = useActivityStore
    st.setState({ events: [], history: [], hasMore: true, loading: false, filter: {}, seq: 0, clearedAt: undefined })
    st.getState().setSnapshot([ev('a', Date.now() - 1000)])
    st.getState().applyPage({ events: [ev('h', 1)], hasMore: true, request: { seq: 0 } })
    st.getState().clear()
    const s = st.getState()
    expect(s.events).toEqual([])
    expect(s.history).toEqual([])
    expect(s.hasMore).toBe(false)
    // The footer observer's load is a no-op now.
    s.loadOlder(send)
    expect(sent).toEqual([])
    // A reply already in flight is superseded.
    st.getState().applyPage({ events: [ev('late', 2)], hasMore: true, request: { seq: s.seq - 1 } })
    expect(st.getState().history).toEqual([])
    // A pre-clear entry updated afterwards (same ts) stays hidden; a new one shows.
    st.getState().upsertEvent(ev('a', Date.now() - 1000, { status: 'failed' }))
    st.getState().upsertEvent(ev('b', Date.now() + 1))
    const view = () => composeRows(st.getState().events, st.getState().history, {}, st.getState().clearedAt)
    expect(view().map((e) => e.id)).toEqual(['b'])
    // A filter change starts the list again, history included.
    st.getState().setFilter({ statuses: ['failed'] }, send)
    expect(st.getState().clearedAt).toBeUndefined()
    expect(st.getState().hasMore).toBe(true)
    expect(sent).toHaveLength(1)
  })
})
