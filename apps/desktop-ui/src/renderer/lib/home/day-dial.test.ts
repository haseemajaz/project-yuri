import { describe, expect, it } from 'vitest'
import type { RoutineViewUI } from '../../stores/routines'
import {
  RING, arcPath, briefMeInput, dialItems, hitDial, hourAngle, pointAt, scheduleFor, scheduleInput,
} from './day-dial'

const at = (h: number, m = 0, dayOffset = 0) => new Date(2026, 9, 24 + dayOffset, h, m).getTime()
const now = at(14, 48)
const pad = (n: number) => String(n).padStart(2, '0')
const ymd = (dayOffset: number) => {
  const d = new Date(2026, 9, 24 + dayOffset)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function routine(over: Partial<RoutineViewUI> & { ranAt?: number; status?: 'ready' | 'failed' | 'delivered' | 'skipped' | 'running'; via?: 'quiet' | 'spoken' | null }): RoutineViewUI {
  return {
    id: 'r1', name: 'Morning', instruction: 'x', schedule: { type: 'daily', time: '08:00' }, delivery: 'now',
    allowChanges: false, enabled: true, createdAt: 0, nextRunAt: null, scheduleText: '', deliveryText: '',
    nextRunText: null, running: false,
    lastRun: over.ranAt === undefined ? null : {
      id: 'u1', routineId: 'r1', scheduledFor: over.ranAt, startedAt: over.ranAt, finishedAt: over.ranAt,
      status: over.status ?? 'ready', summary: null, detailsMd: null, error: null, late: false, deliveredVia: over.via ?? null,
    },
    ...over,
  } as RoutineViewUI
}

describe('geometry', () => {
  it('puts 0h at the top and runs clockwise', () => {
    expect(RING).toBe(1.32)
    expect(hourAngle(0)).toBe(-Math.PI / 2)
    const [x, y] = pointAt(100, 100, 50, 6)
    expect(x).toBeCloseTo(150)
    expect(y).toBeCloseTo(100)
  })
  it('draws an arc with the large-arc flag past 12h', () => {
    expect(arcPath(0, 0, 10, 1, 3)).toMatch(/ 0 0 1 /)
    expect(arcPath(0, 0, 10, 1, 15)).toMatch(/ 0 1 1 /)
  })
})

describe('dialItems', () => {
  it('places a routine at its run today and next run today, and clips events', () => {
    const r = routine({ ranAt: at(8), nextRunAt: at(18) })
    const e = { id: 'e', title: 'Late', start: at(23), end: at(25) }
    const gone = { id: 'g', title: 'Y', start: at(9, 0, -1), end: at(10, 0, -1) }
    const items = dialItems({ routines: [r], events: [e, gone], now })
    expect(items.find((i) => i.kind === 'now')).toMatchObject({ h: 14.8 })
    const rs = items.filter((i) => i.kind === 'routine')
    expect(rs.map((i) => i.kind === 'routine' && [i.h, i.state])).toEqual([[8, 'ready'], [18, 'next']])
    const ev = items.filter((i) => i.kind === 'event')
    expect(ev).toHaveLength(1)
    expect(ev[0]).toMatchObject({ from: 23, to: 24 })
  })
  it('maps quiet and failed states, and ignores runs from other days', () => {
    const q = routine({ id: 'q', ranAt: at(12), via: 'quiet' })
    const f = routine({ id: 'f', ranAt: at(9), status: 'failed' })
    const old = routine({ id: 'o', ranAt: at(8, 0, -1) })
    const states = dialItems({ routines: [q, f, old], events: [], now })
      .flatMap((i) => (i.kind === 'routine' ? [i.state] : []))
    expect(states).toEqual(['quiet', 'failed'])
  })
})

describe('hitDial', () => {
  const r = 100
  const R = r * RING + 4
  const items = dialItems({ routines: [routine({ ranAt: at(8) })], events: [{ id: 'e', title: 'T', start: at(17), end: at(18) }], now })
  const at_ = (h: number, dist = R) => ({ dx: Math.cos(hourAngle(h)) * dist, dy: Math.sin(hourAngle(h)) * dist, r, now })
  it('finds the routine at 08:00', () => {
    expect(hitDial(items, at_(8))).toMatchObject({ kind: 'routine' })
  })
  it('finds now and events', () => {
    expect(hitDial(items, at_(14.8))).toMatchObject({ kind: 'now' })
    expect(hitDial(items, at_(17.5))).toMatchObject({ kind: 'event' })
  })
  it('is null off the band', () => {
    expect(hitDial(items, at_(8, R - 30))).toBeNull()
    expect(hitDial(items, at_(8, R + 30))).toBeNull()
  })
  it('snaps an empty spot to 15 minutes', () => {
    expect(hitDial(items, at_(11.1))).toEqual({ kind: 'empty', h: 11 })
    expect(hitDial(items, at_(11.2))).toEqual({ kind: 'empty', h: 11.25 })
  })
  it('wraps the last quarter-hour back to 0, never 24', () => {
    expect(hitDial(items, at_(23.95))).toEqual({ kind: 'empty', h: 0 })
  })
})

describe('scheduleFor', () => {
  it('uses today for a later hour', () => {
    expect(scheduleFor(16.5, now)).toEqual({ at: `${ymd(0)}T16:30`, tomorrow: false })
  })
  it('treats hour 0 as tomorrow midnight', () => {
    expect(scheduleFor(0, now)).toEqual({ at: `${ymd(1)}T00:00`, tomorrow: true })
  })
  it('rolls an earlier hour to tomorrow', () => {
    expect(scheduleFor(10.25, now)).toEqual({ at: `${ymd(1)}T10:15`, tomorrow: true })
  })
})

describe('briefMeInput', () => {
  it('keeps the whole name within 60 chars, ellipsis when cut, full title in the instruction', () => {
    const long = 'T'.repeat(100)
    const i = briefMeInput({ id: 'e', title: long, start: at(16), end: at(17) }, now)!
    expect(i.name.length).toBeLessThanOrEqual(60)
    expect(i.name.endsWith('…')).toBe(true)
    expect(i.instruction).toContain(long)
    expect(briefMeInput({ id: 'e', title: 'Short', start: at(16), end: at(17) }, now)!.name).toBe('Brief: Short')
  })
  it('schedules 10 minutes before the start', () => {
    const e = { id: 'e', title: 'Design review', start: at(15, 30), end: at(16) }
    const i = briefMeInput(e, now)!
    expect(i.schedule).toEqual({ type: 'once', at: `${ymd(0)}T15:20` })
    expect(i.name).toBe('Brief: Design review')
    expect(i.instruction).toBe('Brief me for "Design review" at 15:30: who\'s in it and what I should know from my notes and recent email.')
    expect(i).toMatchObject({ delivery: 'now', allowChanges: false })
  })
  it('is null when the time has passed', () => {
    expect(briefMeInput({ id: 'e', title: 'T', start: at(14, 55), end: at(15, 30) }, now)).toBeNull()
  })
})

describe('scheduleInput', () => {
  it('builds once and daily inputs, name capped at 40 chars', () => {
    const text = 'x'.repeat(60)
    const once = scheduleInput(text, 10.25, now, 'once')
    expect(once.name).toBe('x'.repeat(40))
    expect(once.instruction).toBe(text)
    expect(once.schedule).toEqual({ type: 'once', at: `${ymd(1)}T10:15` })
    expect(scheduleInput('hi', 10.25, now, 'daily').schedule).toEqual({ type: 'daily', time: '10:15' })
    expect(once).toMatchObject({ delivery: 'now', allowChanges: false })
  })
})
