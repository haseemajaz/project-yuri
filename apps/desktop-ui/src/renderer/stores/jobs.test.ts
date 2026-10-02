import { beforeEach, describe, expect, it } from 'vitest'
import { mergeOutput, OUTPUT_CAP, useJobsStore, visibleJobs } from './jobs'

const job = (id: string, startTime: number) => ({ id, agent: 'claude', task: 't', status: 'running' as const, startTime })

describe('mergeOutput', () => {
  it('appends lines and replaces whole transcripts', () => {
    expect(mergeOutput('', 'a', 'append')).toBe('a')
    expect(mergeOutput('a', 'b', 'append')).toBe('a\nb')
    expect(mergeOutput('a\nb', 'whole', 'replace')).toBe('whole')
  })
  it('keeps only the tail past the cap', () => {
    const out = mergeOutput('x'.repeat(OUTPUT_CAP), 'END', 'append')
    expect(out.length).toBe(OUTPUT_CAP)
    expect(out.endsWith('END')).toBe(true)
  })
})

describe('jobs store', () => {
  beforeEach(() => useJobsStore.setState({ jobs: {}, dismissed: {} }))

  it('keeps output when a status update arrives', () => {
    const s = useJobsStore.getState()
    s.upsert(job('j1', 1))
    s.output('j1', 'working', 'append')
    s.upsert({ ...job('j1', 1), status: 'failed' })
    const j = useJobsStore.getState().jobs.j1
    expect(j.status).toBe('failed')
    expect(j.output).toBe('working')
  })

  it('holds output that arrives before its job', () => {
    useJobsStore.getState().output('early', 'hello', 'append')
    useJobsStore.getState().upsert(job('early', 5))
    expect(useJobsStore.getState().jobs.early.output).toBe('hello')
  })

  it('hides dismissed tabs, newest first, and keeps them closed across a snapshot', () => {
    const s = useJobsStore.getState()
    s.upsert(job('old', 1))
    s.upsert(job('new', 2))
    s.dismiss('old')
    expect(visibleJobs(useJobsStore.getState()).map((j) => j.id)).toEqual(['new'])
    useJobsStore.getState().snapshot([job('old', 1), job('new', 2)])
    expect(visibleJobs(useJobsStore.getState()).map((j) => j.id)).toEqual(['new'])
  })
})
