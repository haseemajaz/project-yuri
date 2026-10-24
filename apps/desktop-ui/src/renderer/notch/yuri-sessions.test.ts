import { describe, expect, it } from 'vitest'
import type { JobView } from '../stores/jobs'
import type { ApprovalRequest } from '../stores/permissions'
import type { TaskViewUI } from '../stores/routines'
import { approvalToRequest, headerLine, toYuriSessions, voiceButton, yuriSessionsFor } from './yuri-sessions'
import { splitPending } from './approval-batch'

const NOW = 10_000_000
const MIN = 60_000

function job(over: Partial<JobView> = {}): JobView {
  return { id: 'j1', agent: 'opencode', task: 'Refactor the routine runner', status: 'running', startTime: NOW - 5 * MIN, output: '', ...over }
}
function approval(over: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return { id: 'p1', sessionId: 's', directory: '/x', kind: 'bash', patterns: ['pnpm test'], always: [], action: 'wants to run a command', askedAt: NOW, ...over }
}
const none = { jobs: [] as JobView[], tasks: [] as TaskViewUI[], approvals: [] as ApprovalRequest[], now: NOW }

describe('toYuriSessions', () => {
  it('maps an antigravity job to the antigravity agent', () => {
    const [s] = toYuriSessions({ ...none, jobs: [job({ agent: 'antigravity' })] })
    expect(s.agent).toBe('antigravity')
  })

  it('shows a running job as a working session of Yuri', () => {
    const [s] = toYuriSessions({ ...none, jobs: [job()] })
    expect(s).toMatchObject({ id: 'job:j1', source: 'yuri', agent: 'opencode', state: 'working', name: 'Refactor the routine runner', pending: [] })
  })

  it('keeps a finished job for 30 minutes, then drops it', () => {
    const recent = job({ id: 'a', status: 'completed', endTime: NOW - 5 * MIN })
    const old = job({ id: 'b', status: 'completed', endTime: NOW - 31 * MIN })
    const failed = job({ id: 'c', status: 'failed', endTime: NOW - MIN })
    const cancelled = job({ id: 'd', status: 'cancelled', endTime: NOW - MIN })
    const states = toYuriSessions({ ...none, jobs: [recent, old, failed, cancelled] }).map((s) => [s.id, s.state])
    expect(states).toEqual([['job:a', 'done'], ['job:c', 'error']])
  })

  it("attaches a job's approval to that job, which then asks", () => {
    const [s] = toYuriSessions({ ...none, jobs: [job()], approvals: [approval({ job: { id: 'j1', agent: 'opencode', task: 't' } })] })
    expect(s.state).toBe('asks')
    expect(s.pending.map((r) => r.id)).toEqual(['p1'])
    expect(s.pending[0].choices.map((c) => c.id)).toEqual(['once', 'reject'])
  })

  it("keeps a job's subagent-session approvals out of the parent session's batch", () => {
    const j = { id: 'j1', agent: 'opencode', task: 't' }
    const [s] = toYuriSessions({
      ...none,
      jobs: [job()],
      approvals: [
        approval({ id: 'p1', sessionId: 'parent', job: j, askedAt: NOW + 1 }),
        approval({ id: 'c1', sessionId: 'child', job: j, askedAt: NOW + 2 }),
        approval({ id: 'p2', sessionId: 'parent', job: j, askedAt: NOW + 3 }),
      ],
    })
    const { batches, single } = splitPending(s.pending)
    expect(batches.map((b) => b.map((r) => r.id))).toEqual([['p1', 'p2']])
    expect(single.map((r) => r.id)).toEqual(['c1'])
  })

  it("batches a job session's connector write with that session's own asks", () => {
    const j = { id: 'j1', agent: 'opencode', task: 't' }
    const [s] = toYuriSessions({
      ...none,
      jobs: [job()],
      approvals: [
        approval({ id: 'per_1', sessionId: 'ses_job', job: j, askedAt: NOW + 1 }),
        approval({ id: 'yuri-conn-1', sessionId: 'ses_job', job: j, who: 'opencode', kind: 'connector_write', askedAt: NOW + 2 }),
      ],
    })
    expect(splitPending(s.pending).batches.map((b) => b.map((r) => r.id))).toEqual([['per_1', 'yuri-conn-1']])
  })

  it('never batches a routine allow-changes approval with her other ones', () => {
    const out = toYuriSessions({
      ...none,
      approvals: [
        approval({ id: 'yuri-1', sessionId: '', who: 'Yuri', kind: 'write_outside_projects', askedAt: NOW + 1 }),
        approval({ id: 'yuri-2', sessionId: '', who: 'Yuri', kind: 'routine_allow_changes', askedAt: NOW + 2 }),
        approval({ id: 'yuri-3', sessionId: '', who: 'Yuri', kind: 'write_outside_projects', askedAt: NOW + 3 }),
      ],
    })
    const all = out.flatMap((s) => s.pending)
    const batches = out.flatMap((s) => splitPending(s.pending).batches)
    expect(batches.map((b) => b.map((r) => r.id))).toEqual([['yuri-1', 'yuri-3']])
    expect(all.map((r) => r.id).sort()).toEqual(['yuri-1', 'yuri-2', 'yuri-3'])
  })

  it('gives an approval with no job a session of its own', () => {
    const [s] = toYuriSessions({ ...none, approvals: [approval({ who: 'Yuri' })] })
    expect(s).toMatchObject({ agent: 'yuri', name: 'Yuri', state: 'asks' })
    expect(s.id.startsWith('approval:')).toBe(true)
  })

  it('puts several job-less approvals of one asker in ONE row, oldest first', () => {
    const job = { id: 'job_c1', agent: 'claude', task: 'fix it' }
    const out = toYuriSessions({
      ...none,
      approvals: [
        approval({ id: 'yuri-conn-2', sessionId: '', who: 'Claude Code', job, askedAt: NOW + 2 }),
        approval({ id: 'yuri-conn-1', sessionId: '', who: 'Claude Code', job, askedAt: NOW + 1 }),
        approval({ id: 'yuri-7', sessionId: '', who: 'Yuri', askedAt: NOW + 3 }),
      ],
    })
    expect(out.map((s) => s.pending.map((r) => r.id))).toEqual([['yuri-conn-1', 'yuri-conn-2'], ['yuri-7']])
    expect(out[0].name).toBe('Claude Code')
  })

  it("ignores a watched (aw-) approval — those belong to the user's own sessions", () => {
    expect(toYuriSessions({ ...none, approvals: [approval({ id: 'aw-1', who: 'Claude Code' })] })).toEqual([])
  })

  it('shows a running task', () => {
    const task: TaskViewUI = { id: 't1', label: 'Check the build', kind: 'interval', check: 'x', cadence: 'every 5 min', startedAt: NOW - MIN }
    expect(toYuriSessions({ ...none, tasks: [task] })[0]).toMatchObject({ id: 'task:t1', agent: 'yuri', state: 'working', activity: 'every 5 min' })
  })

  it('is empty when there is nothing (daemon down or idle)', () => {
    expect(toYuriSessions(none)).toEqual([])
  })
})

describe('approvalToRequest', () => {
  it('offers Always only when the approval allows it', () => {
    const r = approvalToRequest(approval({ always: ['pnpm *'] }))
    expect(r.choices).toEqual([
      { id: 'once', label: 'Yes', primary: true },
      { id: 'always', label: 'Always' },
      { id: 'reject', label: 'No' },
    ])
    expect(r).toMatchObject({ title: 'wants to run a command', detail: 'pnpm test', kind: 'approval' })
  })
})

describe('headerLine', () => {
  it('says plainly when the daemon is not running, whatever the voice state', () => {
    expect(headerLine('down', 'listening')).toBe("Yuri's daemon isn't running")
    expect(headerLine('connecting', undefined)).toBe('Connecting…')
    expect(headerLine('up', 'listening')).toBe('Listening')
    expect(headerLine('up', 'disconnected')).toBe('Voice off · click her to talk')
  })
})

describe('yuriSessionsFor (review #5)', () => {
  it('shows nothing of Yuri while the daemon link is not up, so no stale card can be answered', () => {
    const input = { ...none, jobs: [job()], approvals: [approval()] }
    expect(yuriSessionsFor('down', input)).toEqual([])
    expect(yuriSessionsFor('connecting', input)).toEqual([])
    expect(yuriSessionsFor('up', input)).toHaveLength(2)
  })
})

describe('voiceButton', () => {
  it('offers Connect voice while voice is off, and only with the daemon up', () => {
    expect(voiceButton('up', 'disconnected')).toEqual({ label: 'Connect voice', on: false, disabled: false })
    expect(voiceButton('down', 'disconnected')).toEqual({ label: 'Connect voice', on: false, disabled: true })
    expect(voiceButton('connecting', undefined)).toEqual({ label: 'Connect voice', on: false, disabled: true })
  })
  it('says Connecting… while it starts (a click stops it) and Disconnect once on', () => {
    expect(voiceButton('up', 'connecting')).toEqual({ label: 'Connecting…', on: true, disabled: false })
    for (const s of ['listening', 'speaking', 'watching'] as const) {
      expect(voiceButton('up', s)).toEqual({ label: 'Disconnect', on: true, disabled: false })
    }
  })
})
