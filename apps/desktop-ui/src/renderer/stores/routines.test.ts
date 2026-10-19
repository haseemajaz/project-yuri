import { beforeEach, describe, expect, it } from 'vitest'
import {
  emptyForm, formToSchedule, previewRequestFor, routineCardFromRun, scheduleToForm, validateForm, useRoutinesStore,
  type RoutineCardUI, type RoutineViewUI, type RunViewUI,
} from './routines'

describe('routines form', () => {
  it('emptyForm defaults to daily 09:00, next_greeting, allowChanges false', () => {
    const f = emptyForm(new Date(2026, 9, 19, 14, 0))
    expect(f.when).toBe('daily')
    expect(f.dailyTime).toBe('09:00')
    expect(f.dailyDays).toHaveLength(7)
    expect(f.delivery).toBe('next_greeting')
    expect(f.allowChanges).toBe(false)
    expect(f.onceDate).toBe('2026-10-20')
    expect(f.onceTime).toBe('09:00')
  })

  it('formToSchedule every 2 hours → minutes 120', () => {
    const f = { ...emptyForm(), when: 'every' as const, everyAmount: 2, everyUnit: 'hours' as const }
    expect(formToSchedule(f)).toEqual({ type: 'every', minutes: 120 })
  })

  it('all seven days omit days; a subset keeps them', () => {
    expect(formToSchedule(emptyForm())).toEqual({ type: 'daily', time: '09:00' })
    const sub = { ...emptyForm(), dailyDays: ['mon' as const, 'wed' as const] }
    expect(formToSchedule(sub)).toEqual({ type: 'daily', time: '09:00', days: ['mon', 'wed'] })
  })

  it('scheduleToForm round-trips weekly fri 18:00', () => {
    const f = scheduleToForm({
      name: 'n', instruction: 'i', schedule: { type: 'weekly', day: 'fri', time: '18:00' }, delivery: 'quiet', allowChanges: true,
    })
    expect(f.when).toBe('weekly')
    expect(f.delivery).toBe('quiet')
    expect(f.allowChanges).toBe(true)
    expect(formToSchedule(f)).toEqual({ type: 'weekly', day: 'fri', time: '18:00' })
  })

  it('scheduleToForm maps every 120 minutes to 2 hours, once to date+time, daily without days to all', () => {
    const base = { name: 'n', instruction: 'i', delivery: 'now' as const, allowChanges: false }
    const e = scheduleToForm({ ...base, schedule: { type: 'every', minutes: 120 } })
    expect([e.everyAmount, e.everyUnit]).toEqual([2, 'hours'])
    const e2 = scheduleToForm({ ...base, schedule: { type: 'every', minutes: 45 } })
    expect([e2.everyAmount, e2.everyUnit]).toEqual([45, 'minutes'])
    const o = scheduleToForm({ ...base, schedule: { type: 'once', at: '2026-11-02T16:30' } })
    expect([o.onceDate, o.onceTime]).toEqual(['2026-11-02', '16:30'])
    const d = scheduleToForm({ ...base, schedule: { type: 'daily', time: '07:15' } })
    expect(d.dailyDays).toHaveLength(7)
  })

  it('validateForm', () => {
    const ok = { ...emptyForm(), name: 'a', instruction: 'b' }
    expect(validateForm(ok)).toBeNull()
    expect(validateForm({ ...ok, name: ' ' })).toBe('Give it a name')
    expect(validateForm({ ...ok, instruction: '' })).toBe('Say what Yuri should do')
    expect(validateForm({ ...ok, dailyDays: [] })).toBe('Pick at least one day')
    expect(validateForm({ ...ok, when: 'every', everyAmount: 10, everyUnit: 'minutes' })).toBe('At least every 15 minutes')
    expect(validateForm({ ...ok, when: 'every', everyAmount: 1, everyUnit: 'hours' })).toBeNull()
    expect(validateForm({ ...ok, when: 'once', onceDate: '' })).not.toBeNull()
  })
})

describe('every-N limits', () => {
  const ok = { ...emptyForm(), name: 'a', instruction: 'b', when: 'every' as const }
  it('needs a whole number of minutes', () => {
    expect(validateForm({ ...ok, everyAmount: 20.5, everyUnit: 'minutes' })).toBe('Use a whole number of minutes')
    // 1.5 hours is 90 whole minutes — fine.
    expect(validateForm({ ...ok, everyAmount: 1.5, everyUnit: 'hours' })).toBeNull()
    expect(validateForm({ ...ok, everyAmount: 0.26, everyUnit: 'hours' })).toBe('Use a whole number of minutes')
  })
  it('is at most once a week', () => {
    expect(validateForm({ ...ok, everyAmount: 168, everyUnit: 'hours' })).toBeNull()
    expect(validateForm({ ...ok, everyAmount: 169, everyUnit: 'hours' })).toBe('At most once a week')
    expect(validateForm({ ...ok, everyAmount: 10081, everyUnit: 'minutes' })).toBe('At most once a week')
  })
  it('rejects an empty / NaN amount', () => {
    expect(validateForm({ ...ok, everyAmount: Number.NaN, everyUnit: 'minutes' })).toBe('At least every 15 minutes')
  })
})

describe('time required', () => {
  const ok = { ...emptyForm(), name: 'a', instruction: 'b' }
  it('daily and weekly need a time', () => {
    expect(validateForm({ ...ok, dailyTime: '' })).toBe('Pick a time')
    expect(validateForm({ ...ok, when: 'weekly', weeklyTime: '' })).toBe('Pick a time')
    expect(previewRequestFor({ ...ok, dailyTime: '' })).toBeNull()
  })
})

describe('previewRequestFor', () => {
  it('a valid daily form → payload with days omitted', () => {
    // Name and instruction are not part of the schedule: an empty form still previews.
    expect(previewRequestFor(emptyForm())).toEqual({ schedule: { type: 'daily', time: '09:00' }, delivery: 'next_greeting' })
  })
  it('every 10 minutes → null', () => {
    expect(previewRequestFor({ ...emptyForm(), when: 'every', everyAmount: 10, everyUnit: 'minutes' })).toBeNull()
  })
  it('no days picked → null; weekly carries delivery', () => {
    expect(previewRequestFor({ ...emptyForm(), dailyDays: [] })).toBeNull()
    expect(previewRequestFor({ ...emptyForm(), when: 'weekly', weeklyDay: 'fri', weeklyTime: '18:00', delivery: 'quiet' }))
      .toEqual({ schedule: { type: 'weekly', day: 'fri', time: '18:00' }, delivery: 'quiet' })
  })
  it('a once form with no time → null', () => {
    expect(previewRequestFor({ ...emptyForm(), when: 'once', onceTime: '' })).toBeNull()
  })
})

describe('routineCardFromRun', () => {
  const run: RunViewUI = {
    id: 'run1', routineId: 'r1', scheduledFor: 100, startedAt: 110, finishedAt: 200, status: 'ready',
    summary: 'All good.', detailsMd: '# d', error: null, late: false, deliveredVia: null,
  }
  const routine = (lastRun: RunViewUI | null): RoutineViewUI => ({
    id: 'r1', name: 'Inbox check', instruction: 'i', schedule: { type: 'daily', time: '09:00' }, delivery: 'quiet',
    allowChanges: false, enabled: true, createdAt: 1, nextRunAt: null, scheduleText: 's', deliveryText: 'd',
    nextRunText: null, running: false, lastRun,
  })
  it('null when there is no last run', () => {
    expect(routineCardFromRun(routine(null))).toBeNull()
  })
  it('a finished run becomes a card named after the routine, timed at its finish', () => {
    expect(routineCardFromRun(routine(run))).toEqual({
      runId: 'run1', routineId: 'r1', name: 'Inbox check', at: 200, status: 'ready',
      summary: 'All good.', detailsMd: '# d', error: null,
    })
  })
  it('a failed run carries its error', () => {
    const c = routineCardFromRun(routine({ ...run, status: 'failed', summary: null, detailsMd: null, error: 'Timed out' }))
    expect(c?.status).toBe('failed')
    expect(c?.error).toBe('Timed out')
  })
  it('falls back to started, then scheduled time', () => {
    expect(routineCardFromRun(routine({ ...run, finishedAt: null }))?.at).toBe(110)
    expect(routineCardFromRun(routine({ ...run, finishedAt: null, startedAt: null }))?.at).toBe(100)
  })
})

describe('routines store', () => {
  beforeEach(() => useRoutinesStore.setState({ routines: [], tasks: [], runs: {}, cards: null, preview: null, opResult: null }))

  it('showCards then closeCards clears cards', () => {
    const c: RoutineCardUI = { runId: 'r', routineId: 'x', name: 'n', at: 1, status: 'ready', summary: 's', detailsMd: null, error: null }
    useRoutinesStore.getState().showCards([c])
    expect(useRoutinesStore.getState().cards).toEqual([c])
    useRoutinesStore.getState().closeCards()
    expect(useRoutinesStore.getState().cards).toBeNull()
  })

  it('setRuns keeps runs per routine', () => {
    useRoutinesStore.getState().setRuns('a', [])
    useRoutinesStore.getState().setRuns('b', [])
    expect(Object.keys(useRoutinesStore.getState().runs).sort()).toEqual(['a', 'b'])
  })
})
