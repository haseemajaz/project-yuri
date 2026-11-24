// apps/daemon/src/routines/runner.ts
//
// Fires routines on their schedule. One precise timer aims at the earliest next_run_at; a 60s
// safety interval backs it up and notices the Mac waking from sleep (a gap between ticks) and a
// system zone change. At most MAX_CONCURRENT_ROUTINE_RUNS run at once, the rest queue FIFO. Each
// run is a job-manager job capped at ROUTINE_RUN_TIMEOUT_MS, with a watchdog behind it in case
// the job never settles. A run always ends `ready` or `failed` (visible), never stuck `running`.

import { randomUUID } from 'node:crypto';
import type { Routine, RoutineRun, RoutineStore } from '@yuri/memory-engine';
import type { ActivityLog } from '../activity-log';
import type { DispatchOpts, Job } from '../job-manager';
import { BRAIN_IDS, type BrainId } from '../brain/brain-choice';
import type { RoutineGrants } from './grants';
import { appendAutoApproved, buildRunPrompt, clampSummary, parseRunOutput } from './output';
import { dueAction, LATE_AFTER_MS, localDayKeyIn, localParts, nextRunAt, systemTimeZone, zonedWallToEpoch } from './schedule';

export const MAX_CONCURRENT_ROUTINE_RUNS = 2;
export const ROUTINE_RUN_TIMEOUT_MS = 10 * 60_000;
export const SAFETY_TICK_MS = 60_000;
export const WAKE_GAP_MS = 2 * 60_000;
/** Past the job's own timeout, by this much, the runner gives up on it settling. */
const WATCHDOG_GRACE_MS = 30_000;
/** setTimeout's ceiling (a signed 32-bit ms count); longer delays fire immediately. */
const MAX_TIMER_MS = 2_147_483_647;

const INTERRUPTED = 'Yuri stopped while this was running';
const TIMED_OUT = 'took longer than 10 minutes';
const EMPTY_REPLY = 'the thinker returned nothing';
const STILL_GOING = 'previous run still going';
const MISSED = "missed while Yuri wasn't running";
const SKIPPED_BY_USER = "you skipped today's run";
const NOT_STARTED = 'Routines are still starting — try again in a moment.';

export interface RoutineJobHandle { jobId: string; done: Promise<string> }

/** One run, as the runner asks for it. `grant` is the run's token for an allow-mode run: it is bound
 *  to the run's opencode session and never written into the prompt. */
export interface RoutineJobRequest {
  label: string;
  prompt: string;
  allowChanges: boolean;
  timeoutMs: number;
  routineRunId: string;
  grant?: string;
  agent?: string;    // Which brain agent should run this routine
  model?: string;    // Specific model to use
}

const isBrainId = (v: unknown): v is BrainId => typeof v === 'string' && (BRAIN_IDS as readonly string[]).includes(v);

/**
 * The job-manager options for a run: read-only (`plan`, readonly rules) unless the routine may
 * make changes (routine-allow rules). It runs on the chosen brain (the router). An allow-mode run's
 * grant is bound in `onSession`: opencode and Claude Code call it as soon as the session exists,
 * before the first prompt, so no permission can be asked before the bind; agy names its session only
 * once it is running, so it binds on capture — and its cards find the grant by the routine run id
 * (RunApprovals, grants.forRun), never by session. The plugin's grant check and the endpoint find it
 * by session.
 */
export function routineJobOptions(
  req: RoutineJobRequest, grants: Pick<RoutineGrants, 'bindSession'>, onSettled: (job: Job, text: string) => void,
): DispatchOpts {
  const grant = req.grant;
  return {
    prompt: req.prompt,
    opencodeAgent: req.allowChanges ? undefined : 'plan',
    profile: req.allowChanges ? 'routine-allow' : 'readonly',
    routineRunId: req.routineRunId,
    timeoutMs: req.timeoutMs,
    origin: 'routine',
    onSettled,
    onSession: grant ? (sid) => grants.bindSession(grant, sid) : undefined,
    // The routine's own brain/model, if it picked one; else the router walks ai.brain as before.
    ...(isBrainId(req.agent) ? { brain: req.agent, ...(req.model ? { model: req.model } : {}) } : {}),
  };
}

export interface RoutineRunnerDeps {
  store: RoutineStore;
  startJob: (req: RoutineJobRequest) => RoutineJobHandle;
  grants: RoutineGrants;
  cancelJob: (jobId: string) => void;
  activityLog: Pick<ActivityLog, 'record'>;
  onChanged: () => void;
  onRunFinished: (run: RoutineRun, routine: Routine) => void;
  now?: () => number;
  tz?: () => string;
}

interface QueuedRun { routineId: string; scheduledFor: number; late: boolean; manual: boolean }

interface ActiveRun {
  runId: string;
  routineId: string;
  name: string;
  jobId: string | null;
  watchdog: ReturnType<typeof setTimeout> | null;
  finished: boolean;
}

type Outcome =
  | { status: 'ready'; summary: string; detailsMd: string }
  | { status: 'failed'; error: string };

export class RoutineRunner {
  private readonly now: () => number;
  private readonly tz: () => string;
  private readonly queue: QueuedRun[] = [];
  /** Routine ids waiting in `queue`, so ticks never enqueue one twice. */
  private readonly queued = new Set<string>();
  /** Running runs, keyed by routine id. */
  private readonly running = new Map<string, ActiveRun>();
  private preciseTimer: ReturnType<typeof setTimeout> | null = null;
  private safetyTimer: ReturnType<typeof setInterval> | null = null;
  private started = false;
  private lastTickAt = 0;
  private lastTz: string | null = null;

  constructor(private readonly deps: RoutineRunnerDeps) {
    this.now = deps.now ?? Date.now;
    this.tz = deps.tz ?? systemTimeZone;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.failInterrupted();
    this.lastTz = this.tz();
    this.tick();
    this.safetyTimer = setInterval(() => this.safetyTick(), SAFETY_TICK_MS);
  }

  stop(): void {
    this.started = false;
    // Queued runs never started; a job settling after stop must not start them either.
    this.queue.length = 0;
    this.queued.clear();
    if (this.preciseTimer) clearTimeout(this.preciseTimer);
    if (this.safetyTimer) clearInterval(this.safetyTimer);
    this.preciseTimer = null;
    this.safetyTimer = null;
  }

  /** Re-aims the precise timer; call after any routine change. */
  rearm(): void {
    if (this.preciseTimer) clearTimeout(this.preciseTimer);
    this.preciseTimer = null;
    if (!this.started) return;
    // A queued routine still has its past next_run_at (it advances when the run starts); aiming
    // at it would spin the timer at 0ms until a slot frees, so it is left out.
    let earliest: number | null = null;
    if (this.queued.size === 0) {
      earliest = this.deps.store.earliestNextRunAt();
    } else {
      for (const r of this.deps.store.list()) {
        if (!r.enabled || r.nextRunAt == null || this.queued.has(r.id)) continue;
        if (earliest === null || r.nextRunAt < earliest) earliest = r.nextRunAt;
      }
    }
    if (earliest === null) return;
    const delay = Math.min(Math.max(earliest - this.now(), 0), MAX_TIMER_MS);
    this.preciseTimer = setTimeout(() => { this.preciseTimer = null; this.tick(); }, delay);
  }

  tick(): void {
    const now = this.now();
    const tz = this.tz();
    this.lastTickAt = now;
    let changed = false;
    if (this.lastTz !== null && tz !== this.lastTz) changed = this.reschedulingForZone(now, tz) || changed;
    this.lastTz = tz;

    for (const r of this.deps.store.listDue(now)) {
      if (this.queued.has(r.id)) {
        // A scheduled slot coming due behind a queued manual run is not fired back-to-back after it.
        if (this.queue.find((q) => q.routineId === r.id)?.manual) {
          this.recordSkip(r, r.nextRunAt!, now, tz, STILL_GOING);
          changed = true;
        }
        continue;
      }
      if (this.running.has(r.id)) {
        this.recordSkip(r, r.nextRunAt!, now, tz, STILL_GOING);
        changed = true;
        continue;
      }
      const action = dueAction(r, now, tz);
      if (action.kind === 'skip') {
        this.recordSkip(r, action.scheduledFor, now, tz, MISSED);
        changed = true;
        // After a gap of more than a day, today's slot may also have passed: it still catches up
        // once (late). Slots on the days in between are covered by the one skip entry.
        const today = this.todaysPassedSlot(r, now, tz);
        if (today !== null) {
          this.deps.store.save({ ...this.deps.store.get(r.id)!, nextRunAt: today });
          this.enqueue({ routineId: r.id, scheduledFor: today, late: now - today > LATE_AFTER_MS, manual: false });
        }
      } else if (action.kind === 'run') {
        this.enqueue({ routineId: r.id, scheduledFor: action.scheduledFor, late: action.late, manual: false });
        changed = true;
      }
    }
    if (this.drain()) changed = true;
    if (changed) this.deps.onChanged();
    this.rearm();
  }

  runNow(routineId: string): { ok: true } | { ok: false; error: string } {
    // Before start() its interrupted-run sweep has not run yet, and would fail this run as a
    // leftover of the previous daemon (routines start only after connectors settle).
    if (!this.started) return { ok: false, error: NOT_STARTED };
    const r = this.deps.store.get(routineId);
    if (!r) return { ok: false, error: 'No such routine.' };
    if (this.running.has(routineId) || this.queued.has(routineId)) return { ok: false, error: 'It is already running.' };
    this.enqueue({ routineId, scheduledFor: this.now(), late: false, manual: true });
    this.drain();
    this.deps.onChanged();
    return { ok: true };
  }

  /** Skips the one run still ahead today (the Home dial's "Skip today"): records a `skipped` run for
   *  that slot and moves next_run_at past it. Reads the Mac's current zone, never a stored one. */
  skipToday(routineId: string, now: number = this.now()): { ok: boolean; error?: string } {
    const r = this.deps.store.get(routineId);
    if (!r) return { ok: false, error: 'No such routine.' };
    if (this.running.has(routineId) || this.queued.has(routineId)) return { ok: false, error: "It's already running" };
    const tz = this.tz();
    const slot = r.nextRunAt;
    if (!r.enabled || slot == null || slot <= now || localDayKeyIn(slot, tz) !== localDayKeyIn(now, tz)) {
      return { ok: false, error: 'Nothing left to skip today' };
    }
    // Recorded as finished now (never a future time, or Lately would date it ahead), but advanced
    // from the slot itself so a later slot the same day (an `every` routine) is not lost.
    this.recordSkip(r, slot, now, tz, SKIPPED_BY_USER, { advanceFrom: slot, detail: SKIPPED_BY_USER });
    this.deps.onChanged();
    this.rearm();
    return { ok: true };
  }

  isRunning(routineId: string): boolean {
    return this.running.has(routineId);
  }

  /** Stops a routine's queued or running run — used when it is deleted, so no result or error is
   *  surfaced for it (the routine and its runs are going away). */
  cancelRoutine(routineId: string): void {
    let changed = false;
    if (this.queued.delete(routineId)) {
      const i = this.queue.findIndex((q) => q.routineId === routineId);
      if (i >= 0) this.queue.splice(i, 1);
      changed = true;
    }
    const active = this.running.get(routineId);
    if (active && !active.finished) {
      active.finished = true;
      if (active.watchdog) clearTimeout(active.watchdog);
      this.running.delete(routineId);
      this.deps.grants.revoke(active.runId);
      if (active.jobId) this.deps.cancelJob(active.jobId);
      this.deps.store.updateRun(active.runId, { status: 'failed', error: 'cancelled', finishedAt: this.now() });
      this.drain();
      changed = true;
    }
    if (changed) this.deps.onChanged();
  }

  // ── internals ──────────────────────────────────────────────────────────────

  private safetyTick(): void {
    const now = this.now();
    if (now - this.lastTickAt > WAKE_GAP_MS) {
      this.deps.activityLog.record({ kind: 'system', status: 'info', title: 'routines', detail: 'woke — checking routines' });
    }
    this.tick(); // tick() re-arms the precise timer, which a sleep may have left aimed wrong
  }

  /** Runs left `running` by a previous daemon can never settle: fail each, visibly, once. */
  private failInterrupted(): void {
    const { store } = this.deps;
    const stuck: Array<{ run: RoutineRun; routine: Routine }> = [];
    for (const routine of store.list()) {
      for (const run of store.listRuns(routine.id, 50)) {
        if (run.status === 'running') stuck.push({ run, routine });
      }
    }
    const now = this.now();
    if (store.failInterrupted(INTERRUPTED, now) === 0) return;
    for (const { run, routine } of stuck) {
      this.deps.grants.revoke(run.id);
      this.deps.activityLog.record({
        kind: 'error', status: 'failed', title: `routine · ${routine.name}`, detail: INTERRUPTED, refId: run.id,
      });
      const after = store.getRun(run.id);
      if (!after) continue;
      try { this.deps.onRunFinished(after, routine); } catch (e) { console.error('[YURI:routines] onRunFinished failed:', e); }
    }
    this.deps.onChanged();
  }

  /** The zone changed under us: wall-clock slots that are not yet due move to the new zone.
   *  `every` counts elapsed time and is left alone. */
  private reschedulingForZone(now: number, tz: string): boolean {
    let changed = false;
    for (const r of this.deps.store.list()) {
      if (!r.enabled || r.schedule.type === 'every' || r.nextRunAt == null || r.nextRunAt <= now) continue;
      if (this.queued.has(r.id)) continue;
      // A once keeps its wall time even if that is now in the past — it then fires late.
      const next = r.schedule.type === 'once'
        ? nextRunAt(r.schedule, Number.MIN_SAFE_INTEGER, { tz })
        : nextRunAt(r.schedule, now, { tz, anchor: r.anchorAt });
      if (next === r.nextRunAt) continue;
      this.deps.store.save({ ...r, nextRunAt: next });
      changed = true;
    }
    return changed;
  }

  private advance(r: Routine, now: number, tz: string): number | null {
    return nextRunAt(r.schedule, now, { tz, anchor: r.anchorAt });
  }

  /** The routine's slot earlier today (local day in `tz`) that is already past, or null. */
  private todaysPassedSlot(r: Routine, now: number, tz: string): number | null {
    if (r.schedule.type !== 'daily' && r.schedule.type !== 'weekly') return null;
    const p = localParts(now, tz);
    const midnight = zonedWallToEpoch({ y: p.y, m: p.m, d: p.d, hh: 0, mm: 0 }, tz);
    const slot = nextRunAt(r.schedule, midnight - 1, { tz });
    if (slot === null || slot > now || localDayKeyIn(slot, tz) !== localDayKeyIn(now, tz)) return null;
    return slot;
  }

  /** `advanceFrom` is where the next slot is searched from (default `now`); `detail` replaces the
   *  activity line's "skipped — <reason>" when the reason already says it was skipped. */
  private recordSkip(
    r: Routine, scheduledFor: number, now: number, tz: string, reason: string,
    opts: { advanceFrom?: number; detail?: string } = {},
  ): void {
    const id = randomUUID();
    this.deps.store.insertRun({
      id, routineId: r.id, scheduledFor, late: false, startedAt: null, finishedAt: now, status: 'skipped',
      summary: null, detailsMd: null, error: reason, jobId: null, deliveredAt: now, deliveredVia: null,
    });
    const next = this.advance(r, opts.advanceFrom ?? now, tz);
    this.deps.store.save({ ...r, nextRunAt: next, enabled: next === null && r.schedule.type === 'once' ? false : r.enabled });
    this.deps.activityLog.record({
      kind: 'task', status: 'info', title: `routine · ${r.name}`, detail: opts.detail ?? `skipped — ${reason}`, refId: id,
    });
  }

  private enqueue(q: QueuedRun): void {
    this.queue.push(q);
    this.queued.add(q.routineId);
  }

  /** Starts queued runs while there is room. True when anything changed. */
  private drain(): boolean {
    let changed = false;
    while (this.running.size < MAX_CONCURRENT_ROUTINE_RUNS && this.queue.length > 0) {
      const q = this.queue.shift()!;
      this.queued.delete(q.routineId);
      if (this.startRun(q)) changed = true;
    }
    return changed;
  }

  private startRun(q: QueuedRun): boolean {
    const { store, grants } = this.deps;
    const r = store.get(q.routineId);
    if (!r) return false;
    const now = this.now();
    const tz = this.tz();
    if (!q.manual && (!r.enabled || r.nextRunAt == null || r.nextRunAt > now)) return false; // edited/disabled while queued

    const late = q.late || (!q.manual && now - q.scheduledFor > LATE_AFTER_MS);
    const runId = randomUUID();
    store.insertRun({
      id: runId, routineId: r.id, scheduledFor: q.scheduledFor, late, startedAt: now, finishedAt: null,
      status: 'running', summary: null, detailsMd: null, error: null, jobId: null, deliveredAt: null, deliveredVia: null,
    });
    // The slot advances when the run starts (not when it ends), so `every` stays on its grid.
    if (q.manual) {
      store.save({ ...r, lastRunId: runId });
    } else if (r.schedule.type === 'once') {
      store.save({ ...r, lastRunId: runId, enabled: false, nextRunAt: null });
    } else {
      store.save({ ...r, lastRunId: runId, nextRunAt: this.advance(r, now, tz) });
    }

    const active: ActiveRun = { runId, routineId: r.id, name: r.name, jobId: null, watchdog: null, finished: false };
    this.running.set(r.id, active);

    let handle: RoutineJobHandle;
    try {
      const grant = r.allowChanges
        ? grants.issue({ runId, routineName: r.name, expiresAt: now + ROUTINE_RUN_TIMEOUT_MS })
        : undefined;
      const prompt = buildRunPrompt({
        name: r.name, instruction: r.instruction, allowChanges: r.allowChanges,
        scheduledFor: q.scheduledFor, late, now, tz,
      });
      handle = this.deps.startJob({
        label: `Routine · ${r.name}`, prompt, allowChanges: r.allowChanges, timeoutMs: ROUTINE_RUN_TIMEOUT_MS,
        routineRunId: runId, ...(grant ? { grant } : {}),
        agent: r.agent,   // Which brain agent should run this routine
        model: r.model,   // Specific model to use
      });
    } catch (e) {
      this.finish(active, { status: 'failed', error: errorText(e) }, false);
      return true;
    }

    active.jobId = handle.jobId;
    store.updateRun(runId, { jobId: handle.jobId });
    // Backstop: the job manager may never settle (e.g. its own log write threw).
    active.watchdog = setTimeout(() => {
      if (active.finished) return;
      this.deps.cancelJob(handle.jobId);
      this.finish(active, { status: 'failed', error: TIMED_OUT });
    }, ROUTINE_RUN_TIMEOUT_MS + WATCHDOG_GRACE_MS);

    handle.done.then(
      (text) => {
        const { summary, detailsMd } = parseRunOutput(text ?? '');
        if (!summary.trim() && !detailsMd.trim()) this.finish(active, { status: 'failed', error: EMPTY_REPLY });
        else this.finish(active, { status: 'ready', summary: clampSummary(summary), detailsMd });
      },
      (err) => this.finish(active, { status: 'failed', error: errorText(err) }),
    );
    return true;
  }

  /** The one way a run leaves `running`. Idempotent: the watchdog and a late settle can both call it. */
  private finish(active: ActiveRun, outcome: Outcome, drainAfter = true): void {
    if (active.finished) return;
    active.finished = true;
    if (active.watchdog) clearTimeout(active.watchdog);
    if (this.running.get(active.routineId) === active) this.running.delete(active.routineId);
    // Read before revoke drops them: what was approved without a click goes on the run's record.
    const approved = this.deps.grants.actionsFor(active.runId);
    this.deps.grants.revoke(active.runId);

    const { store, activityLog } = this.deps;
    const finishedAt = this.now();
    if (outcome.status === 'ready') {
      const detailsMd = appendAutoApproved(outcome.detailsMd, approved);
      store.updateRun(active.runId, { status: 'ready', summary: outcome.summary, detailsMd, error: null, finishedAt });
    } else {
      // A failed run may still have changed things before it stopped.
      const detailsMd = approved.length ? appendAutoApproved('', approved) : undefined;
      store.updateRun(active.runId, { status: 'failed', error: outcome.error, finishedAt, ...(detailsMd ? { detailsMd } : {}) });
    }

    const routine = store.get(active.routineId);
    const title = `routine · ${routine?.name ?? active.name}`;
    if (outcome.status === 'ready') {
      activityLog.record({ kind: 'task', status: 'ok', title, detail: outcome.summary.slice(0, 160), refId: active.runId });
    } else {
      activityLog.record({ kind: 'error', status: 'failed', title, detail: outcome.error, refId: active.runId });
    }

    const run = store.getRun(active.runId);
    if (run && routine) {
      try { this.deps.onRunFinished(run, routine); } catch (e) { console.error('[YURI:routines] onRunFinished failed:', e); }
    }
    if (drainAfter) {
      if (this.started) this.drain();
      this.deps.onChanged();
      this.rearm();
    }
  }
}

function errorText(e: unknown): string {
  if (e instanceof Error && e.message) return e.message;
  return String(e);
}
