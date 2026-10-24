import { describe, expect, it } from 'vitest'
import { clock12, dayLabel, whenText } from './time'

const at = (d: number, h: number, m = 0) => new Date(2026, 9, d, h, m).getTime()
const now = at(24, 14, 48) // Sat 24 Oct 2026

describe('dayLabel', () => {
  it('names the local day', () => {
    expect(dayLabel(now)).toBe('Sat 24 Oct')
  })
})

describe('clock12', () => {
  it('uses a 12-hour clock with no leading zero', () => {
    expect(clock12(at(24, 16, 10))).toBe('4:10 PM')
    expect(clock12(at(24, 9, 5))).toBe('9:05 AM')
  })
  it('calls midnight 12 AM and noon 12 PM', () => {
    expect(clock12(at(24, 0, 30))).toBe('12:30 AM')
    expect(clock12(at(24, 12, 0))).toBe('12:00 PM')
  })
})

describe('whenText', () => {
  it('says today with the time', () => {
    expect(whenText(at(24, 8, 2), now)).toBe('today 08:02')
  })
  it('says yesterday for the day before', () => {
    expect(whenText(at(23, 23, 59), now)).toBe('yesterday')
  })
  it('uses the weekday within the week', () => {
    expect(whenText(at(22, 10), now)).toBe('Thu')
    expect(whenText(at(18, 10), now)).toBe('Sun')
  })
  it('falls back to a date beyond a week', () => {
    expect(whenText(at(17, 10), now)).toBe('17 Oct')
  })
})
