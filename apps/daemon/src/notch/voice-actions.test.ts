import { describe, it, expect, vi } from 'vitest'
import type { NotchSession } from '@yuri/agent-watch'
import {
  VoiceFloor, resolveSession, agentActionTool, confirmAgentActionTool, type VoiceActionDeps,
} from './voice-actions'
import type { AgentAction, PendingAction, ActionResult } from './actions'

const sess = (o: Partial<NotchSession> & { id: string; name: string }): NotchSession => ({
  agent: 'claude', source: 'user', state: 'idle', pending: [], startedAt: 0, updatedAt: 0, ...o,
} as NotchSession)

describe('VoiceFloor', () => {
  it('lets one item hold the floor; a second open returns false', () => {
    const f = new VoiceFloor()
    expect(f.current()).toBeNull()
    expect(f.open('action', 'a1')).toBe(true)
    expect(f.open('question', 'q1')).toBe(false)
    expect(f.open('action', 'a2')).toBe(false)
    expect(f.current()).toEqual({ kind: 'action', id: 'a1' })
  })
  it('reopening the same id is fine; closing another id does nothing', () => {
    const f = new VoiceFloor()
    f.open('action', 'a1')
    expect(f.open('action', 'a1')).toBe(true)
    f.close('zzz')
    expect(f.current()?.id).toBe('a1')
  })
  it('close frees it and fires onFree once', () => {
    const f = new VoiceFloor()
    const cb = vi.fn()
    f.onFree(cb)
    f.open('question', 'q1')
    f.close('q1')
    expect(f.current()).toBeNull()
    expect(cb).toHaveBeenCalledTimes(1)
    f.close('q1')
    expect(cb).toHaveBeenCalledTimes(1)
    expect(f.open('action', 'a1')).toBe(true)
  })
  it('preempt takes the floor and reports who was displaced', () => {
    const f = new VoiceFloor()
    f.open('question', 'q1')
    expect(f.preempt('action', 'a1')).toEqual({ kind: 'question', id: 'q1' })
    expect(f.current()).toEqual({ kind: 'action', id: 'a1' })
  })
})

describe('resolveSession', () => {
  const list = [
    sess({ id: 's1', name: 'Fix login', cwd: '/Users/a/project-yuri', folder: '~/project-yuri' }),
    sess({ id: 's2', name: 'Refactor', cwd: '/Users/a/other', folder: '~/other' }),
    sess({ id: 's3', name: 'Refactor db', cwd: '/Users/a/api', folder: '~/api' }),
  ]
  it('matches by name, case-insensitively, exact first', () => {
    const r = resolveSession('refactor', list)
    expect(r).toEqual({ ok: true, session: list[1] })
  })
  it('matches by folder basename', () => {
    expect(resolveSession('Project-Yuri', list)).toEqual({ ok: true, session: list[0] })
  })
  it('falls back to a unique prefix', () => {
    expect(resolveSession('fix', list)).toEqual({ ok: true, session: list[0] })
  })
  it('ambiguous prefix asks which', () => {
    const r = resolveSession('re', list)
    expect(r).toEqual({ ok: false, speech: 'Which one — Refactor or Refactor db?' })
  })
  it('two sessions in the same folder are ambiguous', () => {
    const two = [sess({ id: 'a', name: 'One', cwd: '/x/proj' }), sess({ id: 'b', name: 'Two', cwd: '/x/proj' })]
    expect(resolveSession('proj', two)).toEqual({ ok: false, speech: 'Which one — One or Two?' })
  })
  it('same name in different folders: label carries the agent and folder, and the path resolves it', () => {
    const two = [
      sess({ id: 'a', name: 'yuri', agent: 'claude', cwd: '/h/a/yuri', folder: '~/a/yuri' }),
      sess({ id: 'b', name: 'yuri', agent: 'claude', cwd: '/h/b/yuri', folder: '~/b/yuri' }),
    ]
    expect(resolveSession('yuri', two)).toEqual({ ok: false, speech: 'Which one — Claude in ~/a/yuri or Claude in ~/b/yuri?' })
    expect(resolveSession('~/b/yuri', two)).toEqual({ ok: true, session: two[1] })
  })
  it('Hermes sessions are labelled Hermes when names collide', () => {
    const two = [
      sess({ id: 'a', name: 'yuri', agent: 'hermes', cwd: '/h/a/yuri', folder: '~/a/yuri' }),
      sess({ id: 'b', name: 'yuri', agent: 'claude', cwd: '/h/b/yuri', folder: '~/b/yuri' }),
    ]
    expect(resolveSession('yuri', two)).toEqual({ ok: false, speech: 'Which one — Hermes in ~/a/yuri or Claude in ~/b/yuri?' })
  })
  it('none found', () => {
    expect(resolveSession('nope', list)).toEqual({ ok: false, speech: "I can't find a session called nope." })
  })
})

function makeDeps(over: Partial<VoiceActionDeps> = {}) {
  const pend: PendingAction[] = []
  let n = 0
  const clock = over.now ?? (() => 0)
  const broker = {
    propose: vi.fn((a: AgentAction, _origin?: 'voice' | 'notch') => {
      const p: PendingAction = { id: `act-${++n}`, action: a, summary: `S:${a.type}`, origin: 'voice', createdAt: clock(), expiresAt: clock() + 60_000 }
      pend.push(p)
      return { ok: true as const, pending: p }
    }),
    confirm: vi.fn(async (_id: string): Promise<ActionResult> => ({ ok: true, message: 'Sent.' })),
    cancel: vi.fn((id: string) => { const i = pend.findIndex((p) => p.id === id); if (i < 0) return false; pend.splice(i, 1); return true }),
    pending: vi.fn(() => [...pend]),
  }
  const floor = new VoiceFloor()
  const deps: VoiceActionDeps = {
    broker,
    sessions: () => [sess({ id: 's1', name: 'Fix login', cwd: '/Users/a/project-yuri', agent: 'claude' })],
    floor,
    voiceApprovals: () => true,
    ownerId: () => 'me',
    speakerAvailable: () => true,
    continuous: () => false,
    speakerFresh: () => true,
    currentPerson: () => ({ id: 'me', isNew: false }),
    // Default: the owner spoke after everything (C1 tests narrow it).
    lastOwnerUtteranceAt: () => Number.MAX_SAFE_INTEGER,
    memo: {},
    ...over,
  }
  return { deps, broker, floor, pend }
}

describe('agentActionTool', () => {
  it('send: resolves the session, proposes, opens the floor, reads back', () => {
    const { deps, broker, floor } = makeDeps()
    const out = agentActionTool(deps, { action: 'send', session: 'project-yuri', message: 'run tests' })
    expect(broker.propose).toHaveBeenCalledWith({ type: 'send', sessionKey: 's1', text: 'run tests' }, 'voice')
    expect(out).toBe('S:send — okay?')
    expect(floor.current()).toEqual({ kind: 'action', id: 'act-1' })
  })
  it('send without a message asks for it and proposes nothing', () => {
    const { deps, broker } = makeDeps()
    expect(agentActionTool(deps, { action: 'send', session: 'fix login' })).toBe('What should I send?')
    expect(broker.propose).not.toHaveBeenCalled()
  })
  it('ambiguous / unknown session speaks and proposes nothing', () => {
    const { deps, broker } = makeDeps()
    expect(agentActionTool(deps, { action: 'resume', session: 'zzz' })).toBe("I can't find a session called zzz.")
    expect(broker.propose).not.toHaveBeenCalled()
  })
  it('start needs agent and a folder (absolute or a known one)', () => {
    const { deps, broker } = makeDeps()
    expect(agentActionTool(deps, { action: 'start', agent: 'claude' })).toBe('Which folder?')
    agentActionTool(deps, { action: 'start', agent: 'opencode', folder: 'project-yuri' })
    expect(broker.propose).toHaveBeenLastCalledWith({ type: 'start', agent: 'opencode', cwd: '/Users/a/project-yuri' }, 'voice')
    agentActionTool(makeDeps().deps, { action: 'start', agent: 'claude', folder: '/tmp/x' })
  })
  it('start resolves a configured project dir that has no live session', () => {
    const { deps, broker } = makeDeps({ folders: () => ['/Users/a/side-project', '/Users/a/notes'] })
    agentActionTool(deps, { action: 'start', agent: 'claude', folder: 'side-project' })
    expect(broker.propose).toHaveBeenLastCalledWith({ type: 'start', agent: 'claude', cwd: '/Users/a/side-project' }, 'voice')
  })
  it('resume and handoff map to broker actions', () => {
    const { deps, broker, floor } = makeDeps()
    agentActionTool(deps, { action: 'resume', session: 'fix login' })
    expect(broker.propose).toHaveBeenLastCalledWith({ type: 'resume', sessionKey: 's1' }, 'voice')
    floor.close('act-1')
    agentActionTool(deps, { action: 'handoff', session: 'fix login', agent: 'antigravity' })
    expect(broker.propose).toHaveBeenLastCalledWith({ type: 'handoff', fromKey: 's1', toAgent: 'antigravity' }, 'voice')
  })
  it('Hermes can be started by voice but cannot take a hand-off', () => {
    const { deps, broker } = makeDeps()
    agentActionTool(deps, { action: 'start', agent: 'hermes', folder: '/tmp/x' })
    expect(broker.propose).toHaveBeenLastCalledWith({ type: 'start', agent: 'hermes', cwd: '/tmp/x' }, 'voice')
    broker.propose.mockClear()
    expect(agentActionTool(deps, { action: 'handoff', session: 'fix login', agent: 'hermes' })).toMatch(/Hermes can't take a hand-off/)
    expect(broker.propose).not.toHaveBeenCalled()
  })
  it('a broker refusal is spoken and does not take the floor', () => {
    const { deps, broker, floor } = makeDeps()
    broker.propose.mockReturnValueOnce({ ok: false, reason: 'disabled', message: "Turn on 'Type into iTerm2 sessions' in notch settings." } as never)
    expect(agentActionTool(deps, { action: 'resume', session: 'fix login' })).toBe("Turn on 'Type into iTerm2 sessions' in notch settings.")
    expect(floor.current()).toBeNull()
  })
  it('another pending action holds the floor: refuses before proposing anything', () => {
    const { deps, broker, floor } = makeDeps()
    floor.open('action', 'other')
    const out = agentActionTool(deps, { action: 'resume', session: 'fix login' })
    expect(out).toMatch(/waiting for a yes/i)
    expect(broker.propose).not.toHaveBeenCalled()
    expect(floor.current()?.id).toBe('other')
  })
  it('a question holding the floor yields to the action (the user just acted)', () => {
    const { deps, floor } = makeDeps()
    floor.open('question', 'q1')
    const out = agentActionTool(deps, { action: 'resume', session: 'fix login' })
    expect(out).toBe('S:resume — okay?')
    expect(floor.current()).toEqual({ kind: 'action', id: 'act-1' })
  })
  it('rejects an unknown action', () => {
    expect(agentActionTool(makeDeps().deps, { action: 'wipe' })).toMatch(/send, start, resume or hand off/i)
  })
})

describe('confirmAgentActionTool', () => {
  const open = (h: ReturnType<typeof makeDeps>, a: AgentAction = { type: 'send', sessionKey: 's1', text: 'hi' }) => {
    const r = h.broker.propose(a) as { pending: PendingAction }
    h.floor.open('action', r.pending.id)
    return r.pending.id
  }
  it('yes confirms the floor action and speaks the result; floor frees', async () => {
    const h = makeDeps()
    const id = open(h)
    expect(await confirmAgentActionTool(h.deps, 'yes')).toBe('Sent.')
    expect(h.broker.confirm).toHaveBeenCalledWith(id)
    expect(h.floor.current()).toBeNull()
  })
  it('no cancels', async () => {
    const h = makeDeps()
    const id = open(h)
    expect(await confirmAgentActionTool(h.deps, 'no')).toBe('Cancelled.')
    expect(h.broker.cancel).toHaveBeenCalledWith(id)
    expect(h.broker.confirm).not.toHaveBeenCalled()
    expect(h.floor.current()).toBeNull()
  })
  it('nothing open -> "Nothing is waiting for a yes."', async () => {
    const h = makeDeps()
    expect(await confirmAgentActionTool(h.deps, 'yes')).toBe('Nothing is waiting for a yes.')
  })
  it('a question on the floor is not an action: nothing to confirm', async () => {
    const h = makeDeps()
    h.floor.open('question', 'q1')
    expect(await confirmAgentActionTool(h.deps, 'yes')).toBe('Nothing is waiting for a yes.')
    expect(h.broker.confirm).not.toHaveBeenCalled()
  })
  const refusals: Array<[string, Partial<VoiceActionDeps>]> = [
    ['not owner', { currentPerson: () => ({ id: 'other', isNew: false }) }],
    ['stale voice', { speakerFresh: () => false }],
    ['continuous', { continuous: () => true }],
    ['no owner', { ownerId: () => null }],
    ['unknown speaker', { currentPerson: () => undefined }],
    ['no speaker engine', { speakerAvailable: () => false }],
  ]
  for (const [label, over] of refusals) {
    it(`refuses (${label}) and leaves the pending action open`, async () => {
      const h = makeDeps(over)
      const id = open(h)
      const out = await confirmAgentActionTool(h.deps, 'yes')
      expect(out).not.toBe('Sent.')
      expect(out.length).toBeGreaterThan(10)
      expect(h.broker.confirm).not.toHaveBeenCalled()
      expect(h.broker.cancel).not.toHaveBeenCalled()
      expect(h.floor.current()?.id).toBe(id)
    })
  }
  it('voiceApprovals off disables voice confirms with a tap hint', async () => {
    const h = makeDeps({ voiceApprovals: () => false })
    open(h)
    expect(await confirmAgentActionTool(h.deps, 'yes')).toBe('Tap Send in the notch instead.')
    expect(h.broker.confirm).not.toHaveBeenCalled()
  })
  it('an expired action speaks the broker message', async () => {
    const h = makeDeps()
    open(h)
    h.broker.confirm.mockResolvedValueOnce({ ok: false, reason: 'expired', message: 'That one has expired.' })
    expect(await confirmAgentActionTool(h.deps, 'yes')).toBe('That one has expired.')
    expect(h.floor.current()).toBeNull()
  })
  it('typing refusal is spoken with the send-anyway offer, then "send anyway" re-proposes with anyway', async () => {
    const h = makeDeps()
    open(h)
    h.broker.confirm.mockResolvedValueOnce({ ok: false, reason: 'typing', message: "You seem to be typing in that tab — I didn't send it." })
    const first = await confirmAgentActionTool(h.deps, 'yes')
    expect(first).toContain("I didn't send it")
    expect(first).toMatch(/send anyway/i)
    const second = await confirmAgentActionTool(h.deps, 'send anyway')
    expect(h.broker.propose).toHaveBeenLastCalledWith({ type: 'send', sessionKey: 's1', text: 'hi', anyway: true }, 'voice')
    expect(second).toBe('Sent.')
    expect(h.broker.confirm).toHaveBeenCalledTimes(2)
    // used up: a second "send anyway" has nothing to act on
    expect(await confirmAgentActionTool(h.deps, 'send anyway')).toBe('Nothing is waiting for a yes.')
  })
  it('"send anyway" with a pending send re-proposes and cancels the old one', async () => {
    const h = makeDeps()
    const id = open(h)
    await confirmAgentActionTool(h.deps, 'send anyway')
    expect(h.broker.cancel).toHaveBeenCalledWith(id)
    expect(h.broker.propose).toHaveBeenLastCalledWith({ type: 'send', sessionKey: 's1', text: 'hi', anyway: true }, 'voice')
  })
  it('"send anyway" on a non-send action is refused and leaves it open', async () => {
    const h = makeDeps()
    const id = open(h, { type: 'resume', sessionKey: 's1' })
    expect(await confirmAgentActionTool(h.deps, 'send anyway')).toMatch(/only applies to a message/i)
    expect(h.floor.current()?.id).toBe(id)
  })
  it('send anyway is owner-checked too', async () => {
    const h = makeDeps()
    open(h)
    h.broker.confirm.mockResolvedValueOnce({ ok: false, reason: 'typing', message: 'typing' })
    await confirmAgentActionTool(h.deps, 'yes')
    const h2 = { ...h.deps, speakerFresh: () => false }
    const out = await confirmAgentActionTool(h2, 'send anyway')
    expect(out).not.toBe('Sent.')
    expect(h.broker.propose).toHaveBeenCalledTimes(1)
  })
  it('bad decision', async () => {
    expect(await confirmAgentActionTool(makeDeps().deps, 'maybe')).toBe('Say yes, no or send anyway.')
  })

  const typingThenMemo = async (h: ReturnType<typeof makeDeps>) => {
    open(h)
    h.broker.confirm.mockResolvedValueOnce({ ok: false, reason: 'typing', message: 'typing' })
    await confirmAgentActionTool(h.deps, 'yes')
  }
  it('M1: re-sending the same text successfully clears the memo, so "send anyway" cannot duplicate it', async () => {
    const h = makeDeps()
    await typingThenMemo(h)
    agentActionTool(h.deps, { action: 'send', session: 'fix login', message: 'hi' })
    expect(await confirmAgentActionTool(h.deps, 'yes')).toBe('Sent.')
    const proposals = h.broker.propose.mock.calls.length
    expect(await confirmAgentActionTool(h.deps, 'send anyway')).toBe('Nothing is waiting for a yes.')
    expect(h.broker.propose).toHaveBeenCalledTimes(proposals)
    expect(h.broker.confirm).toHaveBeenCalledTimes(2)
  })
  it('M1: "no" and a new agent_action clear the memo', async () => {
    const h = makeDeps()
    await typingThenMemo(h)
    agentActionTool(h.deps, { action: 'resume', session: 'fix login' })
    await confirmAgentActionTool(h.deps, 'no')
    expect(await confirmAgentActionTool(h.deps, 'send anyway')).toBe('Nothing is waiting for a yes.')
  })
  it('the memo expires after 60 s', async () => {
    let t = 1000
    const h = makeDeps({ now: () => t })
    await typingThenMemo(h)
    t += 60_001
    expect(await confirmAgentActionTool(h.deps, 'send anyway')).toBe('Nothing is waiting for a yes.')
    const h2 = makeDeps({ now: () => t })
    await typingThenMemo(h2)
    t += 59_000
    expect(await confirmAgentActionTool(h2.deps, 'send anyway')).toBe('Sent.')
  })
  it('L1: a question holding the floor refuses the retry without losing the memo', async () => {
    const h = makeDeps()
    await typingThenMemo(h)
    h.floor.open('question', 'q1')
    const calls = h.broker.propose.mock.calls.length
    expect(await confirmAgentActionTool(h.deps, 'send anyway')).toMatch(/question/i)
    expect(h.broker.propose).toHaveBeenCalledTimes(calls)
    h.floor.close('q1')
    expect(await confirmAgentActionTool(h.deps, 'send anyway')).toBe('Sent.')
  })
  it('L2: agent_action sweeps expired actions before checking the floor', () => {
    const h = makeDeps()
    h.floor.open('action', 'old')
    h.broker.pending.mockImplementationOnce(() => { h.floor.close('old'); return [] })
    expect(agentActionTool(h.deps, { action: 'resume', session: 'fix login' })).toBe('S:resume — okay?')
  })
  it('L3: the original is cancelled only after the anyway re-propose succeeded', async () => {
    const h = makeDeps()
    const id = open(h)
    h.broker.propose.mockReturnValueOnce({ ok: false, reason: 'disabled', message: 'Turn it on.' } as never)
    expect(await confirmAgentActionTool(h.deps, 'send anyway')).toBe('Turn it on.')
    expect(h.broker.cancel).not.toHaveBeenCalled()
    expect(h.floor.current()?.id).toBe(id)
  })
  it('L5: refusals name the control for the pending action', async () => {
    const h = makeDeps({ speakerFresh: () => false })
    open(h, { type: 'resume', sessionKey: 's1' })
    const out = await confirmAgentActionTool(h.deps, 'yes')
    expect(out).toContain('tap Resume in the notch')
    expect(out).not.toContain('Approve')
    const h2 = makeDeps({ voiceApprovals: () => false })
    open(h2, { type: 'handoff', fromKey: 's1', toAgent: 'claude' })
    expect(await confirmAgentActionTool(h2.deps, 'yes')).toBe('Tap Hand off in the notch instead.')
  })
})

describe('C1: a voice answer counts only when the owner spoke after the readback', () => {
  it('same-turn self-confirm is refused: the owner utterance came before the proposal', async () => {
    let t = 1000
    let heard: number | null = 900 // "tell Claude in yuri to run tests" — the request itself
    const h = makeDeps({ now: () => t, lastOwnerUtteranceAt: () => heard })
    expect(agentActionTool(h.deps, { action: 'send', session: 'fix login', message: 'run tests' })).toBe('S:send — okay?')
    t = 1200
    expect(await confirmAgentActionTool(h.deps, 'yes')).toBe('Say yes after I read it back.')
    expect(await confirmAgentActionTool(h.deps, 'no')).toBe('Say yes after I read it back.')
    expect(h.broker.confirm).not.toHaveBeenCalled()
    expect(h.broker.cancel).not.toHaveBeenCalled()
    expect(h.floor.current()?.id).toBe('act-1')
    heard = 1000 // same millisecond as the proposal: not after it
    expect(await confirmAgentActionTool(h.deps, 'yes')).toBe('Say yes after I read it back.')
    heard = null // the latest utterance was not the owner's
    expect(await confirmAgentActionTool(h.deps, 'yes')).toBe('Say yes after I read it back.')
    expect(h.broker.confirm).not.toHaveBeenCalled()
  })
  it('an owner utterance after the readback is accepted', async () => {
    let t = 1000
    let heard: number | null = 900
    const h = makeDeps({ now: () => t, lastOwnerUtteranceAt: () => heard })
    agentActionTool(h.deps, { action: 'send', session: 'fix login', message: 'run tests' })
    t = 3000
    heard = 2500
    expect(await confirmAgentActionTool(h.deps, 'yes')).toBe('Sent.')
    expect(h.broker.confirm).toHaveBeenCalledWith('act-1')
  })
  it('"send anyway" needs an owner utterance after the typing refusal', async () => {
    let t = 1000
    let heard: number | null = 1500
    const h = makeDeps({ now: () => t, lastOwnerUtteranceAt: () => heard })
    agentActionTool(h.deps, { action: 'send', session: 'fix login', message: 'hi' })
    t = 2000
    h.broker.confirm.mockResolvedValueOnce({ ok: false, reason: 'typing', message: 'typing' })
    await confirmAgentActionTool(h.deps, 'yes') // memo at 2000
    t = 2100
    expect(await confirmAgentActionTool(h.deps, 'send anyway')).toBe('Say yes after I read it back.')
    expect(h.broker.propose).toHaveBeenCalledTimes(1)
    heard = 2050
    expect(await confirmAgentActionTool(h.deps, 'send anyway')).toBe('Sent.')
  })
  it('"send anyway" on a pending send needs an utterance after that proposal', async () => {
    let t = 1000
    const h = makeDeps({ now: () => t, lastOwnerUtteranceAt: () => 900 })
    agentActionTool(h.deps, { action: 'send', session: 'fix login', message: 'hi' })
    t = 1100
    expect(await confirmAgentActionTool(h.deps, 'send anyway')).toBe('Say yes after I read it back.')
    expect(h.broker.propose).toHaveBeenCalledTimes(1)
  })
})

describe('I1: voice proposals are tagged and read back in full or pointed at the notch', () => {
  it('proposes with origin voice', () => {
    const h = makeDeps()
    agentActionTool(h.deps, { action: 'send', session: 'fix login', message: 'hi' })
    expect(h.broker.propose).toHaveBeenLastCalledWith({ type: 'send', sessionKey: 's1', text: 'hi' }, 'voice')
  })
  it('a long summary is shortened aloud and says the full text is in the notch', () => {
    const h = makeDeps()
    const long = `Hand off Claude Code "Fix login" to OpenCode:\nHanded off from Claude Code (x):\n\n${'word '.repeat(100)}`
    h.broker.propose.mockImplementationOnce((a: AgentAction) => ({ ok: true as const, pending: { id: 'act-9', action: a, summary: long, origin: 'voice' as const, createdAt: 0, expiresAt: 1 } }))
    const out = agentActionTool(h.deps, { action: 'handoff', session: 'fix login', agent: 'opencode' })
    expect(out).toBe('Hand off Claude Code "Fix login" to OpenCode — the full text is in the notch. Okay?')
  })
  it('a long single-line send is cut at a word and points at the notch', () => {
    const h = makeDeps()
    const long = `Send to Claude Code (Fix login): ${'abc '.repeat(100)}`
    h.broker.propose.mockImplementationOnce((a: AgentAction) => ({ ok: true as const, pending: { id: 'act-9', action: a, summary: long, origin: 'voice' as const, createdAt: 0, expiresAt: 1 } }))
    const out = agentActionTool(h.deps, { action: 'send', session: 'fix login', message: 'x' })
    expect(out.endsWith('… — the full text is in the notch. Okay?')).toBe(true)
    expect(out.length).toBeLessThanOrEqual(260)
  })
})
