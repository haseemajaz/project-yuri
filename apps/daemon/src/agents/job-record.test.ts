import { describe, expect, it, vi } from 'vitest'
import { recordDispatchedJob } from './job-record'

const job = { id: 'job_1', agent: 'claude', task: 'tidy', status: 'running' as const, logFile: '/tmp/l', startTime: 0, cwd: '/p', model: 'm' }

describe('recordDispatchedJob', () => {
  it('adds the job memory and the running Activity row (the voice dispatch shape)', () => {
    const addMemory = vi.fn(); const record = vi.fn()
    recordDispatchedJob(job, 'tidy the repo', { 'cwd from': 'task' }, { addMemory, record })
    expect(addMemory).toHaveBeenCalledWith('CLAUDE JOB [job_1]', 'Task: tidy the repo', 'job', 'active')
    expect(record).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'job', title: 'job · claude', status: 'running', refId: 'job_1', detail: 'tidy the repo',
      debug: expect.objectContaining({ logFile: '/tmp/l', facts: expect.objectContaining({ job: 'job_1', agent: 'claude', model: 'm', cwd: '/p', 'cwd from': 'task', task: 'tidy the repo' }) }),
    }))
  })
  it('marks a continued job and caps the detail', () => {
    const record = vi.fn()
    recordDispatchedJob({ ...job, continuedFrom: 'job_0' }, 'x'.repeat(300), {}, { addMemory: vi.fn(), record })
    expect(record.mock.calls[0][0].title).toBe('job · claude (continued)')
    expect(record.mock.calls[0][0].detail).toHaveLength(120)
  })
  it('a failing memory write never stops the Activity row', () => {
    const record = vi.fn()
    recordDispatchedJob(job, 't', {}, { addMemory: () => { throw new Error('db') }, record })
    expect(record).toHaveBeenCalledTimes(1)
  })
})
