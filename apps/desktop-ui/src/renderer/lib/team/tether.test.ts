import { describe, expect, it } from 'vitest'
import { TETHER_MS, tetherActive } from './tether'

const task = { taskId: 't1', jobId: 'job_1', sessionId: 'ses_1', startedAt: 0, updatedAt: 0, stage: 'thinking' as const }

describe('tetherActive', () => {
  it('shows while Yuri hands the work over, then hides', () => {
    expect(tetherActive(task, [], 1000)).toBe(true)
    expect(tetherActive(task, [], TETHER_MS + 1)).toBe(false)
  })

  it('shows as the result comes back', () => {
    const done = { ...task, stage: 'done' as const, updatedAt: 60_000 }
    expect(tetherActive(done, [], 61_000)).toBe(true)
    expect(tetherActive(done, [], 60_000 + TETHER_MS + 1)).toBe(false)
  })

  it('shows when Yuri decides one of its requests herself, by job or session id', () => {
    const now = 100_000
    expect(tetherActive(task, [{ runId: 'job_1', at: now - 500, decision: 'allow' }], now)).toBe(true)
    expect(tetherActive(task, [{ runId: 'ses_1', at: now - 500, decision: 'deny' }], now)).toBe(true)
  })

  it('stays hidden for a request sent to the user, an old decision, or another run', () => {
    const now = 100_000
    expect(tetherActive(task, [{ runId: 'job_1', at: now - 500, decision: 'user' }], now)).toBe(false)
    expect(tetherActive(task, [{ runId: 'job_1', at: now - TETHER_MS - 1, decision: 'allow' }], now)).toBe(false)
    expect(tetherActive(task, [{ runId: 'job_2', at: now - 500, decision: 'allow' }], now)).toBe(false)
  })
})
