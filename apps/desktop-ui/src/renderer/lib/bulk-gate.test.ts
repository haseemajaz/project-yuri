import { describe, expect, it } from 'vitest'
import { BULK_COOLDOWN_MS, bulkEnabled, initialGate, nextGate, noteView } from './bulk-gate'

const T0 = 1_000_000
const fits = { overflows: false, atEnd: true }
const hidden = { overflows: true, atEnd: false }
const scrolledDown = { overflows: true, atEnd: true }

describe('bulk gate', () => {
  it('waits out the cooldown when the card appears', () => {
    const g = noteView(initialGate(['a', 'b'], T0), fits)
    expect(bulkEnabled(g, T0 + 100)).toBe(false)
    expect(bulkEnabled(g, T0 + BULK_COOLDOWN_MS)).toBe(true)
    expect(g.ids).toEqual(['a', 'b'])
  })

  it('stays off while some rows are scrolled out of view, until the list was scrolled to its end', () => {
    let g = noteView(initialGate(['a', 'b', 'c'], T0), hidden)
    expect(bulkEnabled(g, T0 + 5000)).toBe(false)
    g = noteView(g, scrolledDown)
    expect(bulkEnabled(g, T0 + 5000)).toBe(true)
    // Scrolling back up does not take back what was already seen.
    g = noteView(g, hidden)
    expect(bulkEnabled(g, T0 + 5000)).toBe(true)
  })

  it('a row added takes a fresh snapshot, restarts the cooldown and must be seen again', () => {
    let g = noteView(initialGate(['a', 'b'], T0), scrolledDown)
    g = nextGate(g, ['a', 'b', 'c'], T0 + 5000)
    expect(g.ids).toEqual(['a', 'b', 'c'])
    g = noteView(g, hidden)
    expect(bulkEnabled(g, T0 + 5000 + BULK_COOLDOWN_MS)).toBe(false)
    g = noteView(g, scrolledDown)
    expect(bulkEnabled(g, T0 + 5100)).toBe(false)
    expect(bulkEnabled(g, T0 + 5000 + BULK_COOLDOWN_MS)).toBe(true)
  })

  it('a row resolved only shrinks the snapshot (what is left was already seen)', () => {
    let g = noteView(initialGate(['a', 'b', 'c'], T0), fits)
    g = nextGate(g, ['a', 'c'], T0 + 5000)
    expect(g.ids).toEqual(['a', 'c'])
    expect(bulkEnabled(g, T0 + 5001)).toBe(true)
  })

  it('the same membership changes nothing', () => {
    const g = noteView(initialGate(['a', 'b'], T0), fits)
    expect(nextGate(g, ['a', 'b'], T0 + 9000)).toBe(g)
  })
})
