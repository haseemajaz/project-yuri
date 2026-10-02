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
}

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
        `INSERT OR REPLACE INTO work_log (id, agent, task, status, outcome, files, session_id, directory, started_at, ended_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        e.id, e.agent, e.task, e.status, outcome,
        e.files?.length ? JSON.stringify(e.files) : null,
        e.sessionId ?? null, e.directory ?? null, e.startedAt, e.endedAt ?? null,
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
  };
}
