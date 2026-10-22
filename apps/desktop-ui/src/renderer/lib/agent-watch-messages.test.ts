import { beforeEach, describe, expect, it } from 'vitest'
import { useAgentWatchStore } from '../stores/agent-watch'
import { applyAgentMessage } from './agent-watch-messages'

const st = () => useAgentWatchStore.getState()
const pending = { id: 'a1', action: { type: 'send', sessionKey: 'claude:s1', text: 'hi' }, summary: 's', text: 'hi', createdAt: 1, expiresAt: 2 }

describe('applyAgentMessage', () => {
  beforeEach(() => st().reset())

  it('ignores what it does not own and malformed input', () => {
    expect(applyAgentMessage({ type: 'audio' })).toBe(false)
    expect(applyAgentMessage({ type: 'agent_action_pending' })).toBe(true)
    expect(applyAgentMessage({ type: 'agent_ask', id: 5 })).toBe(true)
    expect(st().pendingActions).toEqual({})
    expect(st().asks).toEqual({})
  })

  it('agent_watch_status carries the status and the iterm state', () => {
    applyAgentMessage({ type: 'agent_watch_status', status: { claude: { installed: 'installed', detected: true } }, iterm: 'denied' })
    expect(st().status?.claude.installed).toBe('installed')
    expect(st().iterm).toBe('denied')
    applyAgentMessage({ type: 'agent_watch_status', status: {}, iterm: 'bogus' })
    expect(st().iterm).toBe('unknown')
  })

  it('pending / result / resolved flow', () => {
    applyAgentMessage({ type: 'agent_action_pending', pending })
    expect(Object.keys(st().pendingActions)).toEqual(['a1'])
    applyAgentMessage({ type: 'agent_action_result', id: 'a1', ok: false, reason: 'typing', message: 'typing' })
    expect(st().lastResult).toMatchObject({ ok: false, reason: 'typing', action: { text: 'hi' } })
    applyAgentMessage({ type: 'agent_action_resolved', id: 'a1', ok: true, message: 'Sent.', result: {} })
    expect(st().pendingActions).toEqual({})
    expect(st().lastResult).toMatchObject({ id: 'a1', ok: true, message: 'Sent.' })
  })

  it('a propose answer carries its pending action', () => {
    applyAgentMessage({ type: 'agent_action_result', ok: true, pending, message: 's' })
    expect(Object.keys(st().pendingActions)).toEqual(['a1'])
  })

  it('asks, transcript, reach plan and reach result', () => {
    applyAgentMessage({ type: 'agent_ask', id: 'q1', agent: 'claude', question: 'ok?' })
    expect(st().asks.q1.question).toBe('ok?')
    applyAgentMessage({ type: 'agent_ask_resolved', id: 'q1' })
    expect(st().asks).toEqual({})
    applyAgentMessage({ type: 'agent_transcript', sessionKey: 'claude:s1', entries: [{ role: 'user', text: 'a' }] })
    expect(st().transcripts['claude:s1']).toHaveLength(1)
    applyAgentMessage({ type: 'agent_reach_plan', agent: 'claude', plan: { file: '/f', alreadyInstalled: false, summary: ['x'] } })
    applyAgentMessage({ type: 'agent_reach_plan', agent: 'opencode', plan: null })
    expect(st().reachPlans.claude?.summary).toEqual(['x'])
    expect(st().reachPlans.opencode).toBeNull()
    applyAgentMessage({ type: 'agent_reach_result', agent: 'claude', action: 'install', ok: true, message: 'Installed.' })
    expect(st().reachResult).toMatchObject({ agent: 'claude', ok: true })
  })

  it('agent_recent keeps well-formed rows only, in the daemon order, and replaces the list', () => {
    expect(applyAgentMessage({
      type: 'agent_recent',
      sessions: [
        { agent: 'claude', sessionId: 's1', title: 'A', cwd: '/w', updatedAt: 5 },
        { agent: 'nope', sessionId: 's2', title: 'B', updatedAt: 4 },
        { agent: 'opencode', sessionId: 5, title: 'C', updatedAt: 3 },
        { agent: 'antigravity', sessionId: 's4', title: 'D', updatedAt: 2 },
        { agent: 'hermes', sessionId: 's5', title: 'E', updatedAt: 1 },
        'junk',
      ],
    })).toBe(true)
    expect(st().recent.map((r) => r.sessionId)).toEqual(['s1', 's4', 's5'])
    applyAgentMessage({ type: 'agent_recent', sessions: [] })
    expect(st().recent).toEqual([])
    applyAgentMessage({ type: 'agent_recent' })
    expect(st().recent).toEqual([])
  })
})
