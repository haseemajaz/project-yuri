import { getDb, type DB } from './db';

/** A week or month rolled up from day summaries. Week periods are ISO ('2026-W42'), months '2026-09'. */
export interface PeriodSummary {
  period: string;
  kind: 'week' | 'month';
  startDay: string;
  endDay: string;
  summary: string;
  dayCount: number;
  createdAt: number;
  source: 'thinker';
}

/** Synchronous, free of network/model deps, like the other stores. */
export class PeriodStore {
  private db: DB;

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  put(p: PeriodSummary): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO period_summaries (period, kind, start_day, end_day, summary, day_count, created_at, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(p.period, p.kind, p.startDay, p.endDay, p.summary, p.dayCount, p.createdAt, p.source);
  }

  get(period: string): PeriodSummary | undefined {
    const r = this.db.prepare('SELECT * FROM period_summaries WHERE period = ?').get(period) as any;
    return r ? toPeriod(r) : undefined;
  }

  /** Oldest first. */
  list(kind?: 'week' | 'month'): PeriodSummary[] {
    const rows = (kind
      ? this.db.prepare('SELECT * FROM period_summaries WHERE kind = ? ORDER BY start_day').all(kind)
      : this.db.prepare('SELECT * FROM period_summaries ORDER BY start_day').all()) as any[];
    return rows.map(toPeriod);
  }
}

function toPeriod(r: any): PeriodSummary {
  return {
    period: r.period,
    kind: r.kind,
    startDay: r.start_day,
    endDay: r.end_day,
    summary: r.summary,
    dayCount: r.day_count,
    createdAt: r.created_at,
    source: r.source,
  };
}
