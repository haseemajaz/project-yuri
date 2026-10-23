import { describe, expect, it } from 'vitest'
import { groupSessions, type NotchSession } from '@yuri/agent-watch'
import type { ApprovalRequest } from '../stores/permissions'
import type { WatchedRequestUI } from '../stores/agent-watch'
import { approvalChoices, userSessionsWithRequests } from './user-sessions'

const session = (id: string, over: Partial<NotchSession> = {}): NotchSession => ({
  id, agent: 'claude', source: 'user', name: 'repo', folder: '/w', state: 'working', pending: [], startedAt: 1, updatedAt: 5, ...over,
})
const approval = (id: string, sessionId: string, over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id, sessionId, directory: '/w', kind: 'agent', patterns: ['rm -rf x'], always: ['rm -rf x'], target: 'rm -rf x',
  action: 'wants to use Bash', askedAt: 10, who: 'Claude Code', ...over,
})
const question = (id: string, sessionId: string): WatchedRequestUI => ({
  id, agent: 'opencode', who: 'OpenCode', sessionId, kind: 'question', title: 'Which one?', canAnswer: true, canAlways: false,
  questions: [{ question: 'Which one?', options: ['a', 'b'], multiSelect: false }], askedAt: 11,
})

describe('approvalChoices', () => {
  it('offers once, always, no and terminal when answerable with always', () => {
    const c = approvalChoices({ canAnswer: true, canAlways: true })
    expect(c.map((x) => x.id)).toEqual(['once', 'always', 'reject', 'release'])
    expect(c.find((x) => x.primary)?.id).toBe('once')
  })
  it('drops always when it is not offered', () => {
    expect(approvalChoices({ canAnswer: true, canAlways: false }).map((x) => x.id)).toEqual(['once', 'reject', 'release'])
  })
  it('only points at the terminal when it cannot be answered here', () => {
    const c = approvalChoices({ canAnswer: false, canAlways: true })
    expect(c.map((x) => x.id)).toEqual(['release'])
    expect(c[0].label).toContain('iTerm')
    expect(c.some((x) => x.primary)).toBe(false)
  })
})

describe('userSessionsWithRequests', () => {
  it('attaches an aw- approval to its session and marks it asking', () => {
    const [s] = userSessionsWithRequests([session('claude:s1')], [approval('aw-1', 's1')], [])
    expect(s.state).toBe('asks')
    expect(s.pending[0]).toMatchObject({ id: 'aw-1', kind: 'approval', title: 'wants to use Bash' })
    expect(s.pending[0].choices.map((c) => c.id)).toEqual(['once', 'always', 'reject', 'release'])
    expect(s.updatedAt).toBe(10)
  })
  it('attaches a question with its options and a terminal choice', () => {
    const [s] = userSessionsWithRequests([session('opencode:s2', { agent: 'opencode' })], [], [question('aw-2', 's2')])
    expect(s.pending[0]).toMatchObject({ id: 'aw-2', kind: 'question' })
    expect(s.pending[0].questions?.[0].options).toEqual(['a', 'b'])
    expect(s.pending[0].choices.map((c) => c.id)).toEqual(['release'])
  })
  it('ignores approvals that are not watched ones and does not mutate its input', () => {
    const input = [session('claude:s1')]
    const out = userSessionsWithRequests(input, [approval('yuri-1', 's1'), approval('perm-1', 's1')], [])
    expect(out[0].pending).toEqual([])
    userSessionsWithRequests(input, [approval('aw-1', 's1')], [])
    expect(input[0].pending).toEqual([])
  })
  it('makes a row named by who when the session is not known', () => {
    const out = userSessionsWithRequests([], [approval('aw-9', 'gone', { who: 'OpenCode' })], [])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ source: 'user', agent: 'opencode', name: 'OpenCode', state: 'asks' })
    expect(out[0].pending[0].id).toBe('aw-9')
  })
  it('puts several approvals of one unknown session in one row', () => {
    const out = userSessionsWithRequests([], [
      approval('aw-2', 'gone', { who: 'OpenCode', askedAt: 2 }),
      approval('aw-1', 'gone', { who: 'OpenCode', askedAt: 1 }),
      approval('aw-3', 'other', { who: 'OpenCode', askedAt: 3 }),
    ], [])
    expect(out.map((s) => s.pending.map((p) => p.id))).toEqual([['aw-1', 'aw-2'], ['aw-3']])
  })
  it('a Hermes approval row is a hermes agent named Hermes', () => {
    const out = userSessionsWithRequests([], [approval('aw-8', 'gone', { who: 'Hermes' })], [])
    expect(out[0]).toMatchObject({ agent: 'hermes', name: 'Hermes' })
  })
  it('puts the asking session first once grouped by attention', () => {
    const out = userSessionsWithRequests([session('claude:a', { updatedAt: 50 }), session('claude:b', { updatedAt: 1 })], [approval('aw-1', 'b')], [])
    const order = groupSessions(out).flatMap((g) => g.sessions.map((s) => s.id))
    expect(order).toEqual(['claude:b', 'claude:a'])
  })
  it('does not attach to a session of a different agent with the same id', () => {
    const out = userSessionsWithRequests([session('opencode:s1', { agent: 'opencode' })], [approval('aw-1', 's1', { who: 'Claude Code' })], [])
    expect(out.find((s) => s.id === 'opencode:s1')?.pending).toEqual([])
    expect(out).toHaveLength(2)
  })
})

describe('question release choice', () => {
  it('keeps "Answer in terminal" for a user agent but not for Yuri\'s own form', () => {
    const out = userSessionsWithRequests([], [], [question('aw-q', 's1'), { ...question('yuri-form-frm_1', 's2'), who: 'Yuri' }])
    const pend = (id: string) => out.flatMap((s) => s.pending).find((p) => p.id === id)!
    expect(pend('aw-q').choices.map((c) => c.id)).toEqual(['release'])
    expect(pend('yuri-form-frm_1').choices).toEqual([])
  })
})
