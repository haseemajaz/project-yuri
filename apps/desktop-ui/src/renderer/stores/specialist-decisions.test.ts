import { beforeEach, describe, expect, it } from 'vitest'
import { useSpecialistsStore, type DecisionRowUI } from './specialists'

const row = (id: string, at: number): DecisionRowUI => ({
  id, at, runId: 'run', specialistId: 'spec', kind: 'shell', target: id,
  decision: 'allow', reasonType: 'rule', reason: '', verdict: null, costUsd: null,
})

describe('specialist decision store', () => {
  beforeEach(() => {
    useSpecialistsStore.setState({ decisions: { rows: [], hasMore: false, requestId: '' }, liveDecisions: [], policy: [], decisionsSeenAt: 0 })
  })

  it('merges live rows newest first, de-duplicates ids, and caps the ring at 200', () => {
    const store = useSpecialistsStore.getState()
    store.addLiveDecision(row('a', 1))
    store.addLiveDecision(row('b', 3))
    store.addLiveDecision(row('a', 4))
    expect(useSpecialistsStore.getState().liveDecisions.map((r) => [r.id, r.at])).toEqual([['a', 4], ['b', 3]])
    for (let i = 0; i < 205; i++) useSpecialistsStore.getState().addLiveDecision(row(`x${i}`, 10 + i))
    const live = useSpecialistsStore.getState().liveDecisions
    expect(live).toHaveLength(200)
    expect(live[0].id).toBe('x204')
  })
})
