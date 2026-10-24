import { describe, expect, it } from 'vitest'
import type { DialItem } from './day-dial'
import { dialKey, dialPopover, fmtHour, itemHour, stepDial } from './dial-popover'
import { at, routine, run } from './fixtures'
import type { CalendarEvent } from './types'

const now = at(14, 48)
const ev = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'e1', title: 'Design review', start: at(15, 30), end: at(16, 30), ...over,
})

const nowItem: DialItem = { kind: 'now', h: 14.8 }
const evItem: DialItem = { kind: 'event', from: 15.5, to: 16.5, event: ev() }
const nextItem: DialItem = {
  kind: 'routine', h: 18, state: 'next',
  routine: routine({ id: 'r2', name: 'Day wrap-up', nextRunAt: at(18), scheduleText: 'Weekdays at 18:00', deliveryText: 'At my next hello' }),
}
const readyItem: DialItem = {
  kind: 'routine', h: 8, state: 'ready',
  routine: routine({ lastRun: run({ finishedAt: at(8, 2), summary: '2 emails flagged\nmore' }) }),
}
const items = [nowItem, evItem, nextItem, readyItem]

describe('fmtHour / itemHour / dialKey', () => {
  it('formats and wraps hours', () => {
    expect(fmtHour(14.25)).toBe('14:15')
    expect(fmtHour(23.999)).toBe('00:00')
  })
  it('puts an event at its middle', () => {
    expect(itemHour(evItem)).toBe(16)
  })
  it('keys by identity, not object', () => {
    expect(dialKey(nextItem)).toBe('routine:r2:next')
    expect(dialKey({ ...evItem })).toBe(dialKey(evItem))
    expect(dialKey({ kind: 'empty', h: 9.25 })).toBe('empty:9.25')
  })
})

describe('stepDial', () => {
  it('steps in time order and wraps', () => {
    expect(stepDial(items, nowItem, 1)).toBe(evItem)
    expect(stepDial(items, nextItem, 1)).toBe(readyItem)
    expect(stepDial(items, readyItem, -1)).toBe(nextItem)
  })
  it('steps from an empty spot to the nearest item that way', () => {
    expect(stepDial(items, { kind: 'empty', h: 10 }, 1)).toBe(nowItem)
    expect(stepDial(items, { kind: 'empty', h: 10 }, -1)).toBe(readyItem)
    expect(stepDial(items, { kind: 'empty', h: 20 }, 1)).toBe(readyItem)
  })
  it('is null with nothing on the dial', () => {
    expect(stepDial([], nowItem, 1)).toBeNull()
  })
})

describe('dialPopover', () => {
  it('now: what comes next and after', () => {
    const p = dialPopover(nowItem, { items, now })
    expect(p.kicker).toBe('Now · 14:48')
    expect(p.title).toBe('Next: Design review in 42 min')
    expect(p.sub).toBe('Then Day wrap-up at 18:00.')
    expect(p.actions.map((a) => a.label)).toEqual(['Brief me', 'What did I miss?'])
  })
  it('now: an empty rest of the day', () => {
    expect(dialPopover(nowItem, { items: [nowItem], now }).title).toBe('Nothing else on the dial today')
  })
  it('a ready routine', () => {
    const p = dialPopover(readyItem, { items, now })
    expect(p.title).toBe('Inbox digest')
    expect(p.sub).toBe('Ready at 08:02 · 2 emails flagged')
    expect(p.actions.map((a) => a.id)).toEqual(['open_result', 'run_now', 'pause'])
  })
  it('a quiet routine opens its log; a paused one offers no Pause', () => {
    const quiet: DialItem = { ...readyItem, state: 'quiet', routine: { ...readyItem.routine, enabled: false } } as DialItem
    const p = dialPopover(quiet, { items, now })
    expect(p.sub).toBe('Checked at 08:02 · all normal, so it stayed quiet')
    expect(p.actions.map((a) => a.id)).toEqual(['open_log', 'run_now'])
  })
  it('a routine still to come', () => {
    const p = dialPopover(nextItem, { items, now })
    expect(p.kicker).toBe('Routine · Weekdays at 18:00')
    expect(p.sub).toBe('Next run in 3h 12m · at my next hello')
    expect(p.actions.map((a) => a.label)).toEqual(['Run now', 'Skip today', 'Edit'])
  })
  it('an event: brief-me ten minutes before, calendar link only when there is one', () => {
    const p = dialPopover(evItem, { items, now })
    expect(p.kicker).toBe('Calendar · 15:30–16:30')
    expect(p.sub).toBe('starts in 42 min')
    expect(p.actions.map((a) => a.label)).toEqual(['Brief me at 15:20'])
    const linked = dialPopover({ ...evItem, event: ev({ link: 'https://x', where: 'Google Meet', people: 3 }) } as DialItem, { items, now })
    expect(linked.sub).toBe('Google Meet · 3 people · starts in 42 min')
    expect(linked.actions.map((a) => a.id)).toEqual(['brief_before', 'open_calendar'])
  })
  it('an event too close to brief for, or under way', () => {
    const soon = dialPopover({ ...evItem, event: ev({ start: at(14, 55), end: at(16) }) } as DialItem, { items, now })
    expect(soon.actions).toEqual([])
    const on = dialPopover({ ...evItem, event: ev({ start: at(14), end: at(16) }) } as DialItem, { items, now })
    expect(on.sub).toBe('on now')
  })
  it('an empty hour: today or tomorrow', () => {
    expect(dialPopover({ kind: 'empty', h: 16.5 }, { items, now }).kicker).toBe('Schedule · today 16:30')
    expect(dialPopover({ kind: 'empty', h: 9 }, { items, now }).kicker).toBe('Schedule · tomorrow 09:00')
  })
})
