// packages/memory-engine/src/harness-store.ts
//
// Durable run ledger (H2) for Yuri's harness layer.
// Stores runs, attempts, and feedback without prompt bodies or PII leaks.
// Provides honest outcomes: verified_success, user_accepted, corrected,
// user_rejected, failed, timed_out, cancelled, unknown.

import { getDb, type DB } from './db';

export type HarnessOutcome =
  | 'verified_success'
  | 'user_accepted'
  | 'corrected'
  | 'user_rejected'
  | 'failed'
  | 'timed_out'
  | 'cancelled'
  | 'unknown';

export type HarnessRunStatus = 'running' | 'completed' | 'failed' | 'interrupted' | 'cancelled';

export interface HarnessRunInput {
  runId: string;
  kind: 'think' | 'job' | 'routine' | 'bootstrap';
  origin: string;
  taskSummary: string;
  taskClass?: string;
  workspace?: string;
  profile?: string;
  tier?: string;
  policyReason?: string;
  skills?: string;
  briefHash?: string;
  briefBytes?: number;
  harnessVersion?: number;
  createdAt?: number;
}

export interface HarnessRun extends HarnessRunInput {
  status: HarnessRunStatus;
  outcome?: HarnessOutcome;
  outcomeSource?: string;
  createdAt: number;
  finishedAt?: number;
}

export interface HarnessAttempt {
  attemptId: string;
  runId: string;
  agent: string;
  model?: string;
  effort?: string;
  tier?: 'fast' | 'deep' | 'max';
  externalSession?: string;
  startedAt: number;
  endedAt?: number;
  status: 'running' | 'ok' | 'failed' | 'cancelled';
  errorType?: string;
  fallbackReason?: string;
  costUsd?: number;
  costState?: 'reported' | 'estimated' | 'unavailable';
  tokensIn?: number;
  tokensOut?: number;
}

export interface HarnessFeedback {
  id?: number;
  runId: string;
  label: string;
  source: 'rule' | 'user' | 'verifier' | 'learner';
  confidence?: number;
  target?: string;
  notes?: string;
  at: number;
}

export class HarnessStore {
  private db: DB;
  private changeListeners: Array<() => void> = [];

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  onChange(listener: () => void): () => void {
    this.changeListeners.push(listener);
    return () => {
      this.changeListeners = this.changeListeners.filter((l) => l !== listener);
    };
  }

  private notifyChange(): void {
    for (const listener of this.changeListeners) {
      try { listener(); } catch { /* ok */ }
    }
  }

  /**
   * Starts a new run in the ledger with status 'running'.
   */
  startRun(input: HarnessRunInput): void {
    const createdAt = input.createdAt ?? Date.now();
    const version = input.harnessVersion ?? 1;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO harness_runs (
          run_id, kind, origin, task_summary, task_class, workspace, profile, tier,
          policy_reason, skills, brief_hash, brief_bytes, harness_version, status,
          outcome, outcome_source, created_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', NULL, NULL, ?, NULL)`,
      )
      .run(
        input.runId,
        input.kind,
        input.origin,
        input.taskSummary,
        input.taskClass ?? null,
        input.workspace ?? null,
        input.profile ?? null,
        input.tier ?? null,
        input.policyReason ?? null,
        input.skills ?? null,
        input.briefHash ?? null,
        input.briefBytes ?? null,
        version,
        createdAt,
      );
    this.notifyChange();
  }

  /**
   * Marks a run finished with an honest outcome.
   */
  finishRun(
    runId: string,
    outcome: HarnessOutcome,
    outcomeSource?: string,
    status?: HarnessRunStatus,
    finishedAt?: number,
  ): void {
    const end = finishedAt ?? Date.now();
    const defaultStatus: HarnessRunStatus =
      outcome === 'verified_success' || outcome === 'user_accepted'
        ? 'completed'
        : outcome === 'cancelled'
        ? 'cancelled'
        : 'failed';
    const s = status ?? defaultStatus;

    this.db
      .prepare(
        `UPDATE harness_runs
         SET status = ?, outcome = ?, outcome_source = ?, finished_at = ?
         WHERE run_id = ?`,
      )
      .run(s, outcome, outcomeSource ?? null, end, runId);
    this.notifyChange();
  }

  /**
   * Retrieves a run by its runId (the BrainTasks taskId).
   */
  getRun(runId: string): HarnessRun | undefined {
    const row = this.db.prepare('SELECT * FROM harness_runs WHERE run_id = ?').get(runId) as any;
    return row ? toRun(row) : undefined;
  }

  /**
   * Lists runs with optional limit and filters.
   */
  listRuns(opts: { limit?: number; kind?: string; status?: HarnessRunStatus; outcome?: HarnessOutcome } = {}): HarnessRun[] {
    const limit = opts.limit ?? 50;
    const conds: string[] = [];
    const params: any[] = [];

    if (opts.kind) {
      conds.push('kind = ?');
      params.push(opts.kind);
    }
    if (opts.status) {
      conds.push('status = ?');
      params.push(opts.status);
    }
    if (opts.outcome) {
      conds.push('outcome = ?');
      params.push(opts.outcome);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    params.push(limit);

    const rows = this.db
      .prepare(`SELECT * FROM harness_runs ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as any[];
    return rows.map(toRun);
  }

  /**
   * Inserts or updates an attempt for a run.
   */
  recordAttempt(a: HarnessAttempt): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO harness_attempts (
          attempt_id, run_id, agent, model, effort, external_session,
          started_at, ended_at, status, error_type, fallback_reason, tier,
          cost_usd, cost_state, tokens_in, tokens_out
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        a.attemptId,
        a.runId,
        a.agent,
        a.model ?? null,
        a.effort ?? null,
        a.externalSession ?? null,
        a.startedAt,
        a.endedAt ?? null,
        a.status,
        a.errorType ?? null,
        a.fallbackReason ?? null,
        a.tier ?? null,
        a.costUsd ?? null,
        a.costState ?? null,
        a.tokensIn ?? null,
        a.tokensOut ?? null,
      );
  }

  /**
   * Finishes an attempt.
   */
  finishAttempt(
    attemptId: string,
    status: 'ok' | 'failed' | 'cancelled',
    opts: {
      endedAt?: number;
      errorType?: string;
      fallbackReason?: string;
      costUsd?: number;
      costState?: 'reported' | 'estimated' | 'unavailable';
      tokensIn?: number;
      tokensOut?: number;
    } = {},
  ): void {
    const ended = opts.endedAt ?? Date.now();
    this.db
      .prepare(
        `UPDATE harness_attempts
         SET status = ?, ended_at = ?,
             error_type = coalesce(?, error_type),
             fallback_reason = coalesce(?, fallback_reason),
             cost_usd = coalesce(?, cost_usd),
             cost_state = coalesce(?, cost_state, CASE WHEN coalesce(?, cost_usd) IS NOT NULL THEN 'reported' ELSE 'unavailable' END),
             tokens_in = coalesce(?, tokens_in),
             tokens_out = coalesce(?, tokens_out)
         WHERE attempt_id = ?`,
      )
      .run(
        status,
        ended,
        opts.errorType ?? null,
        opts.fallbackReason ?? null,
        opts.costUsd ?? null,
        opts.costState ?? null,
        opts.costUsd ?? null,
        opts.tokensIn ?? null,
        opts.tokensOut ?? null,
        attemptId,
      );
    this.notifyChange();
  }

  /**
   * Lists attempts for a given runId, ordered chronologically.
   */
  listAttempts(runId: string): HarnessAttempt[] {
    const rows = this.db
      .prepare('SELECT * FROM harness_attempts WHERE run_id = ? ORDER BY started_at ASC')
      .all(runId) as any[];
    return rows.map(toAttempt);
  }

  /**
   * Records a user/rule/verifier feedback signal for a run.
   */
  recordFeedback(fb: Omit<HarnessFeedback, 'id'>): void {
    this.db
      .prepare(
        `INSERT INTO harness_feedback (run_id, label, source, confidence, target, notes, at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(fb.runId, fb.label, fb.source, fb.confidence ?? null, fb.target ?? null, fb.notes ?? null, fb.at);
    this.notifyChange();
  }

  /**
   * Lists feedback entries, optionally filtered by runId.
   */
  listFeedback(runId?: string): HarnessFeedback[] {
    const where = runId ? 'WHERE run_id = ?' : '';
    const params = runId ? [runId] : [];
    const rows = this.db
      .prepare(`SELECT * FROM harness_feedback ${where} ORDER BY at ASC`)
      .all(...params) as any[];
    return rows.map((r) => ({
      id: r.id,
      runId: r.run_id,
      label: r.label,
      source: r.source,
      confidence: r.confidence ?? undefined,
      target: r.target ?? undefined,
      notes: r.notes ?? undefined,
      at: r.at,
    }));
  }

  /**
   * Lists feedback entries for a specific label, newest first.
   */
  listFeedbackByLabel(label: string): HarnessFeedback[] {
    const rows = this.db
      .prepare('SELECT * FROM harness_feedback WHERE label = ? ORDER BY at DESC')
      .all(label) as any[];
    return rows.map((r) => ({
      id: r.id,
      runId: r.run_id,
      label: r.label,
      source: r.source,
      confidence: r.confidence ?? undefined,
      target: r.target ?? undefined,
      notes: r.notes ?? undefined,
      at: r.at,
    }));
  }

  /**
   * Sweeps runs left 'running' across daemon restarts/crashes, marking them interrupted.
   */
  sweepInterrupted(now = Date.now()): string[] {
    const rows = this.db
      .prepare("SELECT run_id FROM harness_runs WHERE status = 'running'")
      .all() as Array<{ run_id: string }>;
    if (rows.length === 0) return [];

    const ids = rows.map((r) => r.run_id);
    const placeholders = ids.map(() => '?').join(',');

    this.db
      .prepare(
        `UPDATE harness_runs
         SET status = 'interrupted', outcome = 'failed', outcome_source = 'startup_sweep', finished_at = ?
         WHERE run_id IN (${placeholders})`,
      )
      .run(now, ...ids);

    this.db
      .prepare(
        `UPDATE harness_attempts
         SET status = 'failed', ended_at = ?, error_type = 'interrupted', cost_state = coalesce(cost_state, 'unavailable')
         WHERE run_id IN (${placeholders}) AND status = 'running'`,
      )
      .run(now, ...ids);

    return ids;
  }

  /**
   * Fetches recent attempts joined with run context for policy and evidence calculations (H3).
   */
  getRecentAttempts(limit = 300): Array<{
    runId: string;
    kind: string;
    taskSummary: string;
    taskClass?: string;
    tier?: string;
    outcome?: HarnessOutcome;
    agent: string;
    model?: string;
    status: string;
    costUsd?: number;
    costState?: 'reported' | 'estimated' | 'unavailable';
    durationMs?: number;
    endedAt: number;
  }> {
    const rows = this.db
      .prepare(
        `SELECT
           a.run_id, r.kind, r.task_summary, r.task_class, COALESCE(a.tier, r.tier) AS tier,
           r.outcome, a.agent, a.model, a.status, a.cost_usd, a.cost_state,
           (a.ended_at - a.started_at) as duration_ms,
           a.ended_at
         FROM harness_attempts a
         JOIN harness_runs r ON a.run_id = r.run_id
         WHERE a.ended_at IS NOT NULL
         ORDER BY a.started_at DESC
         LIMIT ?`,
      )
      .all(limit) as any[];

    return rows.map((r) => ({
      runId: r.run_id,
      kind: r.kind,
      taskSummary: r.task_summary,
      taskClass: r.task_class ?? undefined,
      tier: r.tier ?? undefined,
      outcome: r.outcome ?? undefined,
      agent: r.agent,
      model: r.model ?? undefined,
      status: r.status,
      costUsd: r.cost_usd ?? undefined,
      costState: r.cost_state ?? undefined,
      durationMs: r.duration_ms ?? undefined,
      endedAt: r.ended_at,
    }));
  }

  /**
   * Prunes runs older than the retention threshold (default: 90 days).
   * Cascades deletion to attempts and feedback.
   */
  prune(retentionDays = 90, now = Date.now()): { runsDeleted: number } {
    const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
    const oldRuns = this.db
      .prepare('SELECT run_id FROM harness_runs WHERE created_at < ?')
      .all(cutoff) as Array<{ run_id: string }>;

    if (oldRuns.length === 0) return { runsDeleted: 0 };

    const ids = oldRuns.map((r) => r.run_id);
    const placeholders = ids.map(() => '?').join(',');

    this.db.prepare(`DELETE FROM harness_feedback WHERE run_id IN (${placeholders})`).run(...ids);
    this.db.prepare(`DELETE FROM harness_attempts WHERE run_id IN (${placeholders})`).run(...ids);
    const res = this.db.prepare(`DELETE FROM harness_runs WHERE run_id IN (${placeholders})`).run(...ids);

    return { runsDeleted: res.changes };
  }
}

function toRun(r: any): HarnessRun {
  return {
    runId: r.run_id,
    kind: r.kind,
    origin: r.origin,
    taskSummary: r.task_summary,
    taskClass: r.task_class ?? undefined,
    workspace: r.workspace ?? undefined,
    profile: r.profile ?? undefined,
    tier: r.tier ?? undefined,
    policyReason: r.policy_reason ?? undefined,
    skills: r.skills ?? undefined,
    briefHash: r.brief_hash ?? undefined,
    briefBytes: r.brief_bytes ?? undefined,
    harnessVersion: r.harness_version,
    status: r.status,
    outcome: r.outcome ?? undefined,
    outcomeSource: r.outcome_source ?? undefined,
    createdAt: r.created_at,
    finishedAt: r.finished_at ?? undefined,
  };
}

function toAttempt(r: any): HarnessAttempt {
  return {
    attemptId: r.attempt_id,
    runId: r.run_id,
    agent: r.agent,
    model: r.model ?? undefined,
    effort: r.effort ?? undefined,
    tier: r.tier ?? undefined,
    externalSession: r.external_session ?? undefined,
    startedAt: r.started_at,
    endedAt: r.ended_at ?? undefined,
    status: r.status,
    errorType: r.error_type ?? undefined,
    fallbackReason: r.fallback_reason ?? undefined,
    costUsd: r.cost_usd ?? undefined,
    costState: r.cost_state ?? undefined,
    tokensIn: r.tokens_in ?? undefined,
    tokensOut: r.tokens_out ?? undefined,
  };
}
