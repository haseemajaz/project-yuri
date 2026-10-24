import { localDayKey, addDays } from '@yuri/memory-engine'
import type { SpendStore, SpendSource, UsageStore } from '@yuri/memory-engine'
import type { Usage } from './usage'

export interface SpendRecord {
  source: SpendSource
  agent: string
  refId: string
  label: string
  model?: string
  /** null = the run reported nothing: stored as 0 tokens and an unknown price. */
  usage: Usage | null
  at?: number
}

export interface SpendPeriod {
  costUsd: number
  tokens: number
  unpriced: number
  bySource: ReturnType<SpendStore['bySource']>
  top: ReturnType<SpendStore['top']>
  geminiTokens: number
}

export interface SpendState {
  day: string
  budgetUsd: number | null
  today: SpendPeriod
  /** Today and the 6 days before. */
  week: SpendPeriod
  /** The same 7 days, oldest first, ending today. */
  days: { day: string; costUsd: number }[]
  /** Median cost of the previous 7 days that had any spend; null if none. */
  usualDayUsd: number | null
}

const LABEL_MAX = 80
const CHANGE_DEBOUNCE_MS = 2000

function median(xs: number[]): number | null {
  if (xs.length === 0) return null
  const s = [...xs].sort((a, b) => a - b)
  const mid = s.length >> 1
  const m = s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
  // Shed float noise (1.6 + 1.8) / 2 = 1.7000000000000002.
  return Math.round(m * 1e6) / 1e6
}

export function buildSpendState(q: {
  store: SpendStore
  usage: UsageStore
  now: number
  budgetUsd: number | null
}): SpendState {
  const { store, usage, now, budgetUsd } = q
  const day = localDayKey(now)
  const weekStart = addDays(day, -6)

  const period = (from: string, rows: { costUsd: number; tokens: number; unpriced: number }[]): SpendPeriod => ({
    costUsd: rows.reduce((a, r) => a + r.costUsd, 0),
    tokens: rows.reduce((a, r) => a + r.tokens, 0),
    unpriced: rows.reduce((a, r) => a + r.unpriced, 0),
    bySource: store.bySource(from, day),
    top: store.top(from, day, 3),
    geminiTokens: usage.tokensBetween(from, day),
  })

  const weekRows = store.days(weekStart, day)
  const prior = store.days(addDays(day, -7), addDays(day, -1))

  return {
    day,
    budgetUsd,
    today: period(day, weekRows.slice(-1)),
    week: period(weekStart, weekRows),
    days: weekRows.map((r) => ({ day: r.day, costUsd: r.costUsd })),
    usualDayUsd: median(prior.filter((r) => r.costUsd > 0).map((r) => r.costUsd)),
  }
}

/** Records what agent work cost and serves the aggregate the UI reads. */
export class SpendLedger {
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(
    private store: SpendStore,
    private usage: UsageStore,
    private getBudget: () => number | null,
  ) {}

  record(r: SpendRecord): void {
    const at = r.at ?? Date.now()
    this.store.record({
      at,
      day: localDayKey(at),
      source: r.source,
      agent: r.agent,
      refId: r.refId,
      label: r.label.trim().slice(0, LABEL_MAX),
      model: r.model,
      costUsd: r.usage ? r.usage.costUsd : null,
      tokensIn: r.usage?.tokensIn ?? 0,
      tokensOut: r.usage?.tokensOut ?? 0,
      tokensCache: r.usage?.tokensCache ?? 0,
    })
    this.scheduleChange()
  }

  state(now: number = Date.now()): SpendState {
    return buildSpendState({ store: this.store, usage: this.usage, now, budgetUsd: this.getBudget() })
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /** Drops a pending change notice (daemon shutdown). */
  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private scheduleChange(): void {
    if (this.disposed) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      for (const fn of this.listeners) {
        // One broken listener must not starve the others.
        try { fn() } catch (e) { console.error('[YURI:spend] change listener failed:', e) }
      }
    }, CHANGE_DEBOUNCE_MS)
  }
}
