import type { DB } from './db';
import { getDb } from './db';

/** A per-(provider, model, day) usage tally for model-quota monitoring. */
export interface ModelUsage {
  provider: string;
  model: string;
  /** Calendar day in the quota-reset timezone, 'YYYY-MM-DD'. */
  day: string;
  requests: number;
  tokensIn: number;
  tokensOut: number;
  errors: number;
  lastUsedAt: number | null;
  lastErrorAt: number | null;
}

export interface UsageDelta {
  tokensIn?: number;
  tokensOut?: number;
  /** True if this call failed (still counts as one request against quota). */
  error?: boolean;
  /** Override timestamp (ms); defaults to Date.now(). */
  at?: number;
}

/** Calendar day ('YYYY-MM-DD') for `ms` in the given IANA timezone. */
export function usageDayKey(ms: number, timeZone = 'America/Los_Angeles'): string {
  // en-CA formats as YYYY-MM-DD, which is exactly the key we want.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(ms));
}

function rowToUsage(r: any): ModelUsage {
  return {
    provider: r.provider,
    model: r.model,
    day: r.day,
    requests: r.requests,
    tokensIn: r.tokens_in,
    tokensOut: r.tokens_out,
    errors: r.errors,
    lastUsedAt: r.last_used_at ?? null,
    lastErrorAt: r.last_error_at ?? null,
  };
}

/**
 * Synchronous SQLite store for per-model daily usage tallies (mirrors the other
 * stores: caller-driven, no network/model deps). One row per provider+model+day;
 * `increment` upserts so the running count survives daemon restarts within a day.
 */
export class UsageStore {
  private db: DB;

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  increment(provider: string, model: string, day: string, delta: UsageDelta = {}): ModelUsage {
    const at = delta.at ?? Date.now();
    const tin = delta.tokensIn ?? 0;
    const tout = delta.tokensOut ?? 0;
    const err = delta.error ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO model_usage (provider, model, day, requests, tokens_in, tokens_out, errors, last_used_at, last_error_at)
         VALUES (@provider, @model, @day, 1, @tin, @tout, @err, @at, @errAt)
         ON CONFLICT(provider, model, day) DO UPDATE SET
           requests      = requests + 1,
           tokens_in     = tokens_in + @tin,
           tokens_out    = tokens_out + @tout,
           errors        = errors + @err,
           last_used_at  = @at,
           last_error_at = CASE WHEN @err = 1 THEN @at ELSE last_error_at END`,
      )
      .run({ provider, model, day, tin, tout, err, at, errAt: err ? at : null });
    return this.get(provider, model, day)!;
  }

  get(provider: string, model: string, day: string): ModelUsage | undefined {
    const r = this.db
      .prepare('SELECT * FROM model_usage WHERE provider = ? AND model = ? AND day = ?')
      .get(provider, model, day);
    return r ? rowToUsage(r) : undefined;
  }

  listByDay(day: string): ModelUsage[] {
    const rows = this.db
      .prepare('SELECT * FROM model_usage WHERE day = ? ORDER BY provider, model')
      .all(day) as any[];
    return rows.map(rowToUsage);
  }

  /** Sum of tokens_in + tokens_out across all models for days in [fromDay, toDay]. */
  tokensBetween(fromDay: string, toDay: string): number {
    const r = this.db
      .prepare('SELECT COALESCE(SUM(tokens_in + tokens_out), 0) AS t FROM model_usage WHERE day BETWEEN ? AND ?')
      .get(fromDay, toDay) as { t: number };
    return r.t;
  }
}
