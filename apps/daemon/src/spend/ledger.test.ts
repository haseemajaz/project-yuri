import { describe, it, expect, vi, afterEach } from 'vitest'
import { openDb, SpendStore, UsageStore, localDayKey, addDays, usageDayKey, msUntilNextLocalMidnight } from '@yuri/memory-engine'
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

describe('buildSpendState Gemini row', () => {
  it('reads quota days (the meter zone), not local days, when the two differ', () => {
    const { store, usage } = setup()
    // A zone whose day differs from the local one at local noon: one of these always does.
    const tz = ['Etc/GMT+12', 'Etc/GMT-14'].find((z) => usageDayKey(NOW, z) !== today)!
    const quotaDay = usageDayKey(NOW, tz)
    usage.increment('gemini', 'm', quotaDay, { tokensIn: 100, tokensOut: 1 })
    usage.increment('gemini', 'm', today, { tokensIn: 7000, tokensOut: 0 })
    usage.increment('gemini', 'm', addDays(quotaDay, -6), { tokensIn: 10, tokensOut: 0 })
    usage.increment('gemini', 'm', addDays(quotaDay, -7), { tokensIn: 50_000, tokensOut: 0 })
    const s = buildSpendState({ store, usage, now: NOW, budgetUsd: null, quotaTimeZone: tz })
    expect(s.today.geminiTokens).toBe(101)
    // The 7 quota days ending today's quota day; the local day is inside or outside that window
    // depending on the direction of the difference.
    const localInWindow = today >= addDays(quotaDay, -6) && today <= quotaDay
    expect(s.week.geminiTokens).toBe(101 + 10 + (localInWindow ? 7000 : 0))
    expect(s.day).toBe(today) // the spend rows keep the local day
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

  it('onChange fires just after local midnight with nothing recorded, and again the next night', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const { ledger } = setup()
    const fn = vi.fn()
    ledger.onChange(fn)
    const toMidnight = msUntilNextLocalMidnight(NOW)
    vi.advanceTimersByTime(toMidnight - 1)
    expect(fn).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1000 + 1)
    expect(fn).toHaveBeenCalledTimes(1)
    expect(localDayKey(Date.now())).toBe(addDays(today, 1))
    vi.advanceTimersByTime(msUntilNextLocalMidnight(Date.now()) + 1000)
    expect(fn).toHaveBeenCalledTimes(2)
    ledger.dispose()
    vi.advanceTimersByTime(3 * 86_400_000)
    expect(fn).toHaveBeenCalledTimes(2)
  })
})
