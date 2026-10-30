import { localDayKey, addDays, usageDayKey, msUntilNextLocalMidnight } from '@yuri/memory-engine'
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
  specialistId?: string;
}

export interface SpendPeriod {
  costUsd: number
  tokens: number
  unpriced: number
  bySource: ReturnType<SpendStore['bySource']>
  top: ReturnType<SpendStore['top']>
  /** Gemini tokens over QUOTA days (the meter's reset zone, Pacific by default), not local days:
   *  model_usage is keyed that way, and the free-tier meter resets on that boundary. */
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
/** Past local midnight by this much, so the new day's key is certain when the state is rebuilt. */
const MIDNIGHT_SLACK_MS = 1000
export const DEFAULT_QUOTA_TIME_ZONE = 'America/Los_Angeles'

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
  /** The usage meter's reset zone (`config.usage.resetTimeZone`). */
  quotaTimeZone?: string
}): SpendState {
  const { store, usage, now, budgetUsd } = q
  const day = localDayKey(now)
  const weekStart = addDays(day, -6)
  const quotaDay = usageDayKey(now, q.quotaTimeZone ?? DEFAULT_QUOTA_TIME_ZONE)

  const period = (from: string, rows: { costUsd: number; tokens: number; unpriced: number }[], quotaFrom: string): SpendPeriod => ({
    costUsd: rows.reduce((a, r) => a + r.costUsd, 0),
    tokens: rows.reduce((a, r) => a + r.tokens, 0),
    unpriced: rows.reduce((a, r) => a + r.unpriced, 0),
    bySource: store.bySource(from, day),
    top: store.top(from, day, 3),
    geminiTokens: usage.tokensBetween(quotaFrom, quotaDay),
  })

  const weekRows = store.days(weekStart, day)
  const prior = store.days(addDays(day, -7), addDays(day, -1))

  return {
    day,
    budgetUsd,
    today: period(day, weekRows.slice(-1), quotaDay),
    week: period(weekStart, weekRows, addDays(quotaDay, -6)),
    days: weekRows.map((r) => ({ day: r.day, costUsd: r.costUsd })),
    usualDayUsd: median(prior.filter((r) => r.costUsd > 0).map((r) => r.costUsd)),
  }
}

/** Records what agent work cost and serves the aggregate the UI reads. */
export class SpendLedger {
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private midnightTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  constructor(
    private store: SpendStore,
    private usage: UsageStore,
    private getBudget: () => number | null,
    private getQuotaTimeZone: () => string | undefined = () => DEFAULT_QUOTA_TIME_ZONE,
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
      specialistId: r.specialistId,
      costUsd: r.usage ? r.usage.costUsd : null,
      tokensIn: r.usage?.tokensIn ?? 0,
      tokensOut: r.usage?.tokensOut ?? 0,
      tokensCache: r.usage?.tokensCache ?? 0,
    })
    this.scheduleChange()
  }

  state(now: number = Date.now()): SpendState {
    return buildSpendState({ store: this.store, usage: this.usage, now, budgetUsd: this.getBudget(), quotaTimeZone: this.getQuotaTimeZone() })
  }

  /** Also fires just after each local midnight, so "today" rolls over with no spend recorded. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn)
    this.armMidnight()
    return () => this.listeners.delete(fn)
  }

  /** Drops a pending change notice and the midnight timer (daemon shutdown). */
  dispose(): void {
    this.disposed = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    if (this.midnightTimer) clearTimeout(this.midnightTimer)
    this.midnightTimer = null
  }

  private armMidnight(): void {
    if (this.disposed || this.midnightTimer) return
    this.midnightTimer = setTimeout(() => {
      this.midnightTimer = null
      if (this.disposed) return
      this.notify()
      this.armMidnight()
    }, msUntilNextLocalMidnight(Date.now()) + MIDNIGHT_SLACK_MS)
    this.midnightTimer.unref?.()
  }

  private notify(): void {
    for (const fn of this.listeners) {
      // One broken listener must not starve the others.
      try { fn() } catch (e) { console.error('[YURI:spend] change listener failed:', e) }
    }
  }

  private scheduleChange(): void {
    if (this.disposed) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      this.notify()
    }, CHANGE_DEBOUNCE_MS)
  }
}
