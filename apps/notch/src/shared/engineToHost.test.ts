import { describe, expect, it } from 'vitest'
import type { NotchSession } from '@yuri/agent-watch'
import { approvalChoices, attachRequests, planToHost, requestToPending, standaloneStatus, statusToHost, type WireRequest } from './engineToHost'

const session = (over: Partial<NotchSession> = {}): NotchSession => ({
  id: 'claude:s1', agent: 'claude', source: 'user', name: 'repo', state: 'working', pending: [], startedAt: 1, updatedAt: 1, sessionId: 's1', ...over,
})
const approval = (over: Partial<WireRequest> = {}): WireRequest => ({
  id: 'aw-1', agent: 'claude', sessionId: 's1', cwd: '/tmp/repo', kind: 'approval', title: 'Bash', detail: 'ls', canAnswer: true, canAlways: true, askedAt: 100, ...over,
})

describe('approvalChoices', () => {
  it('offers Yes / Always / No / terminal when answerable', () => {
    expect(approvalChoices({ canAnswer: true, canAlways: true }).map((c) => c.id)).toEqual(['once', 'always', 'reject', 'release'])
    expect(approvalChoices({ canAnswer: true, canAlways: false }).map((c) => c.id)).toEqual(['once', 'reject', 'release'])
  })
  it('only points at the terminal when it cannot answer', () => {
    expect(approvalChoices({ canAnswer: false, canAlways: false }).map((c) => c.id)).toEqual(['release'])
  })
})

describe('requestToPending', () => {
  it('maps an approval with its detail and choices', () => {
    const p = requestToPending(approval())
    expect(p).toMatchObject({ id: 'aw-1', kind: 'approval', title: 'Bash', detail: 'ls', askedAt: 100 })
    expect(p.choices[0]).toMatchObject({ id: 'once', primary: true })
  })
  it('maps a question to its first question text and the terminal choice', () => {
    const q = { question: 'Which?', options: ['a', 'b'], multiSelect: false }
    const p = requestToPending(approval({ kind: 'question', title: 'x', questions: [q], canAlways: false }))
    expect(p.title).toBe('Which?')
    expect(p.questions).toEqual([q])
    expect(p.choices.map((c) => c.id)).toEqual(['release'])
  })
})

describe('attachRequests', () => {
  it('attaches to the matching session and marks it asking, without mutating the input', () => {
    const input = [session()]
    const out = attachRequests(input, [approval()])
    expect(out[0].state).toBe('asks')
    expect(out[0].pending.map((r) => r.id)).toEqual(['aw-1'])
    expect(input[0].pending).toEqual([])
    expect(input[0].state).toBe('working')
  })
  it('gives a request with no known session a row of its own', () => {
    const out = attachRequests([], [approval({ agent: 'opencode', sessionId: 'zz' })])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ id: 'aw:aw-1', agent: 'opencode', source: 'user', state: 'asks', folder: '/tmp/repo' })
  })
  it('orders pending oldest first', () => {
    const out = attachRequests([session()], [approval({ id: 'aw-2', askedAt: 200 }), approval({ id: 'aw-1', askedAt: 100 })])
    expect(out[0].pending.map((r) => r.id)).toEqual(['aw-1', 'aw-2'])
    expect(out[0].updatedAt).toBe(200)
  })
})

describe('statusToHost / planToHost', () => {
  it('drops reachYuri and fills watch-only capabilities when the engine sent none', () => {
    const s = statusToHost({
      claude: { installed: 'installed', detected: true, version: '2' },
      opencode: { installed: 'not_installed', detected: false },
      antigravity: { installed: 'outdated', detected: true },
      hermes: { installed: 'not_installed', detected: false },
    })
    expect(s.claude).toMatchObject({ installed: 'installed', version: '2' })
    expect(s.claude.capabilities).toEqual({ watch: true, approve: false, send: false, launch: false, reachYuri: false })
    expect('reachYuri' in s.claude).toBe(false)
  })
  it('keeps capabilities the engine reported, but never reachYuri (no Yuri here)', () => {
    const caps = { watch: true, approve: true, send: 'iterm' as const, launch: true, reachYuri: true }
    const s = statusToHost({
      claude: { installed: 'installed', detected: true, capabilities: caps },
      opencode: { installed: 'installed', detected: true }, antigravity: { installed: 'installed', detected: true }, hermes: { installed: 'installed', detected: true },
    })
    expect(s.claude.capabilities).toEqual({ ...caps, reachYuri: false })
  })
  it('keeps just the summary and alreadyInstalled of a plan', () => {
    expect(planToHost({ file: '/x', alreadyInstalled: false, summary: ['a'] })).toEqual({ summary: ['a'], alreadyInstalled: false })
  })
})

describe('standaloneStatus', () => {
  it("OpenCode is not watched here (no OpencodeWatch): its row never claims built in", () => {
    const s = standaloneStatus({
      claude: { installed: 'installed', detected: true },
      opencode: { installed: 'built-in', detected: true, oldPlugin: true },
      antigravity: { installed: 'not_installed', detected: false },
      hermes: { installed: 'not_installed', detected: false },
    })
    expect(s.opencode).toMatchObject({ installed: 'not_running', detected: true, oldPlugin: true, note: 'OpenCode is watched only inside Yuri' })
    expect(s.claude.installed).toBe('installed')
  })
})
