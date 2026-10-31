import { beforeEach, describe, expect, it } from 'vitest'
import { useSpecialistsStore, type SpecialistUI, type ChangeUI, type HistoryRowUI } from './specialists'
import type { SpecialistImportUI } from './specialists'

describe('useSpecialistsStore', () => {
  beforeEach(() => {
    useSpecialistsStore.setState({
      specialists: [],
      changedByYuri: [],
      opResults: {},
      history: { rows: [], hasMore: false, requestId: '' },
      imports: [],
      seenChangesAt: 0,
      selectedTaskId: null,
    })
  })

  const fakeSpec: SpecialistUI = {
    id: 'sp_1',
    name: 'Code reviewer',
    initials: 'CR',
    goodAt: 'Reviews diffs',
    instructions: 'Review carefully',
    agent: 'claude',
    model: 'sonnet',
    effort: 'default',
    permission: 'readonly',
    folders: ['/test/repo'],
    connectors: ['github'],
    skills: ['superpowers'],
    enabled: true,
    source: null,
    createdAt: 1000,
    updatedAt: 1000,
    changedBy: 'user',
    color: 'teal', timeLimitMin: 60,
  }

  const fakeChange: ChangeUI = {
    versionId: 'ver_1',
    specialistId: 'sp_1',
    name: 'Code reviewer',
    reason: 'Created starter specialist',
    at: 2000,
  }

  it('store replaces specialists on specialists_state and keeps opResults by requestId', () => {
    const store = useSpecialistsStore.getState()
    store.setState({
      specialists: [fakeSpec],
      changedByYuri: [fakeChange],
    })

    expect(useSpecialistsStore.getState().specialists).toHaveLength(1)
    expect(useSpecialistsStore.getState().specialists[0].name).toBe('Code reviewer')
    expect(useSpecialistsStore.getState().changedByYuri).toHaveLength(1)

    store.setOpResult('req_1', { ok: true, id: 'sp_1' })
    store.setOpResult('req_2', { ok: false, errors: { name: 'Name taken' } })

    const currentOpResults = useSpecialistsStore.getState().opResults
    expect(currentOpResults['req_1']).toEqual({ ok: true, id: 'sp_1' })
    expect(currentOpResults['req_2']).toEqual({ ok: false, errors: { name: 'Name taken' } })
  })

  it('markChangesSeen clears the unseen count', () => {
    const store = useSpecialistsStore.getState()
    store.setState({
      specialists: [fakeSpec],
      changedByYuri: [fakeChange],
      seenChangesAt: 1000, // Change at 2000 is unseen
    })

    expect(useSpecialistsStore.getState().changedByYuri.filter((c) => c.at > useSpecialistsStore.getState().seenChangesAt)).toHaveLength(1)

    store.markChangesSeen()
    expect(useSpecialistsStore.getState().seenChangesAt).toBeGreaterThanOrEqual(2000)
    expect(useSpecialistsStore.getState().changedByYuri.filter((c) => c.at > useSpecialistsStore.getState().seenChangesAt)).toHaveLength(0)
  })

  it('setHistory sets rows and requestId', () => {
    const store = useSpecialistsStore.getState()
    const row: HistoryRowUI = {
      jobId: 'job_1',
      specialistId: 'sp_1',
      specialistName: 'Code reviewer',
      task: 'Review PR #42',
      status: 'done',
      outcome: 'Looks good',
      brain: 'claude',
      model: 'sonnet',
      startedAt: 1000,
      endedAt: 2000,
      costUsd: 0.05,
      tokensIn: 200,
      tokensOut: 100,
    }

    store.setHistory({ rows: [row], hasMore: false, requestId: 'req_hist' })
    expect(useSpecialistsStore.getState().history.rows).toHaveLength(1)
    expect(useSpecialistsStore.getState().history.requestId).toBe('req_hist')
  })

  it('selectTask updates selectedTaskId', () => {
    const store = useSpecialistsStore.getState()
    expect(useSpecialistsStore.getState().selectedTaskId).toBeNull()
    store.selectTask('task_123')
    expect(useSpecialistsStore.getState().selectedTaskId).toBe('task_123')
  })

  it('stores import offers and removes dismissed paths', () => {
    const offer: SpecialistImportUI = {
      path: '/agents/a.md', kind: 'claude-agent', name: 'A', description: 'D', body: 'B', sha256: 'hash', duplicateOf: [],
    }
    useSpecialistsStore.getState().setImports([offer])
    expect(useSpecialistsStore.getState().imports).toEqual([offer])
    useSpecialistsStore.getState().dismissImport(offer.path)
    expect(useSpecialistsStore.getState().imports).toEqual([])
  })

  it('setHistory and setDecisions ignore replies with stale requestId and accept latest', () => {
    const store = useSpecialistsStore.getState()
    store.setExpectedHistoryRequestId('req_h2')
    store.setHistory({ rows: [{ jobId: 'j1' } as any], hasMore: false, requestId: 'req_h1' })
    expect(useSpecialistsStore.getState().history.rows).toEqual([])

    store.setHistory({ rows: [{ jobId: 'j2' } as any], hasMore: false, requestId: 'req_h2' })
    expect(useSpecialistsStore.getState().history.rows).toHaveLength(1)

    store.setExpectedDecisionsRequestId('req_d2')
    store.setDecisions({ rows: [{ id: 'd1', at: 100 } as any], hasMore: false, requestId: 'req_d1' })
    expect(useSpecialistsStore.getState().decisions.rows).toEqual([])

    store.setDecisions({ rows: [{ id: 'd2', at: 200 } as any], hasMore: false, requestId: 'req_d2' })
    expect(useSpecialistsStore.getState().decisions.rows).toHaveLength(1)
  })

  it('markDecisionsSeen with a daemon value raises the seen time', () => {
    const store = useSpecialistsStore.getState()
    expect(useSpecialistsStore.getState().decisionsSeenAt).toBe(0)
    store.markDecisionsSeen(5000)
    expect(useSpecialistsStore.getState().decisionsSeenAt).toBe(5000)
    store.markDecisionsSeen(3000) // Lower value does not reduce seenAt
    expect(useSpecialistsStore.getState().decisionsSeenAt).toBe(5000)
  })
})
