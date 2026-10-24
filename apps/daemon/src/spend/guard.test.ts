import { describe, it, expect, vi } from 'vitest'
import { openDb, SpendStore, UsageStore } from '@yuri/memory-engine'
import { SpendLedger } from './ledger'
import { SpendGuard, overBudgetAction, parseDailyBudget } from './guard'

const NOW = new Date(2026, 9, 24, 12, 0, 0).getTime()
const TOMORROW = new Date(2026, 9, 25, 0, 5, 0).getTime()

function setup(budget: number | null, spentToday: number) {
  const db = openDb(':memory:')
  const ledger = new SpendLedger(new SpendStore(db), new UsageStore(db), () => budget)
  if (spentToday > 0) {
    ledger.record({ source: 'job', agent: 'claude', refId: 'j1', label: 'x', at: NOW,
      usage: { costUsd: spentToday, tokensIn: 1, tokensOut: 1, tokensCache: 0 } })
  }
  const kv = new Map<string, string>()
  let clock = NOW
  const guard = new SpendGuard(ledger, () => budget, {
    get: (k) => kv.get(k) ?? null,
    set: (k, v) => { kv.set(k, v) },
  }, () => clock)
  ledger.dispose()
  return { guard, kv, setClock: (t: number) => { clock = t } }
}

describe('SpendGuard', () => {
  it('never asks without a budget', () => {
    expect(setup(null, 50).guard.needsAsk()).toBe(false)
  })

  it('does not ask while under the budget', () => {
    expect(setup(3, 2.99).guard.needsAsk()).toBe(false)
  })

  it('asks at and over the budget', () => {
    expect(setup(3, 3).guard.needsAsk()).toBe(true)
    expect(setup(3, 4.5).guard.needsAsk()).toBe(true)
  })

  it('stops asking once acknowledged, until the next local day', () => {
    const { guard, kv, setClock } = setup(3, 4)
    guard.acknowledge()
    expect(kv.get('spend_ack_day')).toBe('2026-10-24')
    expect(guard.needsAsk()).toBe(false)
    // Past midnight nothing is spent yet, so there is nothing to ask about.
    setClock(TOMORROW)
    expect(guard.needsAsk()).toBe(false)
  })

  it('asks again on a new day that is over budget, despite yesterday\'s acknowledgement', () => {
    const db = openDb(':memory:')
    const ledger = new SpendLedger(new SpendStore(db), new UsageStore(db), () => 1)
    const usage = { costUsd: 2, tokensIn: 1, tokensOut: 1, tokensCache: 0 }
    ledger.record({ source: 'job', agent: 'claude', refId: 'a', label: 'x', at: NOW, usage })
    ledger.record({ source: 'job', agent: 'claude', refId: 'b', label: 'y', at: TOMORROW, usage })
    ledger.dispose()
    const kv = new Map<string, string>()
    let clock = NOW
    const guard = new SpendGuard(ledger, () => 1, { get: (k) => kv.get(k) ?? null, set: (k, v) => { kv.set(k, v) } }, () => clock)
    guard.acknowledge()
    expect(guard.needsAsk()).toBe(false)
    clock = TOMORROW
    expect(guard.needsAsk()).toBe(true)
  })

  it('reports the first crossing of each day once', () => {
    const { guard, setClock } = setup(3, 4)
    expect(guard.firstCrossingToday()).toBe(true)
    expect(guard.firstCrossingToday()).toBe(false)
    setClock(TOMORROW)
    expect(guard.firstCrossingToday()).toBe(false) // nothing spent tomorrow yet
  })

  it('reports no crossing without a budget or under it', () => {
    expect(setup(null, 9).guard.firstCrossingToday()).toBe(false)
    expect(setup(10, 9).guard.firstCrossingToday()).toBe(false)
  })
})

describe('SpendLedger listeners', () => {
  it('one throwing listener does not stop the others', () => {
    const db = openDb(':memory:')
    const ledger = new SpendLedger(new SpendStore(db), new UsageStore(db), () => null)
    vi.useFakeTimers()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {}) // the ledger logs the throw
    try {
      const good = vi.fn()
      ledger.onChange(() => { throw new Error('boom') })
      ledger.onChange(good)
      ledger.record({ source: 'think', agent: 'opencode', refId: 'a', label: 'x', usage: null, at: NOW })
      vi.advanceTimersByTime(2000)
      expect(good).toHaveBeenCalledTimes(1)
      expect(logged).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers(); logged.mockRestore() }
  })

  it('dispose() cancels a pending change', () => {
    const db = openDb(':memory:')
    const ledger = new SpendLedger(new SpendStore(db), new UsageStore(db), () => null)
    vi.useFakeTimers()
    try {
      const fn = vi.fn()
      ledger.onChange(fn)
      ledger.record({ source: 'think', agent: 'opencode', refId: 'a', label: 'x', usage: null, at: NOW })
      ledger.dispose()
      vi.advanceTimersByTime(5000)
      expect(fn).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })
})

describe('budget helpers', () => {
  it('formats the card question', () => {
    expect(overBudgetAction(3)).toBe("wants to start this, but you're over today's $3.00 budget")
  })

  it('accepts null or (0, 1000], rejects the rest', () => {
    expect(parseDailyBudget(null)).toEqual({ ok: true, value: null })
    expect(parseDailyBudget(2.5)).toEqual({ ok: true, value: 2.5 })
    expect(parseDailyBudget(1000)).toEqual({ ok: true, value: 1000 })
    for (const bad of [0, -1, 1000.01, NaN, Infinity, '3', undefined]) expect(parseDailyBudget(bad).ok).toBe(false)
  })
})
