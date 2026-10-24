import { localDayKey } from '@yuri/memory-engine'
import type { SpendLedger } from './ledger'

/** The kv row holding the local day the user said "start anyway" on. */
export const SPEND_ACK_KEY = 'spend_ack_day'

export interface SpendKv {
  get(k: string): string | null
  set(k: string, v: string): void
}

/**
 * The daily budget as a soft limit. Over it, a new think or job asks once on screen; a yes
 * covers the rest of that local day. Routine runs never come through here.
 */
export class SpendGuard {
  /** The day the crossing was last reported (in memory: a restart may report it once more). */
  private crossedDay: string | null = null

  constructor(
    private ledger: SpendLedger,
    private getBudget: () => number | null,
    private kv: SpendKv,
    private now: () => number = Date.now,
  ) {}

  private over(at: number): boolean {
    const budget = this.getBudget()
    if (budget == null) return false
    return this.ledger.state(at).today.costUsd >= budget
  }

  needsAsk(): boolean {
    const at = this.now()
    if (this.kv.get(SPEND_ACK_KEY) === localDayKey(at)) return false
    return this.over(at)
  }

  acknowledge(): void {
    this.kv.set(SPEND_ACK_KEY, localDayKey(this.now()))
  }

  /** True the first time it is called on a day that is over budget; false after, and while under. */
  firstCrossingToday(): boolean {
    const at = this.now()
    const day = localDayKey(at)
    if (this.crossedDay === day || !this.over(at)) return false
    this.crossedDay = day
    return true
  }
}

/** The approval card's question, e.g. "You're over today's $3.00 budget. Start this anyway?" */
export function overBudgetAction(budgetUsd: number): string {
  return `You're over today's $${budgetUsd.toFixed(2)} budget. Start this anyway?`
}

/** What the think / dispatch tool returns when the user says no (or does not answer). */
export const OVER_BUDGET_REFUSAL = "You're over today's budget, so I didn't start it."

/** update_spend's value: null clears; anything else must be a number in (0, 1000]. */
export function parseDailyBudget(v: unknown): { ok: true; value: number | null } | { ok: false } {
  if (v === null) return { ok: true, value: null }
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > 1000) return { ok: false }
  return { ok: true, value: v }
}
