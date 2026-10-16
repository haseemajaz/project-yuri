import { describe, it, expect } from 'vitest'
import { buildThreadItems, mergeThreadPage, dayLabel, isNearBottom, type ThreadDay, type ThreadMessage } from './thread'

const T = '2026-10-16'
const Y = '2026-10-15'
const d = (day: string, summary?: string): ThreadDay => ({ day, summary, messageCount: 1, archived: day < Y })
const m = (id: string, day: string, ts = Number(id)): ThreadMessage => ({ id, role: 'user', content: id, ts, day })

describe('dayLabel', () => {
  it('reads from the key parts', () => {
    expect(dayLabel('2026-10-14')).toBe('Oct 14')
    expect(dayLabel('2026-01-05')).toBe('Jan 5')
  })
})

describe('buildThreadItems', () => {
  it('cards for older days, dividers + messages for yesterday and today', () => {
    const items = buildThreadItems([d('2026-10-13', 'Built X'), d(Y), d(T)], [m('1', Y), m('2', T)], T, Y)
    expect(items.map((i) => i.kind)).toEqual(['card', 'divider', 'message', 'divider', 'message'])
    expect(items[0]).toMatchObject({ label: 'Oct 13', summary: 'Built X' })
    expect(items[1]).toMatchObject({ label: 'Yesterday' })
    expect(items[3]).toMatchObject({ label: 'Today' })
  })
  it('omits a divider for a recent day with no messages', () => {
    expect(buildThreadItems([d(T)], [], T, Y)).toEqual([])
  })
  it('orders a recent day by ts', () => {
    const items = buildThreadItems([d(T)], [m('2', T, 20), m('1', T, 10)], T, Y)
    expect(items.filter((i) => i.kind === 'message').map((i) => (i as { message: ThreadMessage }).message.id)).toEqual(['1', '2'])
  })
})

describe('mergeThreadPage', () => {
  it('prepends an older page without duplicating days or messages', () => {
    const out = mergeThreadPage(
      { days: [d('2026-10-13')], messages: [m('1', Y)] },
      { days: [d('2026-10-12'), d('2026-10-13')], messages: [m('1', Y)] },
      'prepend',
    )
    expect(out.days.map((x) => x.day)).toEqual(['2026-10-12', '2026-10-13'])
    expect(out.messages).toHaveLength(1)
  })
  it('replaces on replace', () => {
    const out = mergeThreadPage({ days: [d(Y)], messages: [m('1', Y)] }, { days: [d(T)], messages: [m('2', T)] }, 'replace')
    expect(out.days.map((x) => x.day)).toEqual([T])
    expect(out.messages.map((x) => x.id)).toEqual(['2'])
  })
})

describe('isNearBottom', () => {
  const at = (scrollTop: number) => ({ scrollHeight: 1000, clientHeight: 400, scrollTop })
  it('is true within 80px of the end, false further up', () => {
    expect(isNearBottom(at(600))).toBe(true)
    expect(isNearBottom(at(520))).toBe(true)
    expect(isNearBottom(at(519))).toBe(false)
    expect(isNearBottom(at(0))).toBe(false)
  })
})
