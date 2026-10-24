import { describe, expect, it } from 'vitest'
import type { PendingRequest } from '@yuri/agent-watch'
import { approvalBatch, batchKey, splitPending, withGroup } from './approval-batch'
import { approvalGroupKey } from '../lib/approval-groups'

const yes = { id: 'once', label: 'Yes', primary: true }
const no = { id: 'reject', label: 'No' }
const appr = (id: string, askedAt: number, group?: string): PendingRequest => {
  const r: PendingRequest = { id, kind: 'approval', title: 'wants to run a command', detail: `cmd ${id}`, choices: [yes, no], askedAt }
  return group === undefined ? r : withGroup(r, group)
}
const question = (id: string, askedAt: number): PendingRequest => ({ id, kind: 'question', title: 'Which?', choices: [], askedAt })
const releaseOnly = (id: string, askedAt: number): PendingRequest => ({
  id, kind: 'approval', title: 'x', choices: [{ id: 'release', label: 'Answer in iTerm ↗' }], askedAt,
})

describe('approvalBatch', () => {
  it('lists the approvals that can be answered with once/reject, oldest first', () => {
    expect(approvalBatch([appr('b', 2), question('q', 0), appr('a', 1), releaseOnly('r', 3)]).map((r) => r.id)).toEqual(['a', 'b'])
  })
})

describe('splitPending', () => {
  it('groups two or more answerable approvals into one batch and leaves the rest as single cards', () => {
    const out = splitPending([appr('a', 1), question('q', 2), appr('b', 3)])
    expect(out.batches.map((b) => b.map((r) => r.id))).toEqual([['a', 'b']])
    expect(out.single.map((r) => r.id)).toEqual(['q'])
  })

  it('keeps a lone approval as a normal card', () => {
    const out = splitPending([appr('a', 1), question('q', 2)])
    expect(out.batches).toEqual([])
    expect(out.single.map((r) => r.id)).toEqual(['a', 'q'])
  })

  it('batches by approval group, so one row can hold two batches (a job and its subagent session)', () => {
    const out = splitPending([appr('p1', 1, 'opencode|s:parent'), appr('c1', 2, 'opencode|s:child'), appr('p2', 3, 'opencode|s:parent'), appr('c2', 4, 'opencode|s:child')])
    expect(out.batches.map((b) => b.map((r) => r.id))).toEqual([['p1', 'p2'], ['c1', 'c2']])
  })

  it('never batches a request whose group is its own (a deliberate yes)', () => {
    const out = splitPending([appr('a', 1, 'Yuri'), appr('solo', 2, 'Yuri|id:solo'), appr('b', 3, 'Yuri')])
    expect(out.batches.map((b) => b.map((r) => r.id))).toEqual([['a', 'b']])
    expect(out.single.map((r) => r.id)).toEqual(['solo'])
  })
})

describe('over_budget approvals', () => {
  it('are never batched, even two from the same job', () => {
    const key = (id: string) => approvalGroupKey({ id, sessionId: '', kind: 'over_budget', who: 'Yuri', job: { id: 'job_1' } })
    const out = splitPending([appr('yuri-1', 1, key('yuri-1')), appr('yuri-2', 2, key('yuri-2'))])
    expect(out.batches).toEqual([])
    expect(out.single.map((r) => r.id)).toEqual(['yuri-1', 'yuri-2'])
  })
})

describe('batchKey', () => {
  it('stays the same for the life of the group, also when its oldest row resolves', () => {
    const before = splitPending([appr('a', 1, 'opencode|s:x'), appr('b', 2, 'opencode|s:x'), appr('c', 3, 'opencode|s:x')]).batches[0]
    const after = splitPending([appr('b', 2, 'opencode|s:x'), appr('c', 3, 'opencode|s:x')]).batches[0]
    expect(batchKey(after)).toBe(batchKey(before))
    expect(batchKey(before)).toBe('opencode|s:x')
  })
})
