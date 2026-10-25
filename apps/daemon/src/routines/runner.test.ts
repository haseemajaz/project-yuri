import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { openDb, RoutineStore } from '@yuri/memory-engine';
import type { Routine, RoutineRun } from '@yuri/memory-engine';
import { RoutineGrants } from './grants';
import {
  RoutineRunner, MAX_CONCURRENT_ROUTINE_RUNS, ROUTINE_RUN_TIMEOUT_MS, SAFETY_TICK_MS, WAKE_GAP_MS, routineJobOptions,
  type RoutineJobHandle,
} from './runner';

const TZ = 'UTC';
const H = 3_600_000;
const MIN = 60_000;
/** Monday 19 Oct 2026, 00:00 UTC. */
const TODAY = Date.UTC(2026, 9, 19);
const at = (hh: number, mm = 0, dayOffset = 0) => TODAY + dayOffset * 24 * H + hh * H + mm * MIN;

function routine(p: Partial<Routine> = {}): Routine {
  return {
    id: 'r1', name: 'Inbox', instruction: 'Summarise my inbox',
    schedule: { type: 'daily', time: '09:00' }, delivery: 'next_greeting',
    allowChanges: false, enabled: true, createdAt: 1, updatedAt: 1, anchorAt: 1,
    nextRunAt: at(9), lastRunId: null, ...p,
  };
}

type Req = { label: string; prompt: string; allowChanges: boolean; timeoutMs: number; routineRunId: string; grant?: string };
interface FakeJob { req: Req; jobId: string; resolve: (t: string) => void; reject: (e: Error) => void }

function setup(opts: { throwWith?: string; tz?: string } = {}) {
  const store = new RoutineStore(openDb(':memory:'));
  const grants = new RoutineGrants(() => Date.now());
  const jobs: FakeJob[] = [];
  let n = 0;
  const startJob = vi.fn((req: Req): RoutineJobHandle => {
    if (opts.throwWith) throw new Error(opts.throwWith);
    const jobId = `job${++n}`;
    let resolve!: (t: string) => void; let reject!: (e: Error) => void;
    const done = new Promise<string>((res, rej) => { resolve = res; reject = rej; });
    done.catch(() => {});
    jobs.push({ req, jobId, resolve, reject });
    return { jobId, done };
  });
  const cancelJob = vi.fn();
  const record = vi.fn();
  const onChanged = vi.fn();
  const onRunFinished = vi.fn<(run: RoutineRun, routine: Routine) => void>();
  const runner = new RoutineRunner({
    store, startJob, grants, cancelJob, activityLog: { record }, onChanged, onRunFinished, tz: () => opts.tz ?? TZ,
  });
  const errors = () => record.mock.calls.map((c) => c[0]).filter((e) => e.kind === 'error');
  const runsOf = (id = 'r1') => store.listRuns(id, 50);
  return { store, grants, jobs, startJob, cancelJob, record, onChanged, onRunFinished, runner, errors, runsOf };
}

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

describe('RoutineRunner', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  describe('skipToday', () => {
    it('skips the slot still ahead today and moves next_run_at to tomorrow', () => {
      vi.setSystemTime(at(14, 48));
      const t = setup();
      t.store.save(routine({ schedule: { type: 'daily', time: '18:00' }, nextRunAt: at(18) }));
      expect(t.runner.skipToday('r1')).toEqual({ ok: true });
      const runs = t.runsOf();
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({ status: 'skipped', scheduledFor: at(18) });
      expect(t.store.get('r1')!.nextRunAt).toBe(at(18, 0, 1));
      expect(t.onChanged).toHaveBeenCalled();
    });

    it('records the skip as finished now and advances from the skipped slot', () => {
      vi.setSystemTime(at(14, 48));
      const t = setup();
      t.store.save(routine({ schedule: { type: 'every', minutes: 60 }, anchorAt: at(9), nextRunAt: at(15) }));
      expect(t.runner.skipToday('r1')).toEqual({ ok: true });
      const [run] = t.runsOf();
      expect(run).toMatchObject({ status: 'skipped', scheduledFor: at(15) });
      expect(run.finishedAt!).toBeLessThanOrEqual(Date.now());
      expect(run.deliveredAt!).toBeLessThanOrEqual(Date.now());
      expect(t.store.get('r1')!.nextRunAt).toBe(at(16));
      const entry = t.record.mock.calls.map((c) => c[0]).find((e) => e.refId === run.id);
      expect(entry.detail).toBe("you skipped today's run");
    });

    it('refuses when no run is left today', () => {
      vi.setSystemTime(at(14, 48));
      const t = setup();
      t.store.save(routine({ nextRunAt: at(9, 0, 1) }));
      expect(t.runner.skipToday('r1')).toEqual({ ok: false, error: 'Nothing left to skip today' });
      t.store.save(routine({ nextRunAt: null }));
      expect(t.runner.skipToday('r1')).toEqual({ ok: false, error: 'Nothing left to skip today' });
      expect(t.runsOf()).toHaveLength(0);
    });

    it('refuses while the routine is running', () => {
      vi.setSystemTime(at(9));
      const t = setup();
      t.store.save(routine({ schedule: { type: 'every', minutes: 30 } as any, nextRunAt: at(9) }));
      t.runner.start();
      expect(t.runner.isRunning('r1')).toBe(true);
      expect(t.runner.skipToday('r1')).toEqual({ ok: false, error: "It's already running" });
    });

    it('refuses an unknown routine', () => {
      vi.setSystemTime(at(14));
      const t = setup();
      expect(t.runner.skipToday('nope')).toEqual({ ok: false, error: 'No such routine.' });
    });
  });

  it('exposes the agreed limits', () => {
    expect(MAX_CONCURRENT_ROUTINE_RUNS).toBe(2);
    expect(ROUTINE_RUN_TIMEOUT_MS).toBe(600_000);
    expect(SAFETY_TICK_MS).toBe(60_000);
    expect(WAKE_GAP_MS).toBe(120_000);
  });

  it('runs a due daily routine and advances next_run_at to tomorrow', () => {
    vi.setSystemTime(at(9));
    const t = setup();
    t.store.save(routine());
    t.runner.start();
    expect(t.startJob).toHaveBeenCalledTimes(1);
    expect(t.startJob.mock.calls[0][0]).toMatchObject({ label: 'Routine · Inbox', allowChanges: false, timeoutMs: 600_000 });
    expect(t.startJob.mock.calls[0][0].grant).toBeUndefined();
    const r = t.store.get('r1')!;
    expect(r.nextRunAt).toBe(at(9, 0, 1));
    const [run] = t.runsOf();
    expect(run).toMatchObject({ status: 'running', jobId: 'job1', scheduledFor: at(9), late: false, startedAt: at(9) });
    expect(r.lastRunId).toBe(run.id);
    expect(t.runner.isRunning('r1')).toBe(true);
    t.runner.stop();
  });

  it('fires at the slot from the precise timer', () => {
    vi.setSystemTime(at(8));
    const t = setup();
    t.store.save(routine());
    t.runner.start();
    expect(t.startJob).not.toHaveBeenCalled();
    vi.advanceTimersByTime(H);
    expect(t.startJob).toHaveBeenCalledTimes(1);
    expect(t.runsOf()[0]).toMatchObject({ scheduledFor: at(9), late: false });
    t.runner.stop();
  });

  it('parses output into a ready run and calls onRunFinished', async () => {
    vi.setSystemTime(at(9));
    const t = setup();
    t.store.save(routine());
    t.runner.start();
    t.jobs[0].resolve('SUMMARY: Two mails.\nDETAILS:\n- a');
    await flush();
    const [run] = t.runsOf();
    expect(run).toMatchObject({ status: 'ready', summary: 'Two mails.', detailsMd: '- a', error: null });
    expect(run.finishedAt).not.toBeNull();
    expect(t.onRunFinished).toHaveBeenCalledTimes(1);
    expect(t.onRunFinished.mock.calls[0][0]).toMatchObject({ id: run.id, status: 'ready' });
    expect(t.onRunFinished.mock.calls[0][1]).toMatchObject({ id: 'r1' });
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'task', status: 'ok', title: 'routine · Inbox', detail: 'Two mails.', refId: run.id,
    }));
    expect(t.onChanged).toHaveBeenCalled();
    expect(t.runner.isRunning('r1')).toBe(false);
    t.runner.stop();
  });

  it('an empty reply fails the run', async () => {
    vi.setSystemTime(at(9));
    const t = setup();
    t.store.save(routine());
    t.runner.start();
    t.jobs[0].resolve('   ');
    await flush();
    expect(t.runsOf()[0]).toMatchObject({ status: 'failed', error: 'the thinker returned nothing' });
    expect(t.errors()).toHaveLength(1);
    expect(t.onRunFinished).toHaveBeenCalledTimes(1);
    t.runner.stop();
  });

  it('never more than 2 routine runs at once', async () => {
    vi.setSystemTime(at(9));
    const t = setup();
    for (const id of ['a', 'b', 'c']) t.store.save(routine({ id, name: id }));
    t.runner.start();
    expect(t.startJob).toHaveBeenCalledTimes(2);
    // Ticks while two are running never double-enqueue the third.
    vi.advanceTimersByTime(SAFETY_TICK_MS * 2);
    expect(t.startJob).toHaveBeenCalledTimes(2);
    t.jobs[0].resolve('SUMMARY: done.');
    await flush();
    expect(t.startJob).toHaveBeenCalledTimes(3);
    expect(t.startJob.mock.calls[2][0].label).toBe('Routine · c');
    expect(t.store.get('c')!.nextRunAt).toBe(at(9, 0, 1));
    t.runner.stop();
  });

  it('cancels and fails a run past 10 minutes', () => {
    vi.setSystemTime(at(9));
    const t = setup();
    t.store.save(routine());
    t.runner.start();
    vi.advanceTimersByTime(600_000 + 30_000);
    expect(t.cancelJob).toHaveBeenCalledWith('job1');
    const [run] = t.runsOf();
    expect(run.status).toBe('failed');
    expect(run.error).toContain('10 minutes');
    expect(t.errors()).toHaveLength(1);
    expect(t.errors()[0]).toMatchObject({ status: 'failed', title: 'routine · Inbox', refId: run.id });
    expect(t.runner.isRunning('r1')).toBe(false);
    t.runner.stop();
  });

  it('a late rejection after the watchdog does not change the run again', async () => {
    vi.setSystemTime(at(9));
    const t = setup();
    t.store.save(routine());
    t.runner.start();
    vi.advanceTimersByTime(600_000 + 30_000);
    t.jobs[0].reject(new Error('aborted'));
    await flush();
    expect(t.runsOf()[0].error).toContain('10 minutes');
    expect(t.errors()).toHaveLength(1);
    expect(t.onRunFinished).toHaveBeenCalledTimes(1);
    t.runner.stop();
  });

  it('catches up once after a sleep gap', () => {
    vi.setSystemTime(at(8));
    const t = setup();
    t.store.save(routine());
    t.runner.start();
    expect(t.startJob).not.toHaveBeenCalled();
    // The Mac sleeps: the wall clock jumps without the precise timer firing.
    vi.setSystemTime(at(11));
    vi.advanceTimersByTime(SAFETY_TICK_MS);
    expect(t.startJob).toHaveBeenCalledTimes(1);
    const runs = t.runsOf();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ late: true, scheduledFor: at(9) });
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({ status: 'info', detail: 'woke — checking routines' }));
    // Later ticks (and the precise timer) don't start it again.
    vi.advanceTimersByTime(2 * H);
    expect(t.startJob).toHaveBeenCalledTimes(1);
    t.runner.stop();
  });

  it("skips yesterday's missed daily slot", () => {
    vi.setSystemTime(at(8));
    const t = setup();
    t.store.save(routine({ nextRunAt: at(9, 0, -1) }));
    t.runner.start();
    expect(t.startJob).not.toHaveBeenCalled();
    const [run] = t.runsOf();
    expect(run).toMatchObject({ status: 'skipped', scheduledFor: at(9, 0, -1), deliveredAt: at(8) });
    expect(t.store.get('r1')!.nextRunAt).toBe(at(9));
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({
      status: 'info', detail: "skipped — missed while Yuri wasn't running",
    }));
    expect(t.errors()).toHaveLength(0);
    t.runner.stop();
  });

  it("after a gap of days, skips the old slot and still runs today's passed slot once, late", () => {
    vi.setSystemTime(at(11));
    const t = setup();
    t.store.save(routine({ nextRunAt: at(9, 0, -1) }));
    t.runner.start();
    expect(t.startJob).toHaveBeenCalledTimes(1);
    const runs = t.runsOf();
    expect(runs).toHaveLength(2);
    expect(runs.find((r) => r.status === 'skipped')).toMatchObject({ scheduledFor: at(9, 0, -1) });
    expect(runs.find((r) => r.status === 'running')).toMatchObject({ scheduledFor: at(9), late: true });
    expect(t.startJob.mock.calls[0][0].prompt).toContain('due at 09:00');
    expect(t.store.get('r1')!.nextRunAt).toBe(at(9, 0, 1));
    vi.advanceTimersByTime(5 * MIN);
    expect(t.startJob).toHaveBeenCalledTimes(1);
    t.runner.stop();
  });

  it('a Friday-to-Monday gap still runs Monday morning once (three days of slots, one skip entry)', () => {
    vi.setSystemTime(at(10)); // Monday 10:00
    const t = setup();
    t.store.save(routine({ nextRunAt: at(9, 0, -2) })); // Saturday 09:00
    t.runner.start();
    const runs = t.runsOf();
    expect(runs.filter((r) => r.status === 'skipped')).toHaveLength(1);
    expect(runs.find((r) => r.status === 'running')).toMatchObject({ scheduledFor: at(9), late: true });
    expect(t.store.get('r1')!.nextRunAt).toBe(at(9, 0, 1));
    t.runner.stop();
  });

  it("catch-up uses the local day, not the UTC day (Asia/Kolkata)", () => {
    // 2026-10-20T00:30 IST = 2026-10-19T19:00Z. Today's 00:15 IST slot (18:45Z) is local-today.
    vi.setSystemTime(at(19));
    const t = setup({ tz: 'Asia/Kolkata' });
    // Slot: yesterday local (19 Oct) 00:15 IST = 18 Oct 18:45Z.
    t.store.save(routine({ schedule: { type: 'daily', time: '00:15' }, nextRunAt: at(18, 45, -1) }));
    t.runner.start();
    const runs = t.runsOf();
    expect(runs.find((r) => r.status === 'skipped')).toMatchObject({ scheduledFor: at(18, 45, -1) });
    expect(runs.find((r) => r.status === 'running')).toMatchObject({ scheduledFor: at(18, 45), late: true });
    expect(t.store.get('r1')!.nextRunAt).toBe(at(18, 45, 1));
    t.runner.stop();
  });

  it("does not catch up a later-today slot that hasn't come yet (Asia/Kolkata, UTC day differs)", () => {
    vi.setSystemTime(at(19)); // 00:30 IST on 20 Oct
    const t = setup({ tz: 'Asia/Kolkata' });
    // 09:00 IST on 19 Oct = 03:30Z on 19 Oct: same UTC day as now, but yesterday locally.
    t.store.save(routine({ nextRunAt: at(3, 30) }));
    t.runner.start();
    expect(t.startJob).not.toHaveBeenCalled();
    expect(t.runsOf()).toHaveLength(1);
    expect(t.runsOf()[0].status).toBe('skipped');
    expect(t.store.get('r1')!.nextRunAt).toBe(at(3, 30, 1));
    t.runner.stop();
  });

  it('a scheduled slot due behind a queued manual run is skipped, not run back-to-back', async () => {
    vi.setSystemTime(at(8, 50));
    const t = setup();
    for (const id of ['a', 'b']) t.store.save(routine({ id, name: id, nextRunAt: at(8, 50) }));
    t.store.save(routine({ id: 'c', name: 'c', nextRunAt: at(9) }));
    t.runner.start();
    expect(t.runner.runNow('c')).toEqual({ ok: true }); // queued behind a and b
    vi.advanceTimersByTime(10 * MIN); // 09:00: c's slot comes due while its manual run is queued
    const skipped = t.runsOf('c').find((r) => r.status === 'skipped');
    expect(skipped).toMatchObject({ scheduledFor: at(9), error: 'previous run still going' });
    expect(t.store.get('c')!.nextRunAt).toBe(at(9, 0, 1));
    t.jobs[0].resolve('SUMMARY: ok.');
    t.jobs[1].resolve('SUMMARY: ok.');
    await flush();
    expect(t.startJob.mock.calls.filter((c) => c[0].label === 'Routine · c')).toHaveLength(1);
    t.runner.stop();
  });

  it('stop drops queued runs; a job settling afterwards starts nothing', async () => {
    vi.setSystemTime(at(9));
    const t = setup();
    for (const id of ['a', 'b', 'c']) t.store.save(routine({ id, name: id }));
    t.runner.start();
    t.runner.stop();
    t.jobs[0].resolve('SUMMARY: ok.');
    await flush();
    expect(t.startJob).toHaveBeenCalledTimes(2);
    expect(t.runsOf('a')[0].status).toBe('ready');
  });

  it('a throwing onRunFinished for an interrupted run does not abort start', () => {
    vi.setSystemTime(at(8));
    const t = setup();
    t.onRunFinished.mockImplementation(() => { throw new Error('boom'); });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    t.store.save(routine({ nextRunAt: at(9) }));
    t.store.insertRun({
      id: 'old', routineId: 'r1', scheduledFor: at(7), late: false, startedAt: at(7), finishedAt: null,
      status: 'running', summary: null, detailsMd: null, error: null, jobId: 'jobX', deliveredAt: null, deliveredVia: null,
    });
    expect(() => t.runner.start()).not.toThrow();
    vi.advanceTimersByTime(H);
    expect(t.startJob).toHaveBeenCalledTimes(1);
    t.runner.stop();
  });

  it('fires a missed once late and disables it', () => {
    vi.setSystemTime(at(8));
    const t = setup();
    t.store.save(routine({ schedule: { type: 'once', at: '2026-10-18T16:00' }, nextRunAt: at(16, 0, -1) }));
    t.runner.start();
    expect(t.startJob).toHaveBeenCalledTimes(1);
    expect(t.startJob.mock.calls[0][0].prompt).toContain('due at 16:00');
    expect(t.runsOf()[0]).toMatchObject({ late: true, scheduledFor: at(16, 0, -1) });
    const r = t.store.get('r1')!;
    expect(r.enabled).toBe(false);
    expect(r.nextRunAt).toBeNull();
    t.runner.stop();
  });

  it('every collapses missed slots into one run on the grid', () => {
    const A = at(3);
    vi.setSystemTime(A + 5 * H + 10 * MIN);
    const t = setup();
    t.store.save(routine({ schedule: { type: 'every', minutes: 60 }, anchorAt: A, nextRunAt: A + H }));
    t.runner.start();
    expect(t.startJob).toHaveBeenCalledTimes(1);
    expect(t.runsOf()).toHaveLength(1);
    expect(t.runsOf()[0]).toMatchObject({ late: true, scheduledFor: A + H });
    expect(t.store.get('r1')!.nextRunAt).toBe(A + 6 * H);
    t.runner.stop();
  });

  it('does not retry a failed run', async () => {
    vi.setSystemTime(at(9));
    const t = setup();
    t.store.save(routine());
    t.runner.start();
    t.jobs[0].reject(new Error('opencode crashed'));
    await flush();
    expect(t.runsOf()[0]).toMatchObject({ status: 'failed', error: 'opencode crashed' });
    expect(t.errors()).toHaveLength(1);
    vi.advanceTimersByTime(59 * MIN);
    expect(t.startJob).toHaveBeenCalledTimes(1);
    t.runner.stop();
  });

  it('marks interrupted runs failed on start', () => {
    vi.setSystemTime(at(8));
    const t = setup();
    t.store.save(routine({ nextRunAt: at(9, 0, 1) }));
    t.store.insertRun({
      id: 'old', routineId: 'r1', scheduledFor: at(7), late: false, startedAt: at(7), finishedAt: null,
      status: 'running', summary: null, detailsMd: null, error: null, jobId: 'jobX', deliveredAt: null, deliveredVia: null,
    });
    const revoke = vi.spyOn(t.grants, 'revoke');
    t.runner.start();
    expect(t.store.getRun('old')).toMatchObject({ status: 'failed', error: 'Yuri stopped while this was running', finishedAt: at(8) });
    expect(t.errors()).toHaveLength(1);
    expect(t.errors()[0]).toMatchObject({ title: 'routine · Inbox', refId: 'old' });
    expect(revoke).toHaveBeenCalledWith('old');
    t.runner.stop();
  });

  it('runNow refuses while running and leaves next_run_at unchanged', () => {
    vi.setSystemTime(at(12));
    const t = setup();
    t.store.save(routine({ nextRunAt: at(9, 0, 1) }));
    t.runner.start();
    expect(t.runner.runNow('r1')).toEqual({ ok: true });
    expect(t.startJob).toHaveBeenCalledTimes(1);
    expect(t.runsOf()[0]).toMatchObject({ scheduledFor: at(12), late: false, status: 'running' });
    expect(t.runner.runNow('r1')).toEqual({ ok: false, error: 'It is already running.' });
    expect(t.startJob).toHaveBeenCalledTimes(1);
    expect(t.store.get('r1')!.nextRunAt).toBe(at(9, 0, 1));
    expect(t.runner.runNow('nope').ok).toBe(false);
    t.runner.stop();
  });

  it('runNow before start is refused, so start()\'s interrupted-run sweep cannot fail it', () => {
    vi.setSystemTime(at(12));
    const t = setup();
    t.store.save(routine({ nextRunAt: at(9, 0, 1) }));
    expect(t.runner.runNow('r1')).toEqual({ ok: false, error: 'Routines are still starting — try again in a moment.' });
    expect(t.startJob).not.toHaveBeenCalled();
    t.runner.start();
    expect(t.runsOf()).toHaveLength(0);
    expect(t.errors()).toHaveLength(0);
    expect(t.runner.runNow('r1')).toEqual({ ok: true });
    expect(t.runsOf()[0]).toMatchObject({ status: 'running' });
    t.runner.stop();
  });

  it('runNow respects the cap by queueing', async () => {
    vi.setSystemTime(at(9));
    const t = setup();
    for (const id of ['a', 'b']) t.store.save(routine({ id, name: id }));
    t.store.save(routine({ id: 'c', name: 'c', nextRunAt: at(9, 0, 1) }));
    t.runner.start();
    expect(t.runner.runNow('c')).toEqual({ ok: true });
    expect(t.startJob).toHaveBeenCalledTimes(2);
    expect(t.runner.runNow('c')).toEqual({ ok: false, error: 'It is already running.' });
    t.jobs[1].resolve('SUMMARY: ok.');
    await flush();
    expect(t.startJob).toHaveBeenCalledTimes(3);
    expect(t.store.get('c')!.nextRunAt).toBe(at(9, 0, 1));
    t.runner.stop();
  });

  it('startJob throwing fails the run with its message', () => {
    vi.setSystemTime(at(9));
    const t = setup({ throwWith: 'opencode is not installed' });
    t.store.save(routine({ allowChanges: true }));
    const revoke = vi.spyOn(t.grants, 'revoke');
    t.runner.start();
    const [run] = t.runsOf();
    expect(run).toMatchObject({ status: 'failed', error: 'opencode is not installed' });
    expect(t.errors()).toHaveLength(1);
    expect(revoke).toHaveBeenCalledWith(run.id);
    expect(t.runner.isRunning('r1')).toBe(false);
    // The slot still advanced: the next try is the next scheduled one.
    expect(t.store.get('r1')!.nextRunAt).toBe(at(9, 0, 1));
    t.runner.stop();
  });

  it('records a skipped run when the previous one is still going', () => {
    // The 10-min cap is shorter than the 15-min minimum interval, so only a manual run can overlap a slot.
    vi.setSystemTime(at(9, 10));
    const t = setup();
    t.store.save(routine({ schedule: { type: 'every', minutes: 15 }, anchorAt: at(9), nextRunAt: at(9, 15) }));
    t.runner.start();
    expect(t.runner.runNow('r1')).toEqual({ ok: true });
    vi.advanceTimersByTime(5 * MIN);
    expect(t.startJob).toHaveBeenCalledTimes(1);
    const skipped = t.runsOf().find((r) => r.status === 'skipped')!;
    expect(skipped).toMatchObject({ scheduledFor: at(9, 15), error: 'previous run still going', deliveredAt: at(9, 15) });
    expect(t.store.get('r1')!.nextRunAt).toBe(at(9, 30));
    expect(t.runner.isRunning('r1')).toBe(true);
    t.runner.stop();
  });

  describe('allowChanges grants', () => {
    it('issues a grant before the job and passes it to startJob, never the prompt', () => {
      vi.setSystemTime(at(9));
      const t = setup();
      t.store.save(routine({ allowChanges: true }));
      const issue = vi.spyOn(t.grants, 'issue');
      t.runner.start();
      const req = t.startJob.mock.calls[0][0];
      const [run] = t.runsOf();
      expect(issue).toHaveBeenCalledWith({ runId: run.id, routineName: 'Inbox', expiresAt: at(9) + ROUTINE_RUN_TIMEOUT_MS });
      expect(req.allowChanges).toBe(true);
      expect(req.routineRunId).toBe(run.id);
      expect(req.grant).toMatch(/^rg_/);
      expect(req.prompt).not.toContain(req.grant!);
      expect(t.grants.check(req.grant!)).not.toBeNull();
      t.runner.stop();
    });

    it('a read-only routine starts a session with the readonly profile', () => {
      vi.setSystemTime(at(9));
      const t = setup();
      t.store.save(routine());
      t.runner.start();
      const req = t.startJob.mock.calls[0][0];
      const [run] = t.runsOf();
      const opts = routineJobOptions(req, t.grants, () => {});
      expect(opts).toMatchObject({ profile: 'readonly', opencodeAgent: 'plan', routineRunId: run.id, origin: 'routine', timeoutMs: ROUTINE_RUN_TIMEOUT_MS });
      expect(opts.onSession).toBeUndefined();
      t.runner.stop();
    });

    it('an allow-mode routine uses routine-allow and binds the grant to the session at create', () => {
      vi.setSystemTime(at(9));
      const t = setup();
      t.store.save(routine({ allowChanges: true }));
      t.runner.start();
      const req = t.startJob.mock.calls[0][0];
      const [run] = t.runsOf();
      const opts = routineJobOptions(req, t.grants, () => {});
      expect(opts).toMatchObject({ profile: 'routine-allow', routineRunId: run.id, prompt: req.prompt });
      expect(opts.opencodeAgent).toBeUndefined();
      expect(t.grants.forSession('ses_run')).toBeNull();
      // runJob calls onSession as soon as the session exists, before its first prompt.
      opts.onSession!('ses_run');
      expect(t.grants.forSession('ses_run')).toMatchObject({ runId: run.id, routineName: 'Inbox' });
      t.runner.stop();
    });

    it("on a CLI brain the grant is found by the run before any session, and binds to agy's session when it is captured", () => {
      vi.setSystemTime(at(9));
      const t = setup();
      t.store.save(routine({ allowChanges: true }));
      t.runner.start();
      const req = t.startJob.mock.calls[0][0];
      const [run] = t.runsOf();
      const opts = routineJobOptions(req, t.grants, () => {});
      // A brain run's cards look the grant up by its routine run id (RunApprovals), session or not.
      expect(t.grants.forRun(run.id)).toMatchObject({ runId: run.id });
      // agy reports its conversation id only from its stream, after the spawn: the bind happens then,
      // and connector writes from that session (looked up by session) find the grant from that moment.
      expect(t.grants.forSession('conv-late')).toBeNull();
      opts.onSession!('conv-late');
      expect(t.grants.forSession('conv-late')).toMatchObject({ runId: run.id });
      t.runner.stop();
    });

    it('revokes the grant when the run is ready', async () => {
      vi.setSystemTime(at(9));
      const t = setup();
      t.store.save(routine({ allowChanges: true }));
      t.runner.start();
      const grant = t.startJob.mock.calls[0][0].grant!;
      t.jobs[0].resolve('SUMMARY: done.');
      await flush();
      expect(t.grants.check(grant)).toBeNull();
      t.runner.stop();
    });

    it("lists the changes it approved on the run's details, after the agent's own text", async () => {
      vi.setSystemTime(at(9));
      const t = setup();
      t.store.save(routine({ allowChanges: true }));
      t.runner.start();
      const grant = t.startJob.mock.calls[0][0].grant!;
      t.grants.check(grant)!.actions.push('Gmail send: an email to a@b.c', 'wants to edit notes.md');
      t.jobs[0].resolve('SUMMARY: done.\nDETAILS:\n## Changes made\n- sent it');
      await flush();
      const [run] = t.runsOf();
      expect(run.status).toBe('ready');
      expect(run.detailsMd).toBe(
        '## Changes made\n- sent it\n\n## Changes Yuri approved automatically\n- Gmail send: an email to a@b.c\n- wants to edit notes.md',
      );
      t.runner.stop();
    });

    it('a failed run still shows what was approved for it', async () => {
      vi.setSystemTime(at(9));
      const t = setup();
      t.store.save(routine({ allowChanges: true }));
      t.runner.start();
      const grant = t.startJob.mock.calls[0][0].grant!;
      t.grants.check(grant)!.actions.push('Gmail send: an email to a@b.c');
      t.jobs[0].reject(new Error('boom'));
      await flush();
      const [run] = t.runsOf();
      expect(run).toMatchObject({ status: 'failed', error: 'boom' });
      expect(run.detailsMd).toBe('## Changes Yuri approved automatically\n- Gmail send: an email to a@b.c');
      t.runner.stop();
    });

    it('adds no section when nothing was approved', async () => {
      vi.setSystemTime(at(9));
      const t = setup();
      t.store.save(routine({ allowChanges: true }));
      t.runner.start();
      t.jobs[0].resolve('SUMMARY: done.\nDETAILS:\nnothing to do');
      await flush();
      expect(t.runsOf()[0].detailsMd).toBe('nothing to do');
      t.runner.stop();
    });

    it('revokes the grant when the run fails', async () => {
      vi.setSystemTime(at(9));
      const t = setup();
      t.store.save(routine({ allowChanges: true }));
      t.runner.start();
      const grant = t.startJob.mock.calls[0][0].grant!;
      t.jobs[0].reject(new Error('boom'));
      await flush();
      expect(t.grants.check(grant)).toBeNull();
      t.runner.stop();
    });

    it('revokes the grant on the watchdog', () => {
      vi.setSystemTime(at(9));
      const t = setup();
      t.store.save(routine({ allowChanges: true }));
      t.runner.start();
      const [run] = t.runsOf();
      const revoke = vi.spyOn(t.grants, 'revoke');
      vi.advanceTimersByTime(ROUTINE_RUN_TIMEOUT_MS + 30_000);
      expect(revoke).toHaveBeenCalledWith(run.id);
      t.runner.stop();
    });

    it('revokes the grant when the routine is cancelled', () => {
      vi.setSystemTime(at(9));
      const t = setup();
      t.store.save(routine({ allowChanges: true }));
      t.runner.start();
      const grant = t.startJob.mock.calls[0][0].grant!;
      t.runner.cancelRoutine('r1');
      expect(t.cancelJob).toHaveBeenCalledWith('job1');
      expect(t.grants.check(grant)).toBeNull();
      expect(t.runner.isRunning('r1')).toBe(false);
      expect(t.runsOf()[0]).toMatchObject({ status: 'failed', error: 'cancelled' });
      t.runner.stop();
    });
  });

  it('cancelRoutine drops a queued run and frees the slot for the next', () => {
    vi.setSystemTime(at(9));
    const t = setup();
    for (const id of ['a', 'b', 'c']) t.store.save(routine({ id, name: id }));
    t.runner.start();
    expect(t.startJob).toHaveBeenCalledTimes(2);
    t.runner.cancelRoutine('c');
    t.runner.cancelRoutine('a');
    expect(t.startJob).toHaveBeenCalledTimes(2);
    expect(t.runsOf('c')).toHaveLength(0);
    t.runner.stop();
  });

  it('rearm points the precise timer at a newly saved routine', () => {
    vi.setSystemTime(at(8));
    const t = setup();
    t.runner.start();
    t.store.save(routine({ nextRunAt: at(8, 30) }));
    t.runner.rearm();
    vi.advanceTimersByTime(30 * MIN);
    expect(t.startJob).toHaveBeenCalledTimes(1);
    t.runner.stop();
  });

  it('recomputes wall-clock slots when the system zone changes', () => {
    vi.setSystemTime(at(8));
    let zone = 'UTC';
    const t = setup();
    const runner = new RoutineRunner({
      store: t.store, startJob: t.startJob, grants: t.grants, cancelJob: t.cancelJob,
      activityLog: { record: t.record }, onChanged: t.onChanged, onRunFinished: t.onRunFinished, tz: () => zone,
    });
    t.store.save(routine({ id: 'd', nextRunAt: at(9) }));
    const A = at(7);
    t.store.save(routine({ id: 'e', schedule: { type: 'every', minutes: 60 }, anchorAt: A, nextRunAt: A + 2 * H }));
    runner.start();
    zone = 'Asia/Kolkata'; // UTC+05:30: 09:00 local tomorrow = 03:30 UTC tomorrow
    vi.advanceTimersByTime(SAFETY_TICK_MS);
    expect(t.store.get('d')!.nextRunAt).toBe(at(3, 30, 1));
    expect(t.store.get('e')!.nextRunAt).toBe(A + 2 * H);
    runner.stop();
  });

  it('stop clears timers but leaves running jobs alone', () => {
    vi.setSystemTime(at(9));
    const t = setup();
    t.store.save(routine());
    t.store.save(routine({ id: 'x', name: 'x', nextRunAt: at(10) }));
    t.runner.start();
    t.runner.stop();
    expect(t.cancelJob).not.toHaveBeenCalled();
    expect(t.runner.isRunning('r1')).toBe(true);
    vi.advanceTimersByTime(H + MIN);
    expect(t.startJob).toHaveBeenCalledTimes(1);
  });
});
