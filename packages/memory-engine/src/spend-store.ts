import type { DB } from './db';
import { getDb } from './db';
import { addDays } from './day-key';

export type SpendSource = 'think' | 'job' | 'routine' | 'delegated' | 'brain-job' | 'judge';

export interface SpendEntryInput {
  at: number;
  /** Local day the work finished on (a run ending 00:05 belongs to the new day). */
  day: string;
  source: SpendSource;
  agent: string;
  refId: string;
  label: string;
  model?: string;
  /** null = the provider reported no price (counted as `unpriced`, adds 0). */
  costUsd: number | null;
  tokensIn: number;
  tokensOut: number;
  tokensCache: number;
  specialistId?: string;
}

/** Append-only ledger of what Yuri's agent work cost. Synchronous, caller-driven. */
export class SpendStore {
  private db: DB;

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  record(e: SpendEntryInput): void {
    this.db
      .prepare(
        `INSERT INTO spend_entries (at, day, source, agent, ref_id, label, model, cost_usd, tokens_in, tokens_out, tokens_cache, specialist_id)
         VALUES (@at, @day, @source, @agent, @refId, @label, @model, @costUsd, @tokensIn, @tokensOut, @tokensCache, @specialistId)`,
      )
      .run({ ...e, model: e.model ?? null, specialistId: e.specialistId ?? null });
  }

  /** One row per day from `fromDay` to `toDay` inclusive, empty days included, oldest first. */
  days(fromDay: string, toDay: string): { day: string; costUsd: number; tokens: number; unpriced: number }[] {
    const rows = this.db
      .prepare(
        `SELECT day,
                COALESCE(SUM(cost_usd), 0) AS cost,
                SUM(tokens_in + tokens_out + tokens_cache) AS tokens,
                SUM(CASE WHEN cost_usd IS NULL THEN 1 ELSE 0 END) AS unpriced
         FROM spend_entries WHERE day BETWEEN ? AND ? GROUP BY day`,
      )
      .all(fromDay, toDay) as { day: string; cost: number; tokens: number; unpriced: number }[];
    const byDay = new Map(rows.map((r) => [r.day, r]));
    const out: { day: string; costUsd: number; tokens: number; unpriced: number }[] = [];
    for (let d = fromDay; d <= toDay; d = addDays(d, 1)) {
      const r = byDay.get(d);
      out.push({ day: d, costUsd: r?.cost ?? 0, tokens: r?.tokens ?? 0, unpriced: r?.unpriced ?? 0 });
    }
    return out;
  }

  bySource(
    fromDay: string,
    toDay: string,
  ): { source: SpendSource; agent: string; runs: number; costUsd: number; tokens: number; unpriced: number }[] {
    const rows = this.db
      .prepare(
        `SELECT source, agent,
                COUNT(*) AS runs,
                COALESCE(SUM(cost_usd), 0) AS cost,
                SUM(tokens_in + tokens_out + tokens_cache) AS tokens,
                SUM(CASE WHEN cost_usd IS NULL THEN 1 ELSE 0 END) AS unpriced
         FROM spend_entries WHERE day BETWEEN ? AND ?
         GROUP BY source, agent ORDER BY cost DESC, source, agent`,
      )
      .all(fromDay, toDay) as any[];
    return rows.map((r) => ({
      source: r.source, agent: r.agent, runs: r.runs, costUsd: r.cost, tokens: r.tokens, unpriced: r.unpriced,
    }));
  }

  /** The costliest work items, summed by refId. */
  top(fromDay: string, toDay: string, limit: number): { refId: string; label: string; source: SpendSource; agent: string; costUsd: number }[] {
    const rows = this.db
      .prepare(
        `SELECT ref_id, label, source, agent, COALESCE(SUM(cost_usd), 0) AS cost
         FROM spend_entries WHERE day BETWEEN ? AND ?
         GROUP BY ref_id ORDER BY cost DESC, MAX(at) DESC LIMIT ?`,
      )
      .all(fromDay, toDay, limit) as any[];
    return rows.map((r) => ({ refId: r.ref_id, label: r.label, source: r.source, agent: r.agent, costUsd: r.cost }));
  }
}
