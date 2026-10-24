import { describe, expect, it } from 'vitest'
import { lately } from './lately'
import { routine, run } from './fixtures'

describe('lately', () => {
  it('returns the 3 newest finished items, newest first', () => {
    const out = lately({
      routines: [
        routine({ name: 'A', lastRun: run({ finishedAt: 50 }) }),
        routine({ name: 'Running', lastRun: run({ status: 'running', finishedAt: null }) }),
      ],
      jobs: [
        { id: '1', agent: 'x', task: 't1', status: 'completed', startTime: 0, endTime: 90 },
        { id: '2', agent: 'x', task: 'B2', brief: 'ctx', status: 'completed', startTime: 0, endTime: 10 },
        { id: '3', agent: 'x', task: 't3', status: 'running', startTime: 0 },
        { id: '4', agent: 'x', task: 't4', status: 'failed', startTime: 0, endTime: 99 },
      ],
    })
    expect(out).toEqual([
      { id: '1', kind: 'Job', title: 't1', when: 90 },
      { id: expect.any(String), kind: 'Routine', title: 'A', when: 50 },
      { id: '2', kind: 'Job', title: 'B2', when: 10 },
    ])
  })

  it('ignores skipped runs but keeps failed ones', () => {
    const out = lately({
      routines: [
        routine({ name: 'Skipped', lastRun: run({ status: 'skipped', finishedAt: 80 }) }),
        routine({ name: 'Failed', lastRun: run({ status: 'failed', finishedAt: 70 }) }),
      ],
      jobs: [],
    })
    expect(out.map((i) => i.title)).toEqual(['Failed'])
  })
})
