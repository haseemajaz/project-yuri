import { describe, expect, it } from 'vitest'
import { inMotion } from './in-motion'
import type { NotchSession } from '@yuri/agent-watch'
import type { JobInfo } from '../../stores/jobs'
import type { BrainProgress } from '../brain-progress'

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
  describe('her own tasks', () => {
    const task = (over: Partial<BrainProgress>): BrainProgress => ({
      taskId: 't', kind: 'think', title: 'compare plans', stage: 'thinking', agent: 'claude', model: 'sonnet', tier: 'deep',
      startedAt: 0, updatedAt: 0, log: [], ...over,
    })
    it('lists her running tasks first, newest first, before the jobs and sessions', () => {
      const rows = inMotion({
        now: 1000, jobs: [job()], sessions: [session({ id: 'w', pending: [{ id: 'p' } as never] })],
        brain: [task({ taskId: 'old', startedAt: 100 }), task({ taskId: 'new', startedAt: 900, stage: 'waiting_approval' })],
      })
      expect(rows.map((r) => r.id)).toEqual(['new', 'old', 'w', 'j1'])
      expect(rows[0]).toMatchObject({ tag: 'waiting', sub: 'Claude Code · think' })
      expect(rows[1].tag).toBe('running')
    })
    it('a specialist run shows its name and initials', () => {
      const rows = inMotion({
        jobs: [], sessions: [], now: 1000,
        brain: [task({ specialistId: 'sp_1' })],
        specialists: [{
          id: 'sp_1', name: 'Code reviewer', initials: 'CR', goodAt: 'Reviewing', instructions: '',
          agent: 'claude', model: 'sonnet', effort: 'default', permission: 'readonly', folders: [], connectors: [],
          skills: [], enabled: true, source: null, createdAt: 0, updatedAt: 0, changedBy: 'user', color: 'teal', timeLimitMin: 60,
        }],
      })
      expect(rows[0]).toMatchObject({ name: 'Code reviewer', initials: 'CR' })
    })
    it('keeps finished tasks after the running ones, and drops them after 10 minutes', () => {
      const brain = [
        task({ taskId: 'done', stage: 'done', startedAt: 500, updatedAt: 600 }),
        task({ taskId: 'run', startedAt: 100 }),
        task({ taskId: 'gone', stage: 'failed', startedAt: 0, updatedAt: 0 }),
      ]
      const rows = inMotion({ now: 10 * 60_000 + 1, jobs: [], sessions: [], brain })
      expect(rows.map((r) => [r.id, r.tag])).toEqual([['run', 'running'], ['done', 'done']])
    })
    it('caps the whole card at five rows, her tasks first', () => {
      const brain = Array.from({ length: 4 }, (_, i) => task({ taskId: `b${i}`, startedAt: i }))
      const sessions = Array.from({ length: 4 }, (_, i) => session({ id: `s${i}` }))
      const rows = inMotion({ now: 10, jobs: [], sessions, brain })
      expect(rows).toHaveLength(5)
      expect(rows.slice(0, 4).every((r) => r.progress)).toBe(true)
    })
    it('shows agy and antigravity as one name, and does not repeat her brain jobs', () => {
      const rows = inMotion({
        now: 0, sessions: [], jobs: [job({ viaBrain: true }), job({ id: 'j2', agent: 'antigravity' })],
        brain: [task({ agent: 'agy', kind: 'job' })],
      })
      expect(rows.map((r) => r.id)).toEqual(['t', 'j2'])
      expect(rows[0].sub).toBe('Antigravity · job')
    })
  })
})
