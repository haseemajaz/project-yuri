import { beforeEach, describe, expect, it } from 'vitest'
import { approvalWho, pendingApprovals, usePermissionsStore, type ApprovalRequest } from './permissions'

const req = (id: string, askedAt: number, job?: ApprovalRequest['job']): ApprovalRequest => ({
  id, sessionId: 's', directory: '/w', kind: 'external_directory', patterns: [], always: [], action: 'wants…', askedAt, job,
})

describe('permissions store', () => {
  beforeEach(() => usePermissionsStore.setState({ requests: {}, sending: {} }))

  it('lists pending approvals oldest first and drops resolved ones', () => {
    const s = usePermissionsStore.getState()
    s.add(req('b', 2)); s.add(req('a', 1))
    expect(pendingApprovals(usePermissionsStore.getState()).map((r) => r.id)).toEqual(['a', 'b'])
    s.markSending('a')
    s.resolve('a')
    const after = usePermissionsStore.getState()
    expect(pendingApprovals(after).map((r) => r.id)).toEqual(['b'])
    expect(after.sending.a).toBeUndefined()
  })

  it('replaces everything on a snapshot', () => {
    usePermissionsStore.getState().add(req('old', 1))
    usePermissionsStore.getState().snapshot([req('new', 2)])
    expect(Object.keys(usePermissionsStore.getState().requests)).toEqual(['new'])
  })

  it('names who is asking', () => {
    expect(approvalWho(req('x', 1, { id: 'job_b6569989', agent: 'opencode', task: 't' }))).toBe('opencode job b656')
    expect(approvalWho(req('x', 1))).toBe('Her thinking')
    expect(approvalWho({ ...req('x', 1), sessionId: '', who: 'Yuri' })).toBe('Yuri')
  })
})
