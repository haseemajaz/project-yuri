import type { DB } from './db';
import { getDb } from './db';

export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
export const WEEKDAYS: readonly Weekday[] = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export type RoutineSchedule =
  | { type: 'once'; at: string }
  | { type: 'daily'; time: string; days?: Weekday[] }
  | { type: 'weekly'; day: Weekday; time: string }
  | { type: 'every'; minutes: number };

export type RoutineDelivery = 'next_greeting' | 'now' | 'quiet';
export type RoutineRunStatus = 'running' | 'ready' | 'delivered' | 'failed' | 'skipped';
export type DeliveredVia = 'spoken' | 'superseded' | 'stale' | 'quiet';

export interface Routine {
  id: string;
  name: string;
  instruction: string;
  schedule: RoutineSchedule;
  delivery: RoutineDelivery;
  allowChanges: boolean;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  /** `every` slots are anchorAt + k·minutes. */
  anchorAt: number;
  nextRunAt: number | null;
  lastRunId: string | null;
  /** Which brain agent should run this routine (opencode, claude, agy, codex). Optional — falls back to primary brain. */
  agent?: string;
  /** Specific model to use (e.g., 'sonnet', 'gemini-3.8-flash-high'). Optional — uses agent's default if not set. */
  model?: string;
}

export interface RoutineRun {
  id: string;
  routineId: string;
  scheduledFor: number;
  late: boolean;
  startedAt: number | null;
  finishedAt: number | null;
  status: RoutineRunStatus;
  summary: string | null;
  detailsMd: string | null;
  error: string | null;
  jobId: string | null;
  deliveredAt: number | null;
  deliveredVia: DeliveredVia | null;
}

// Column for each patchable run field.
const RUN_COLUMNS: Record<string, string> = {
  scheduledFor: 'scheduled_for', late: 'late', startedAt: 'started_at', finishedAt: 'finished_at',
  status: 'status', summary: 'summary', detailsMd: 'details_md', error: 'error', jobId: 'job_id',
  deliveredAt: 'delivered_at', deliveredVia: 'delivered_via',
};

/** Persistence only — schedule math (nextRunAt) is the caller's job. */
export class RoutineStore {
  private db: DB;
  constructor(db: DB = getDb()) { this.db = db; }

  save(r: Routine): void {
    this.db.prepare(
      `INSERT OR REPLACE INTO routines (id,name,instruction,schedule_json,delivery,allow_changes,enabled,created_at,updated_at,anchor_at,next_run_at,last_run_id,agent,model)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      r.id, r.name, r.instruction, JSON.stringify(r.schedule), r.delivery,
      r.allowChanges ? 1 : 0, r.enabled ? 1 : 0, r.createdAt, r.updatedAt, r.anchorAt,
      r.nextRunAt, r.lastRunId, r.agent ?? null, r.model ?? null,
    );
  }

  get(id: string): Routine | undefined {
    const row = this.db.prepare('SELECT * FROM routines WHERE id = ?').get(id);
    return row ? rowToRoutine(row) : undefined;
  }

  findByName(name: string): Routine | undefined {
    const row = this.db.prepare(
      'SELECT * FROM routines WHERE lower(trim(name)) = lower(trim(?)) ORDER BY created_at LIMIT 1',
    ).get(name);
    return row ? rowToRoutine(row) : undefined;
  }

  list(): Routine[] {
    return (this.db.prepare('SELECT * FROM routines ORDER BY created_at ASC').all() as any[]).map(rowToRoutine);
  }

  listDue(now: number): Routine[] {
    return (this.db.prepare(
      'SELECT * FROM routines WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at ASC',
    ).all(now) as any[]).map(rowToRoutine);
  }

  earliestNextRunAt(): number | null {
    const row = this.db.prepare(
      'SELECT MIN(next_run_at) AS t FROM routines WHERE enabled = 1 AND next_run_at IS NOT NULL',
    ).get() as any;
    return row?.t ?? null;
  }

  /** Removes the routine and its runs. */
  delete(id: string): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM routine_runs WHERE routine_id = ?').run(id);
      this.db.prepare('DELETE FROM routines WHERE id = ?').run(id);
    })();
  }

  insertRun(run: RoutineRun): void {
    this.db.prepare(
      `INSERT INTO routine_runs (id,routine_id,scheduled_for,late,started_at,finished_at,status,summary,details_md,error,job_id,delivered_at,delivered_via)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      run.id, run.routineId, run.scheduledFor, run.late ? 1 : 0, run.startedAt, run.finishedAt, run.status,
      run.summary, run.detailsMd, run.error, run.jobId, run.deliveredAt, run.deliveredVia,
    );
  }

  updateRun(id: string, patch: Partial<Omit<RoutineRun, 'id' | 'routineId'>>): void {
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      const col = RUN_COLUMNS[key];
      if (!col) continue;
      sets.push(`${col} = ?`);
      values.push(typeof value === 'boolean' ? (value ? 1 : 0) : value);
    }
    if (sets.length === 0) return;
    this.db.prepare(`UPDATE routine_runs SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  }

  getRun(id: string): RoutineRun | undefined {
    const row = this.db.prepare('SELECT * FROM routine_runs WHERE id = ?').get(id);
    return row ? rowToRun(row) : undefined;
  }

  listRuns(routineId: string, limit = 20): RoutineRun[] {
    return (this.db.prepare(
      'SELECT * FROM routine_runs WHERE routine_id = ? ORDER BY scheduled_for DESC LIMIT ?',
    ).all(routineId, limit) as any[]).map(rowToRun);
  }

  listUndelivered(): RoutineRun[] {
    return (this.db.prepare(
      `SELECT * FROM routine_runs WHERE status IN ('ready','failed') AND delivered_at IS NULL
       ORDER BY COALESCE(finished_at, scheduled_for) DESC`,
    ).all() as any[]).map(rowToRun);
  }

  /** ready → delivered; a failed run keeps 'failed' but records how it was surfaced. */
  markDelivered(ids: string[], via: DeliveredVia, at: number): void {
    if (ids.length === 0) return;
    const stmt = this.db.prepare(
      `UPDATE routine_runs SET delivered_at = ?, delivered_via = ?,
         status = CASE WHEN status = 'ready' THEN 'delivered' ELSE status END
       WHERE id = ?`,
    );
    this.db.transaction(() => { for (const id of ids) stmt.run(at, via, id); })();
  }

  failInterrupted(reason: string, at: number): number {
    return this.db.prepare(
      `UPDATE routine_runs SET status = 'failed', error = ?, finished_at = ? WHERE status = 'running'`,
    ).run(reason, at).changes;
  }
}

function rowToRoutine(r: any): Routine {
  return {
    id: r.id, name: r.name, instruction: r.instruction, schedule: JSON.parse(r.schedule_json),
    delivery: r.delivery, allowChanges: r.allow_changes === 1, enabled: r.enabled === 1,
    createdAt: r.created_at, updatedAt: r.updated_at, anchorAt: r.anchor_at,
    nextRunAt: r.next_run_at ?? null, lastRunId: r.last_run_id ?? null,
    agent: r.agent ?? undefined, model: r.model ?? undefined,
  };
}

function rowToRun(r: any): RoutineRun {
  return {
    id: r.id, routineId: r.routine_id, scheduledFor: r.scheduled_for, late: r.late === 1,
    startedAt: r.started_at ?? null, finishedAt: r.finished_at ?? null, status: r.status,
    summary: r.summary ?? null, detailsMd: r.details_md ?? null, error: r.error ?? null,
    jobId: r.job_id ?? null, deliveredAt: r.delivered_at ?? null, deliveredVia: r.delivered_via ?? null,
  };
}
