import { describe, expect, it } from 'vitest'
import { inMotion } from './in-motion'
import type { NotchSession } from '@yuri/agent-watch'
import type { JobInfo } from '../../stores/jobs'

const session = (over: Partial<NotchSession>): NotchSession =>
  ({ id: 's', agent: 'claude', source: 'user', name: 'api', state: 'working', pending: [], startedAt: 1, updatedAt: 1, ...over }) as NotchSession
const job = (over: Partial<JobInfo> = {}): JobInfo => ({ id: 'j1', agent: 'opencode', task: 'fix tests', status: 'running', startTime: 0, ...over })

describe('inMotion', () => {
  it('puts a Claude session with a pending approval first, as waiting', () => {
    const rows = inMotion({
      now: 7 * 60_000,
      jobs: [job()],
      sessions: [session({ id: 'idle', agent: 'hermes', state: 'idle' }), session({ id: 'w', pending: [{ id: 'p' } as never] })],
    })
    expect(rows[0]).toMatchObject({ id: 'w', initials: 'CC', tag: 'waiting' })
    expect(rows[1]).toMatchObject({ id: 'j1', initials: 'Y', name: 'fix tests', sub: 'Yuri · opencode job · 7m', tag: 'running' })
    expect(rows[2]).toMatchObject({ initials: 'HM', tag: 'idle' })
  })
  it('names rows by task (never the brief), skips finished jobs, yuri sessions and done sessions', () => {
    const rows = inMotion({
      now: 0,
      jobs: [job({ brief: 'Project context...', task: 'Tidy repo' }), job({ id: 'j2', status: 'completed' })],
      sessions: [session({ source: 'yuri' }), session({ state: 'done' })],
    })
    expect(rows.map((r) => r.name)).toEqual(['Tidy repo'])
  })
  it('maps agents and caps at five', () => {
    const rows = inMotion({
      now: 0, jobs: [],
      sessions: ['opencode', 'antigravity', 'claude', 'hermes', 'claude', 'claude'].map((agent, i) => session({ id: `s${i}`, agent: agent as never })),
    })
    expect(rows).toHaveLength(5)
    expect(rows.slice(0, 2).map((r) => r.initials)).toEqual(['OC', 'AG'])
  })
})
