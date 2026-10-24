import { describe, expect, it } from 'vitest'
import { routinesToday } from './routines-today'
import { at, routine, run } from './fixtures'

describe('routinesToday', () => {
  const now = at(14, 48)
  it('builds the timeline sorted by time with a now row', () => {
    const rows = routinesToday({
      now,
      routines: [
        routine({ id: 'c', name: 'Day wrap-up', nextRunAt: at(18) }),
        routine({ id: 'b', name: 'Repo watch', lastRun: run({ status: 'delivered', deliveredVia: 'quiet', finishedAt: at(12, 1) }) }),
        routine({ id: 'a', name: 'Inbox digest', lastRun: run({ status: 'ready', finishedAt: at(8, 2), summary: '2 flagged' }) }),
        routine({ id: 'd', name: 'Broken', lastRun: run({ status: 'failed', finishedAt: at(9) }) }),
      ],
    })
    expect(rows.map((r) => [r.time, r.name, r.status, r.tone])).toEqual([
      ['08:02', 'Inbox digest', 'Ready · 2 flagged', 'good'],
      ['09:00', 'Broken', 'Failed', 'failed'],
      ['12:01', 'Repo watch', 'Checked · all normal', 'quiet'],
      ['14:48', 'now', '', 'now'],
      ['18:00', 'Day wrap-up', 'Next · in 3h 12m', 'next'],
    ])
  })
  it('leaves out tomorrow, yesterday, paused and past-due next runs', () => {
    const rows = routinesToday({
      now,
      routines: [
        routine({ nextRunAt: at(14, 48) + 24 * 3600_000 }),
        routine({ lastRun: run({ status: 'ready', finishedAt: at(8) - 24 * 3600_000 }) }),
        routine({ enabled: false, nextRunAt: at(18) }),
      ],
    })
    expect(rows.map((r) => r.tone)).toEqual(['now'])
  })
})
