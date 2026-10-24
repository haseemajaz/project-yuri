import { describe, expect, it } from 'vitest'
import { needsYou } from './needs-you'
import { at, routine, run } from './fixtures'
import type { ApprovalRequest } from '../../stores/permissions'
import type { WatchedRequestUI } from '../../stores/agent-watch'

const approval = (id: string, askedAt: number, over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id, sessionId: 's', directory: '/d', kind: 'shell', patterns: ['rm -rf x'], always: [], action: 'wants to run a command',
  askedAt, ...over,
})
const question = (id: string, askedAt: number): WatchedRequestUI =>
  ({ id, agent: 'claude', who: 'Claude Code', sessionId: 's', kind: 'question', title: 'Which branch?', canAnswer: true, canAlways: false, askedAt }) as WatchedRequestUI

describe('needsYou', () => {
  const now = at(15)
  it('orders approvals, questions, results; oldest first within each', () => {
    const items = needsYou({
      approvals: [approval('a2', 20, { who: 'Yuri' }), approval('a1', 10, { target: '/tmp/x' })],
      questions: [question('q2', 5), question('q1', 1)],
      routines: [routine({ lastRun: run({ id: 'run9', status: 'ready', finishedAt: at(8, 2), summary: '2 flagged\nmore' }) })],
      now,
    })
    expect(items.map((i) => i.id)).toEqual(['a1', 'a2', 'q1', 'q2', 'run9'])
    expect(items[0]).toMatchObject({ kind: 'approval', command: '/tmp/x', text: 'wants to run a command' })
    expect(items[1]).toMatchObject({ who: 'Yuri', command: 'rm -rf x' })
    expect(items[2]).toMatchObject({ kind: 'question', text: 'Which branch?', who: 'Claude Code' })
    expect(items[4]).toMatchObject({ kind: 'result', who: 'Inbox digest', text: '2 flagged' })
  })
  it('ignores results from other days and non-ready runs', () => {
    const items = needsYou({
      approvals: [], questions: [], now,
      routines: [
        routine({ lastRun: run({ status: 'ready', finishedAt: at(15) - 36 * 3600_000 }) }),
        routine({ lastRun: run({ status: 'delivered', finishedAt: at(8) }) }),
      ],
    })
    expect(items).toEqual([])
  })
})
