import { describe, it, expect, vi, afterEach } from 'vitest'
import { openDb, SpendStore, UsageStore, localDayKey, addDays } from '@yuri/memory-engine'
import { SpendLedger, buildSpendState } from './ledger'

const NOW = new Date(2026, 9, 24, 12, 0, 0).getTime()
const today = localDayKey(NOW)

function setup(budget: number | null = null) {
  const db = openDb(':memory:')
  const store = new SpendStore(db)
  const usage = new UsageStore(db)
  const ledger = new SpendLedger(store, usage, () => budget)
  return { store, usage, ledger }
}

const u = (costUsd: number | null) => ({ costUsd, tokensIn: 10, tokensOut: 5, tokensCache: 1 })

describe('buildSpendState', () => {
  it('usualDayUsd is the median of the previous days that had spend', () => {
    const { store, usage } = setup()
    ;[0.9, 0.4, 1.8, 2.6, 1.6, 2.4].forEach((c, i) =>
      store.record({
        at: NOW, day: addDays(today, -(i + 1)), source: 'job', agent: 'opencode',
        refId: `r${i}`, label: 'x', costUsd: c, tokensIn: 1, tokensOut: 1, tokensCache: 0,
      }),
    )
    const s = buildSpendState({ store, usage, now: NOW, budgetUsd: null })
    expect(s.usualDayUsd).toBe(1.7)
    expect(s.days).toHaveLength(7)
    expect(s.days[6].day).toBe(today)
    expect(s.budgetUsd).toBeNull()
  })

  it('usualDayUsd is null with no prior spend', () => {
    const { store, usage } = setup()
    expect(buildSpendState({ store, usage, now: NOW, budgetUsd: 5 }).usualDayUsd).toBeNull()
  })
})

describe('SpendLedger', () => {
  afterEach(() => vi.useRealTimers())

  it('counts a null usage as unpriced, trims labels, caps top at 3', () => {
    const { ledger } = setup(2)
    ledger.record({ source: 'think', agent: 'opencode', refId: 'a', label: 'y'.repeat(120), usage: null, at: NOW })
    for (const id of ['b', 'c', 'd']) ledger.record({ source: 'job', agent: 'claude', refId: id, label: id, usage: u(1), at: NOW })
    const s = ledger.state(NOW)
    expect(s.today.unpriced).toBe(1)
    expect(s.today.top).toHaveLength(3)
    expect(s.budgetUsd).toBe(2)
    expect(s.today.costUsd).toBe(3)
    expect(s.today.tokens).toBe(3 * 16)
  })

  it('a record after dispose() schedules nothing', () => {
    vi.useFakeTimers()
    const { ledger } = setup()
    const fn = vi.fn()
    ledger.onChange(fn)
    ledger.dispose()
    ledger.record({ source: 'job', agent: 'claude', refId: 'late', label: 'late', usage: u(1), at: NOW })
    vi.advanceTimersByTime(10_000)
    expect(fn).not.toHaveBeenCalled()
  })

  it('onChange fires once, 2s after the last of several records', () => {
    vi.useFakeTimers()
    const { ledger } = setup()
    const fn = vi.fn()
    const off = ledger.onChange(fn)
    for (let i = 0; i < 3; i++) {
      ledger.record({ source: 'job', agent: 'claude', refId: `j${i}`, label: 'l', usage: u(1) })
      vi.advanceTimersByTime(500)
    }
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2000)
    expect(fn).toHaveBeenCalledTimes(1)
    off()
  })
})
