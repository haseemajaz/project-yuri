import { describe, expect, it } from 'vitest'
import { nextUp } from './next-up'
import { at } from './fixtures'
import type { CalendarEvent } from './types'

const ev = (id: string, s: number, e: number): CalendarEvent => ({ id, title: id, start: s, end: e })

describe('nextUp', () => {
  const now = at(14, 48)
  it('skips ended events, caps later at 2, and words the gap', () => {
    const r = nextUp([ev('gym', at(19, 30), at(20, 30)), ev('done', at(9), at(10)), ev('sync', at(17), at(17, 30)), ev('design', at(15, 30), at(16)), ev('x', at(21), at(22))], now)
    expect(r.next?.id).toBe('design')
    expect(r.later.map((e) => e.id)).toEqual(['sync', 'gym'])
    expect(r.inText).toBe('in 42 min')
  })
  it('words hours, now, and empty', () => {
    expect(nextUp([ev('a', at(16, 53), at(17))], now).inText).toBe('in 2h 5m')
    expect(nextUp([ev('a', at(14), at(15))], now).inText).toBe('now')
    expect(nextUp([ev('a', at(9), at(10))], now)).toEqual({ next: null, later: [], inText: '' })
  })
})
