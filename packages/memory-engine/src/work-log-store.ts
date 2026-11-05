import { getDb, type DB } from './db';

/** One finished background-agent job, as Yuri remembers it. */
export interface WorkLogEntry {
  id: string;
  agent: string;
  task: string;
  status: string;
  /** What it concluded — opencode's compacted summary when it made one, else its final answer. */
  outcome?: string;
  /** Files it changed, when known. */
  files?: string[];
  /** The agent's session (opencode), to reopen or continue it. */
  sessionId?: string;
  directory?: string;
  startedAt: number;
  endedAt?: number;
  specialistId?: string;
  brain?: string;
  model?: string;
  flagged?: boolean;
}

export interface HistoryQuery { specialistId?: string; before?: number; limit?: number }
export interface HistoryRow {
  jobId: string; specialistId: string; specialistName: string; task: string; status: string;
  outcome: string | null; brain: string | null; model: string | null; startedAt: number; endedAt: number | null;
  costUsd: number | null; tokensIn: number; tokensOut: number;
  flagged: boolean;
}
export interface HistoryPage { rows: HistoryRow[]; hasMore: boolean }

/** Long enough to keep the gist of a result, short enough that the last few
 *  fit in her prompt. */
export const OUTCOME_CAP = 1500;

/**
 * Background agent work across restarts. Synchronous (better-sqlite3) and free
 * of network/model deps, like the other stores: the caller extracts the outcome.
 */
export class WorkLogStore {
  private db: DB;

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  /** Insert or replace by id — a job is recorded once, when it ends. */
  record(e: WorkLogEntry): void {
    const outcome = e.outcome ? (e.outcome.length > OUTCOME_CAP ? `${e.outcome.slice(0, OUTCOME_CAP)}…` : e.outcome) : null;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO work_log (id, agent, task, status, outcome, files, session_id, directory, started_at, ended_at, specialist_id, brain, model, flagged)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        e.id, e.agent, e.task, e.status, outcome,
        e.files?.length ? JSON.stringify(e.files) : null,
        e.sessionId ?? null, e.directory ?? null, e.startedAt, e.endedAt ?? null, e.specialistId ?? null, e.brain ?? null, e.model ?? null, e.flagged ? 1 : 0,
      );
  }

  /** One job by id, e.g. to continue it. */
  get(id: string): WorkLogEntry | undefined {
    const r = this.db.prepare('SELECT * FROM work_log WHERE id = ?').get(id) as any;
    return r ? toEntry(r) : undefined;
  }

  /** Newest first. */
  recent(limit = 5): WorkLogEntry[] {
    const rows = this.db.prepare('SELECT * FROM work_log ORDER BY started_at DESC LIMIT ?').all(limit) as any[];
    return rows.map(toEntry);
  }

  /** Pages completed specialist work; spend is optional when a run reported no ledger row. */
  historyPage(query: HistoryQuery = {}): HistoryPage {
    const limit = Math.max(1, Math.min(200, Math.floor(query.limit ?? 50)));
    const where: string[] = ['w.specialist_id IS NOT NULL'];
    const params: (string | number)[] = [];
    if (query.specialistId) { where.push('w.specialist_id = ?'); params.push(query.specialistId); }
    if (query.before !== undefined) { where.push('w.started_at < ?'); params.push(query.before); }
    params.push(limit + 1);
    const rows = this.db.prepare(
      `SELECT w.id, w.specialist_id, s.name AS specialist_name, w.task, w.status, w.outcome,
              w.brain, w.model, w.flagged, w.started_at, w.ended_at, SUM(se.cost_usd) AS cost_usd,
              COALESCE(SUM(se.tokens_in), 0) AS tokens_in, COALESCE(SUM(se.tokens_out), 0) AS tokens_out
       FROM work_log w
       LEFT JOIN specialists s ON s.id = w.specialist_id
       LEFT JOIN spend_entries se ON se.ref_id = w.id
       WHERE ${where.join(' AND ')}
       GROUP BY w.id
       ORDER BY w.started_at DESC, w.id DESC
       LIMIT ?`,
    ).all(...params) as any[];
    const hasMore = rows.length > limit;
    return {
      rows: rows.slice(0, limit).map((row) => ({
        jobId: row.id,
        specialistId: row.specialist_id,
        specialistName: row.specialist_name ?? '',
        task: row.task,
        status: row.status,
        outcome: row.outcome ?? null,
        brain: row.brain ?? null,
        model: row.model ?? null,
        startedAt: row.started_at,
        endedAt: row.ended_at ?? null,
        costUsd: row.cost_usd ?? null,
        tokensIn: row.tokens_in,
        tokensOut: row.tokens_out,
        flagged: !!row.flagged,
      })),
      hasMore,
    };
  }
}

function toEntry(r: any): WorkLogEntry {
  return {
    id: r.id,
    agent: r.agent,
    task: r.task,
    status: r.status,
    outcome: r.outcome ?? undefined,
    files: r.files ? (JSON.parse(r.files) as string[]) : undefined,
    sessionId: r.session_id ?? undefined,
    directory: r.directory ?? undefined,
    startedAt: r.started_at,
    endedAt: r.ended_at ?? undefined,
    specialistId: r.specialist_id ?? undefined,
    brain: r.brain ?? undefined,
    model: r.model ?? undefined,
    ...(r.flagged ? { flagged: true } : {}),
  };
}
