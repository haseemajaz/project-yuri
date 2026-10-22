import { beforeEach, describe, expect, it } from 'vitest'
import { pendingActionList, useAgentWatchStore, type WatchedRequestUI } from './agent-watch'

const q = (id: string): WatchedRequestUI => ({
  id, agent: 'claude', who: 'Claude Code', sessionId: 's1', kind: 'question', title: 'Pick', canAnswer: true, canAlways: false,
  questions: [{ question: 'Which?', options: ['a', 'b'], multiSelect: false }], askedAt: 1,
})

describe('agent-watch store', () => {
  beforeEach(() => useAgentWatchStore.getState().reset())

  it('keeps the latest sessions and status', () => {
    const s = useAgentWatchStore.getState()
    s.setSessions([{ id: 'claude:s1' } as never])
    const off = { installed: 'not_installed', detected: false } as const
    s.setStatus({ claude: { installed: 'installed', detected: true }, opencode: off, antigravity: off, hermes: off })
    expect(useAgentWatchStore.getState().sessions).toHaveLength(1)
    expect(useAgentWatchStore.getState().status?.claude.installed).toBe('installed')
  })

  it('adds a question once and drops it when resolved', () => {
    const s = useAgentWatchStore.getState()
    s.addQuestion(q('aw-1')); s.addQuestion(q('aw-1')); s.addQuestion(q('aw-2'))
    expect(Object.keys(useAgentWatchStore.getState().questions)).toEqual(['aw-1', 'aw-2'])
    s.resolveQuestion('aw-1')
    expect(Object.keys(useAgentWatchStore.getState().questions)).toEqual(['aw-2'])
    s.clearQuestions()
    expect(useAgentWatchStore.getState().questions).toEqual({})
  })

  it('stores a plan per agent and the voice owner', () => {
    const s = useAgentWatchStore.getState()
    s.setPlan('opencode', { file: '/x', alreadyInstalled: false, summary: ['adds a plugin'] })
    s.setOwner({ ownerId: 'p1', people: [{ id: 'p1', displayName: 'Ankur' }] })
    expect(useAgentWatchStore.getState().plans.opencode?.summary).toEqual(['adds a plugin'])
    expect(useAgentWatchStore.getState().owner?.ownerId).toBe('p1')
  })

  it('keeps the same owner object when an identical voice_owner arrives (no re-render loop)', () => {
    const s = useAgentWatchStore.getState()
    s.setOwner({ ownerId: 'p1', people: [{ id: 'p1', displayName: 'Ankur', lastSeen: 1 }] })
    const first = useAgentWatchStore.getState().owner
    s.setOwner({ ownerId: 'p1', people: [{ id: 'p1', displayName: 'Ankur', lastSeen: 1 }] })
    expect(useAgentWatchStore.getState().owner).toBe(first)
    s.setOwner({ ownerId: null, people: [{ id: 'p1', displayName: 'Ankur', lastSeen: 1 }] })
    expect(useAgentWatchStore.getState().owner).not.toBe(first)
  })

  it('clears a plan so a stale one cannot be confirmed', () => {
    const s = useAgentWatchStore.getState()
    s.setPlan('claude', { file: '/x', alreadyInstalled: false, summary: ['a'] })
    s.clearPlan('claude')
    expect(useAgentWatchStore.getState().plans.claude).toBeUndefined()
  })

  describe('agent actions', () => {
    const pend = (id: string, over: Record<string, unknown> = {}) => ({
      id, action: { type: 'send', sessionKey: 'claude:s1', text: 'hi' }, summary: 'Send this to Claude Code', text: 'hi', createdAt: 1, expiresAt: 61_000, ...over,
    }) as never

    it('keeps pending actions by id, once, oldest first', () => {
      const s = useAgentWatchStore.getState()
      s.addPendingAction(pend('a2', { createdAt: 2 })); s.addPendingAction(pend('a1')); s.addPendingAction(pend('a1'))
      expect(pendingActionList(useAgentWatchStore.getState()).map((p) => p.id)).toEqual(['a1', 'a2'])
    })

    it('a resolved action leaves the pending list and records the outcome with its action', () => {
      const s = useAgentWatchStore.getState()
      s.addPendingAction(pend('a1'))
      s.resolveAction({ id: 'a1', ok: false, reason: 'typing', message: 'You seem to be typing' })
      const st = useAgentWatchStore.getState()
      expect(st.pendingActions).toEqual({})
      expect(st.lastResult).toMatchObject({ id: 'a1', ok: false, reason: 'typing', action: { type: 'send', text: 'hi' } })
    })

    it('a result that follows the resolve still finds the action (broadcast and reply race)', () => {
      const s = useAgentWatchStore.getState()
      s.addPendingAction(pend('a1'))
      s.resolveAction({ id: 'a1', ok: false, reason: 'typing', message: 'm' })
      s.setActionResult({ id: 'a1', ok: false, reason: 'typing', message: 'm' })
      expect(useAgentWatchStore.getState().lastResult?.action).toMatchObject({ sessionKey: 'claude:s1' })
    })

    it('a propose result with a pending adds it; one without an id falls back to what was just proposed', () => {
      const s = useAgentWatchStore.getState()
      s.setActionResult({ ok: true, pending: pend('a1'), message: 'ok' })
      expect(Object.keys(useAgentWatchStore.getState().pendingActions)).toEqual(['a1'])
      const action = { type: 'send', sessionKey: 'k', text: 'x' } as const
      s.setProposed(action)
      s.setActionResult({ ok: false, reason: 'typing', message: 'typing' })
      expect(useAgentWatchStore.getState().lastResult?.action).toEqual(action)
    })

    it('a new proposal clears the last outcome', () => {
      const s = useAgentWatchStore.getState()
      s.setActionResult({ ok: false, reason: 'gone', message: 'gone' })
      s.setProposed({ type: 'resume', sessionKey: 'k' })
      expect(useAgentWatchStore.getState().lastResult).toBeNull()
    })

    it('clears pending actions and asks (the join snapshot re-sends the live ones)', () => {
      const s = useAgentWatchStore.getState()
      s.addPendingAction(pend('a1')); s.addAsk({ id: 'q1', agent: 'claude', question: 'ok?' })
      s.clearActionsAndAsks()
      expect(useAgentWatchStore.getState().pendingActions).toEqual({})
      expect(useAgentWatchStore.getState().asks).toEqual({})
    })
  })

  describe('asks', () => {
    it('adds an ask once and drops it when resolved', () => {
      const s = useAgentWatchStore.getState()
      s.addAsk({ id: 'q1', agent: 'claude', question: 'Which?' }); s.addAsk({ id: 'q1', agent: 'claude', question: 'Which?' })
      expect(Object.keys(useAgentWatchStore.getState().asks)).toEqual(['q1'])
      s.resolveAsk('q1')
      expect(useAgentWatchStore.getState().asks).toEqual({})
    })
  })

  describe('transcripts, reach, iterm', () => {
    it('stores a transcript per session, replacing it', () => {
      const s = useAgentWatchStore.getState()
      s.setTranscript('claude:s1', [{ role: 'user', text: 'a' }])
      s.setTranscript('claude:s1', [{ role: 'user', text: 'a' }, { role: 'assistant', text: 'b' }])
      expect(useAgentWatchStore.getState().transcripts['claude:s1']).toHaveLength(2)
    })

    it('keeps the reach plan per agent (null = unavailable) and the last reach result', () => {
      const s = useAgentWatchStore.getState()
      s.setReachPlan('claude', { file: '/f', alreadyInstalled: false, summary: ['adds yuri-notch'] })
      s.setReachPlan('opencode', null)
      expect(useAgentWatchStore.getState().reachPlans.claude?.summary).toEqual(['adds yuri-notch'])
      expect(useAgentWatchStore.getState().reachPlans.opencode).toBeNull()
      s.clearReachPlan('claude')
      expect('claude' in useAgentWatchStore.getState().reachPlans).toBe(false)
      s.setReachResult({ agent: 'claude', action: 'install', ok: false, message: 'no port' })
      expect(useAgentWatchStore.getState().reachResult).toEqual({ agent: 'claude', action: 'install', ok: false, message: 'no port' })
    })

    it('stores iterm status beside the agent status, defaulting to unknown', () => {
      expect(useAgentWatchStore.getState().iterm).toBe('unknown')
      useAgentWatchStore.getState().setStatus({} as never, 'denied')
      expect(useAgentWatchStore.getState().iterm).toBe('denied')
      useAgentWatchStore.getState().setStatus({} as never)
      expect(useAgentWatchStore.getState().iterm).toBe('unknown')
    })
  })

  it('stores the recent list, replaces it, and reset clears it', () => {
    const s = useAgentWatchStore.getState()
    s.setRecent([{ agent: 'claude', sessionId: 's1', title: 't', updatedAt: 1 }])
    expect(useAgentWatchStore.getState().recent).toHaveLength(1)
    s.setRecent([])
    expect(useAgentWatchStore.getState().recent).toEqual([])
    s.setRecent([{ agent: 'claude', sessionId: 's1', title: 't', updatedAt: 1 }])
    s.reset()
    expect(useAgentWatchStore.getState().recent).toEqual([])
  })
})
