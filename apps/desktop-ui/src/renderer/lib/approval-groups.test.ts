import { describe, expect, it } from 'vitest'
import type { ApprovalRequest } from '../stores/permissions'
import { approvalGroupKey, bulkReplies, groupApprovals, isSoloApproval } from './approval-groups'
import { APPROVAL_KEY_CASES } from './approval-group-keys.fixture'

const req = (id: string, askedAt: number, over: Partial<ApprovalRequest> = {}): ApprovalRequest => ({
  id, sessionId: '', directory: '/w', kind: 'bash', patterns: [], always: [], action: 'wants to run a command', askedAt, ...over,
})
const claudeJob = { id: 'job_aaaa1111', agent: 'claude', task: 'fix the tests' }

describe('approvalGroupKey', () => {
  // The daemon's copy (apps/daemon/src/approval-burst.ts) is asserted against the same table.
  it.each(APPROVAL_KEY_CASES)('$name', ({ req: r, key }) => {
    expect(approvalGroupKey(r)).toBe(key)
  })

  it('puts requests from the same session in one group', () => {
    expect(approvalGroupKey(req('per_1', 1, { sessionId: 'ses_a' }))).toBe(approvalGroupKey(req('per_2', 2, { sessionId: 'ses_a' })))
  })

  it('keeps two sessions of the same agent apart', () => {
    const a = req('aw-1', 1, { sessionId: 's1', who: 'Claude Code' })
    const b = req('aw-2', 2, { sessionId: 's2', who: 'Claude Code' })
    expect(approvalGroupKey(a)).not.toBe(approvalGroupKey(b))
  })

  it('keeps the same session id of two different agents apart', () => {
    expect(approvalGroupKey(req('aw-1', 1, { sessionId: 's1', who: 'Claude Code' })))
      .not.toBe(approvalGroupKey(req('aw-2', 1, { sessionId: 's1', who: 'OpenCode' })))
  })

  it('groups Claude Code job cards (no session id) by their job', () => {
    const a = req('yuri-conn-1', 1, { who: 'Claude Code', job: claudeJob })
    const b = req('yuri-conn-2', 2, { who: 'Claude Code', job: claudeJob })
    const other = req('yuri-conn-3', 3, { who: 'Claude Code', job: { ...claudeJob, id: 'job_bbbb2222' } })
    expect(approvalGroupKey(a)).toBe(approvalGroupKey(b))
    expect(approvalGroupKey(a)).not.toBe(approvalGroupKey(other))
  })

  it("groups Yuri's own direct tool approvals together", () => {
    expect(approvalGroupKey(req('yuri-1', 1, { who: 'Yuri' }))).toBe(approvalGroupKey(req('yuri-2', 2, { who: 'Yuri' })))
    expect(approvalGroupKey(req('yuri-1', 1, { who: 'Yuri' }))).not.toBe(approvalGroupKey(req('yuri-conn-9', 2, { who: 'Claude Code' })))
  })
})

describe('groupApprovals', () => {
  it('orders rows by askedAt and groups oldest first', () => {
    const groups = groupApprovals([
      req('b2', 40, { sessionId: 'b' }),
      req('a2', 30, { sessionId: 'a' }),
      req('b1', 20, { sessionId: 'b' }),
      req('a1', 10, { sessionId: 'a' }),
    ])
    expect(groups.map((g) => g.requests.map((r) => r.id))).toEqual([['a1', 'a2'], ['b1', 'b2']])
    expect(groups[0].key).toBe(approvalGroupKey(req('x', 0, { sessionId: 'a' })))
  })

  it('names the group by who is asking', () => {
    const [g] = groupApprovals([req('c1', 1, { who: 'Claude Code', job: claudeJob }), req('c2', 2, { who: 'Claude Code', job: claudeJob })])
    expect(g.who).toBe('Claude Code')
    expect(g.task).toBe('fix the tests')
  })

  it('never puts a request that needs a deliberate yes in a group', () => {
    const groups = groupApprovals([
      req('yuri-1', 1, { who: 'Yuri', kind: 'write_outside_projects' }),
      req('yuri-2', 2, { who: 'Yuri', kind: 'routine_allow_changes' }),
      req('yuri-3', 3, { who: 'Yuri', kind: 'write_outside_projects' }),
    ])
    expect(groups.map((g) => g.requests.map((r) => r.id))).toEqual([['yuri-1', 'yuri-3'], ['yuri-2']])
    expect(isSoloApproval({ kind: 'routine_allow_changes' })).toBe(true)
    expect(isSoloApproval({ kind: 'destructive_shell' })).toBe(true)
    expect(isSoloApproval({ kind: 'harness_proposal' })).toBe(true)
    expect(isSoloApproval({ kind: 'bash' })).toBe(false)
  })

  it('keeps connector writes with no known session apart', () => {
    const groups = groupApprovals([
      req('yuri-conn-1', 1, { who: 'Yuri', kind: 'connector_write' }),
      req('yuri-conn-2', 2, { who: 'Yuri', kind: 'connector_write' }),
    ])
    expect(groups).toHaveLength(2)
  })

  it('is empty for no requests', () => {
    expect(groupApprovals([])).toEqual([])
  })
})

describe('bulkReplies', () => {
  const [group] = groupApprovals([
    req('p2', 2, { sessionId: 's', always: ['git *'] }),
    req('p1', 1, { sessionId: 's' }),
    req('p3', 3, { sessionId: 's' }),
  ])

  it('answers every row once, never always', () => {
    expect(bulkReplies(group, 'once')).toEqual([
      { type: 'permission_reply', id: 'p1', reply: 'once' },
      { type: 'permission_reply', id: 'p2', reply: 'once' },
      { type: 'permission_reply', id: 'p3', reply: 'once' },
    ])
  })

  it('rejects every row', () => {
    expect(bulkReplies(group, 'reject').map((m) => m.reply)).toEqual(['reject', 'reject', 'reject'])
  })

  it('skips rows whose answer is already on its way', () => {
    expect(bulkReplies(group, 'once', { p2: true }).map((m) => m.id)).toEqual(['p1', 'p3'])
  })

  it('answers exactly the snapshot the user saw, not a row that arrived since', () => {
    expect(bulkReplies(group, 'once', {}, ['p1', 'p2']).map((m) => m.id)).toEqual(['p1', 'p2'])
    // A snapshot id that has since resolved is not answered again.
    expect(bulkReplies(group, 'reject', {}, ['p1', 'gone']).map((m) => m.id)).toEqual(['p1'])
  })
})
