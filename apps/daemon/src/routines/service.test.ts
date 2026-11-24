import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { openDb, RoutineStore } from '@yuri/memory-engine';
import type { RoutineRun } from '@yuri/memory-engine';
import { RoutineGrants } from './grants';
import type { RoutineJobHandle } from './runner';
import { MAX_ROUTINES, RoutineService, type RoutineBridges, type RoutineCard } from './service';

const TZ = 'UTC';
const H = 3_600_000;
const MIN = 60_000;
/** Monday 19 Oct 2026, 00:00 UTC. */
const TODAY = Date.UTC(2026, 9, 19);
const at = (hh: number, mm = 0, dayOffset = 0) => TODAY + dayOffset * 24 * H + hh * H + mm * MIN;

type Req = { label: string; prompt: string; allowChanges: boolean; timeoutMs: number; grant?: string };
interface FakeJob { req: Req; jobId: string; resolve: (t: string) => void; reject: (e: Error) => void }

function fakeBridges(live = false) {
  const b = {
    live,
    spoken: [] as string[],
    notes: [] as Array<{ title: string; body: string }>,
    cards: [] as RoutineCard[][],
    changed: vi.fn(),
  };
  const bridges: RoutineBridges = {
    isVoiceLive: () => b.live,
    speak: (t) => { b.spoken.push(t); },
    notify: (title, body) => { b.notes.push({ title, body }); },
    showCards: (c) => { b.cards.push(c); },
    changed: b.changed,
  };
  return { b, bridges };
}

function setup(opts: { live?: boolean; bridges?: boolean } = {}) {
  const store = new RoutineStore(openDb(':memory:'));
  const jobs: FakeJob[] = [];
  let n = 0;
  const startJob = vi.fn((req: Req): RoutineJobHandle => {
    const jobId = `job${++n}`;
    let resolve!: (t: string) => void; let reject!: (e: Error) => void;
    const done = new Promise<string>((res, rej) => { resolve = res; reject = rej; });
    done.catch(() => {});
    jobs.push({ req, jobId, resolve, reject });
    return { jobId, done };
  });
  const cancelJob = vi.fn();
  const record = vi.fn();
  const svc = new RoutineService({
    store, startJob, cancelJob, activityLog: { record }, grants: new RoutineGrants(() => Date.now()),
    now: () => Date.now(), tz: () => TZ,
  });
  const { b, bridges } = fakeBridges(opts.live ?? false);
  if (opts.bridges !== false) svc.setBridges(bridges);
  const runsOf = (id: string) => store.listRuns(id, 50);
  return { store, jobs, startJob, cancelJob, record, svc, b, runsOf };
}

const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const daily9 = { name: 'Morning briefing', instruction: 'Summarise my inbox', schedule: { type: 'daily', time: '09:00' } };

describe('RoutineService', () => {
  let svc: RoutineService | null = null;
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(at(10)); });
  afterEach(() => { svc?.stop(); svc = null; vi.useRealTimers(); });

  it('create returns the next run in words', () => {
    const t = setup(); svc = t.svc;
    const res = t.svc.create(daily9);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.nextRunText).toBe('tomorrow, Tuesday 20 Oct at 09:00');
    expect(res.routine.id).toMatch(/^rt_[0-9a-f]{8}$/);
    expect(res.routine.anchorAt).toBe(at(10));
    expect(res.routine.nextRunAt).toBe(at(9, 0, 1));
    expect(t.store.get(res.routine.id)).toBeDefined();
    expect(t.b.changed).toHaveBeenCalled();
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({ status: 'info', title: 'routine · Morning briefing', detail: 'created' }));
  });

  it('rejects every under 15 minutes', () => {
    const t = setup(); svc = t.svc;
    const res = t.svc.create({ name: 'Ping', instruction: 'x', schedule: { type: 'every', minutes: 10 } });
    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.error).toContain('15 minutes');
    expect(t.store.list()).toEqual([]);
  });

  it('rejects a once in the past', () => {
    const t = setup(); svc = t.svc;
    const res = t.svc.create({ name: 'Old', instruction: 'x', schedule: { type: 'once', at: '2026-10-19T08:00' } });
    expect(res).toEqual({ ok: false, error: 'That time has already passed (Monday 19 Oct at 08:00).' });
    expect(t.store.list()).toEqual([]);
  });

  it('rejects a duplicate name', () => {
    const t = setup(); svc = t.svc;
    expect(t.svc.create(daily9).ok).toBe(true);
    const res = t.svc.create({ ...daily9, name: '  morning BRIEFING ' });
    expect(res).toEqual({ ok: false, error: 'A routine called "morning BRIEFING" already exists.' });
    expect(t.store.list()).toHaveLength(1);
  });

  it('validates name, instruction, delivery and the routine cap', () => {
    const t = setup(); svc = t.svc;
    expect(t.svc.create({ ...daily9, name: '   ' }).ok).toBe(false);
    expect(t.svc.create({ ...daily9, name: 'x'.repeat(61) }).ok).toBe(false);
    expect(t.svc.create({ ...daily9, instruction: ' ' }).ok).toBe(false);
    expect(t.svc.create({ ...daily9, instruction: 'x'.repeat(4001) }).ok).toBe(false);
    expect(t.svc.create({ ...daily9, delivery: 'loudly' }).ok).toBe(false);
    for (let i = 0; i < MAX_ROUTINES; i++) {
      expect(t.svc.create({ ...daily9, name: `r${i}` }).ok).toBe(true);
    }
    const res = t.svc.create({ ...daily9, name: 'one too many' });
    expect(res.ok).toBe(false);
    expect(t.store.list()).toHaveLength(MAX_ROUTINES);
  });

  it('defaults delivery to next_greeting and allowChanges to false', () => {
    const t = setup(); svc = t.svc;
    const res = t.svc.create({ ...daily9, name: '  Trimmed  ', instruction: '  do it  ' });
    if (!res.ok) throw new Error(res.error);
    expect(res.routine).toMatchObject({ name: 'Trimmed', instruction: 'do it', delivery: 'next_greeting', allowChanges: false, enabled: true });
  });

  it('resolve finds by id or name', () => {
    const t = setup(); svc = t.svc;
    const res = t.svc.create(daily9);
    if (!res.ok) throw new Error(res.error);
    expect(t.svc.resolve(res.routine.id)?.id).toBe(res.routine.id);
    expect(t.svc.resolve('morning briefing')?.id).toBe(res.routine.id);
    expect(t.svc.resolve('nope')).toBeUndefined();
  });

  it('update keeps its own name, rejects another\'s, and recomputes only on a schedule change', () => {
    const t = setup(); svc = t.svc;
    const a = t.svc.create(daily9);
    t.svc.create({ ...daily9, name: 'Other' });
    if (!a.ok) throw new Error(a.error);
    expect(t.svc.update(a.routine.id, { name: 'MORNING briefing', instruction: 'new' }).ok).toBe(true);
    expect(t.svc.update(a.routine.id, { name: 'other' })).toEqual({ ok: false, error: 'A routine called "other" already exists.' });

    vi.setSystemTime(at(11));
    const same = t.svc.update(a.routine.id, { instruction: 'again' });
    if (!same.ok) throw new Error(same.error);
    expect(same.routine.anchorAt).toBe(at(10));
    const moved = t.svc.update(a.routine.id, { schedule: { type: 'daily', time: '12:00' } });
    if (!moved.ok) throw new Error(moved.error);
    expect(moved.routine).toMatchObject({ anchorAt: at(11), nextRunAt: at(12) });
    expect(moved.nextRunText).toBe('today at 12:00');

    expect(t.svc.update(a.routine.id, { schedule: { type: 'once', at: '2026-10-19T08:00' } }).ok).toBe(false);
    expect(t.store.get(a.routine.id)!.schedule).toEqual({ type: 'daily', time: '12:00' });
    expect(t.svc.update('nope', { instruction: 'x' }).ok).toBe(false);
  });

  it('an edit saves the chosen agent and model, and an empty string clears each', () => {
    const t = setup(); svc = t.svc;
    const a = t.svc.create({ ...daily9, agent: 'opencode', model: 'provider/old' });
    if (!a.ok) throw new Error(a.error);
    expect(t.svc.update(a.routine.id, { agent: 'claude', model: 'opus' }).ok).toBe(true);
    expect(t.store.get(a.routine.id)).toMatchObject({ agent: 'claude', model: 'opus' });
    // The form sends '' for a cleared model, so switching agent never keeps the old agent's model.
    expect(t.svc.update(a.routine.id, { agent: 'agy', model: '' }).ok).toBe(true);
    expect(t.store.get(a.routine.id)).toMatchObject({ agent: 'agy', model: undefined });
    expect(t.svc.update(a.routine.id, { agent: '' }).ok).toBe(true);
    expect(t.store.get(a.routine.id)!.agent).toBeUndefined();
    expect(t.svc.update(a.routine.id, { agent: 'gpt' }).ok).toBe(false);
  });

  it('pause then resume recomputes next run from now without catching up', () => {
    const t = setup(); svc = t.svc;
    const res = t.svc.create({ ...daily9, schedule: { type: 'daily', time: '11:00' } });
    if (!res.ok) throw new Error(res.error);
    expect(res.routine.nextRunAt).toBe(at(11));
    const paused = t.svc.setEnabled(res.routine.id, false);
    if (!paused.ok) throw new Error(paused.error);
    expect(paused.routine.enabled).toBe(false);

    vi.setSystemTime(at(13));
    const resumed = t.svc.setEnabled(res.routine.id, true);
    if (!resumed.ok) throw new Error(resumed.error);
    expect(resumed.routine.nextRunAt).toBe(at(11, 0, 1));
    expect(resumed.nextRunText).toBe('tomorrow, Tuesday 20 Oct at 11:00');
    t.svc.start();
    expect(t.startJob).not.toHaveBeenCalled();
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({ detail: 'paused' }));
    expect(t.record).toHaveBeenCalledWith(expect.objectContaining({ detail: 'resumed' }));
  });

  it('remove cancels a running run and deletes the routine', () => {
    const t = setup(); svc = t.svc;
    const res = t.svc.create(daily9);
    if (!res.ok) throw new Error(res.error);
    t.svc.start();
    expect(t.svc.runNow('Morning briefing')).toEqual({ ok: true });
    expect(t.svc.remove(res.routine.id)).toEqual({ ok: true });
    expect(t.cancelJob).toHaveBeenCalledWith('job1');
    expect(t.store.list()).toEqual([]);
    expect(t.svc.remove(res.routine.id).ok).toBe(false);
  });

  it('takeGreetingNote is null while running, then delivers on the next turn', async () => {
    const t = setup(); svc = t.svc;
    const res = t.svc.create(daily9);
    if (!res.ok) throw new Error(res.error);
    t.svc.start();
    t.svc.runNow(res.routine.id);
    expect(t.svc.takeGreetingNote()).toBeNull();

    t.jobs[0].resolve('SUMMARY: Two new mails from Sam.\nDETAILS:\n- a\n- b');
    await flush();
    const got = t.svc.takeGreetingNote();
    expect(got).not.toBeNull();
    expect(got!.note).toContain('Two new mails from Sam');
    expect(got!.cards).toHaveLength(1);
    expect(got!.cards[0]).toMatchObject({ name: 'Morning briefing', status: 'ready', detailsMd: '- a\n- b' });
    const [run] = t.runsOf(res.routine.id);
    expect(run).toMatchObject({ status: 'delivered', deliveredVia: 'spoken', deliveredAt: at(10) });
    expect(t.svc.takeGreetingNote()).toBeNull();
  });

  describe('planGreetingNote / commitGreeting (continuous mode: spoken later, through the gate)', () => {
    async function ready() {
      const t = setup(); svc = t.svc;
      const res = t.svc.create(daily9);
      if (!res.ok) throw new Error(res.error);
      t.svc.start();
      t.svc.runNow(res.routine.id);
      t.jobs[0].resolve('SUMMARY: Two new mails from Sam.\nDETAILS:\n- a');
      await flush();
      return { t, routineId: res.routine.id };
    }

    it('planning marks nothing delivered; only commit does', async () => {
      const { t, routineId } = await ready();
      expect(t.svc.hasPendingGreeting()).toBe(true);
      const p = t.svc.planGreetingNote('proactive')!;
      expect(p.note).toContain('Two new mails from Sam');
      expect(p.cards).toHaveLength(1);
      expect(t.runsOf(routineId)[0]).toMatchObject({ status: 'ready', deliveredAt: null });
      expect(t.svc.hasPendingGreeting()).toBe(true);
      // Planned again (a second utterance before it was spoken): same runs, still pending.
      expect(t.svc.planGreetingNote('proactive')!.runIds).toEqual(p.runIds);
      expect(t.svc.commitGreeting(p)).toBe(true);
      expect(t.runsOf(routineId)[0]).toMatchObject({ status: 'delivered', deliveredVia: 'spoken', deliveredAt: at(10) });
      expect(t.svc.hasPendingGreeting()).toBe(false);
      expect(t.svc.planGreetingNote('proactive')).toBeNull();
    });

    it('a commit after the runs went out another way (a typed turn) is refused', async () => {
      const { t } = await ready();
      const p = t.svc.planGreetingNote('proactive')!;
      expect(t.svc.takeGreetingNote()).not.toBeNull();
      expect(t.svc.commitGreeting(p)).toBe(false);
    });

    it('the proactive note asks her to say it now, not before a reply', async () => {
      const { t } = await ready();
      const proactive = t.svc.planGreetingNote('proactive')!.note;
      expect(proactive).not.toContain('Before replying');
      expect(proactive).not.toContain('then answer them');
      expect(proactive).toContain('Two new mails from Sam');
      expect(proactive).toContain('dashboard');
      expect(t.svc.planGreetingNote('turn')!.note).toContain('Before replying');
    });

    it('a quiet routine never counts as pending', () => {
      const t = setup(); svc = t.svc;
      const q = t.svc.create({ ...daily9, delivery: 'quiet' });
      if (!q.ok) throw new Error(q.error);
      t.store.insertRun({
        id: 'q', routineId: q.routine.id, scheduledFor: at(9, 30), late: false, startedAt: at(9, 30), finishedAt: at(9, 30),
        status: 'ready', summary: 'x', detailsMd: null, error: null, jobId: null, deliveredAt: null, deliveredVia: null,
      });
      expect(t.svc.hasPendingGreeting()).toBe(false);
    });
  });

  it('a failed run is delivered with its reason', async () => {
    const t = setup(); svc = t.svc;
    const res = t.svc.create(daily9);
    if (!res.ok) throw new Error(res.error);
    t.svc.start();
    t.svc.runNow(res.routine.id);
    t.jobs[0].reject(new Error('opencode crashed'));
    await flush();
    const got = t.svc.takeGreetingNote();
    expect(got!.note).toContain("didn't finish: opencode crashed");
    expect(got!.cards[0]).toMatchObject({ status: 'failed', error: 'opencode crashed' });
    expect(t.runsOf(res.routine.id)[0]).toMatchObject({ status: 'failed', deliveredVia: 'spoken' });
  });

  it('marks superseded and stale runs, and points the rest to the dashboard', () => {
    const t = setup(); svc = t.svc;
    const mk = (name: string) => {
      const r = t.svc.create({ ...daily9, name, schedule: { type: 'every', minutes: 60 } });
      if (!r.ok) throw new Error(r.error);
      return r.routine;
    };
    const run = (routineId: string, id: string, finishedAt: number, p: Partial<RoutineRun> = {}): void => t.store.insertRun({
      id, routineId, scheduledFor: finishedAt, late: false, startedAt: finishedAt, finishedAt, status: 'ready',
      summary: `${id} done`, detailsMd: null, error: null, jobId: null, deliveredAt: null, deliveredVia: null, ...p,
    });
    const rs = ['A', 'B', 'C', 'D'].map(mk);
    rs.forEach((r, i) => run(r.id, `new${i}`, at(9, i)));
    run(rs[0].id, 'old0', at(8));
    // A daily result whose next slot (today 09:00) has passed is stale.
    const d = t.svc.create({ ...daily9, name: 'Daily' });
    if (!d.ok) throw new Error(d.error);
    run(d.routine.id, 'staleRun', at(9, 0, -1));
    // A quiet routine's run is never offered.
    const q = t.svc.create({ ...daily9, name: 'Quiet', delivery: 'quiet' });
    if (!q.ok) throw new Error(q.error);
    run(q.routine.id, 'quietRun', at(9, 30));

    const got = t.svc.takeGreetingNote()!;
    expect(got.note).toContain('and 1 more on their dashboard');
    expect(got.cards.map((c) => c.runId)).toEqual(['new3', 'new2', 'new1', 'new0']);
    for (const id of ['new0', 'new1', 'new2', 'new3']) expect(t.store.getRun(id)!.deliveredVia).toBe('spoken');
    expect(t.store.getRun('old0')!.deliveredVia).toBe('superseded');
    expect(t.store.getRun('staleRun')!.deliveredVia).toBe('stale');
    expect(t.store.getRun('quietRun')!.deliveredAt).toBeNull();
    expect(t.svc.takeGreetingNote()).toBeNull();
  });

  it('persists stale marks even when nothing is spoken', () => {
    const t = setup(); svc = t.svc;
    const d = t.svc.create(daily9);
    if (!d.ok) throw new Error(d.error);
    t.store.insertRun({
      id: 's', routineId: d.routine.id, scheduledFor: at(9, 0, -1), late: false, startedAt: at(9, 0, -1), finishedAt: at(9, 1, -1),
      status: 'ready', summary: 'old', detailsMd: null, error: null, jobId: null, deliveredAt: null, deliveredVia: null,
    });
    expect(t.svc.takeGreetingNote()).toBeNull();
    expect(t.store.getRun('s')).toMatchObject({ deliveredVia: 'stale', status: 'delivered' });
  });

  it('now delivery speaks when voice is live, else holds and notifies', async () => {
    const live = setup({ live: true }); svc = live.svc;
    const a = live.svc.create({ ...daily9, delivery: 'now' });
    if (!a.ok) throw new Error(a.error);
    live.svc.start();
    live.svc.runNow(a.routine.id);
    live.jobs[0].resolve('SUMMARY: All clear.');
    await flush();
    expect(live.b.spoken).toHaveLength(1);
    expect(live.b.spoken[0]).toContain('All clear');
    expect(live.b.cards).toHaveLength(1);
    expect(live.b.notes).toEqual([{ title: 'Yuri — Morning briefing', body: 'All clear.' }]);
    expect(live.runsOf(a.routine.id)[0]).toMatchObject({ status: 'delivered', deliveredVia: 'spoken' });
    live.svc.stop();

    const off = setup({ live: false }); svc = off.svc;
    const b = off.svc.create({ ...daily9, delivery: 'now' });
    if (!b.ok) throw new Error(b.error);
    off.svc.start();
    off.svc.runNow(b.routine.id);
    off.jobs[0].resolve('SUMMARY: All clear.');
    await flush();
    expect(off.b.spoken).toEqual([]);
    expect(off.b.notes).toHaveLength(1);
    expect(off.runsOf(b.routine.id)[0]).toMatchObject({ status: 'ready', deliveredAt: null });
    const got = off.svc.takeGreetingNote();
    expect(got!.note).toContain('All clear');
  });

  it('notifies a failure with its reason, capped at 200 chars', async () => {
    const t = setup(); svc = t.svc;
    const a = t.svc.create({ ...daily9, delivery: 'now' });
    if (!a.ok) throw new Error(a.error);
    t.svc.start();
    t.svc.runNow(a.routine.id);
    t.jobs[0].reject(new Error('x'.repeat(500)));
    await flush();
    expect(t.b.notes).toHaveLength(1);
    expect(t.b.notes[0].body.length).toBeLessThanOrEqual(200);
    expect(t.b.notes[0].body).toContain("Didn't finish");
  });

  it('next_greeting delivery does not notify', async () => {
    const t = setup(); svc = t.svc;
    const a = t.svc.create(daily9);
    if (!a.ok) throw new Error(a.error);
    t.svc.start();
    t.svc.runNow(a.routine.id);
    t.jobs[0].resolve('SUMMARY: ok.');
    await flush();
    expect(t.b.notes).toEqual([]);
    expect(t.b.spoken).toEqual([]);
    expect(t.b.changed).toHaveBeenCalled();
  });

  it('quiet delivery never speaks', async () => {
    const t = setup({ live: true }); svc = t.svc;
    const a = t.svc.create({ ...daily9, delivery: 'quiet' });
    if (!a.ok) throw new Error(a.error);
    t.svc.start();
    t.svc.runNow(a.routine.id);
    t.jobs[0].resolve('SUMMARY: ok.');
    await flush();
    expect(t.b.spoken).toEqual([]);
    expect(t.b.notes).toEqual([]);
    expect(t.runsOf(a.routine.id)[0]).toMatchObject({ status: 'delivered', deliveredVia: 'quiet' });
    expect(t.svc.takeGreetingNote()).toBeNull();
  });

  it('finishing with no bridges set does not throw (interrupted runs on start)', () => {
    const t = setup({ bridges: false }); svc = t.svc;
    const a = t.svc.create({ ...daily9, delivery: 'now' });
    if (!a.ok) throw new Error(a.error);
    t.store.insertRun({
      id: 'stuck', routineId: a.routine.id, scheduledFor: at(9), late: false, startedAt: at(9), finishedAt: null,
      status: 'running', summary: null, detailsMd: null, error: null, jobId: 'old', deliveredAt: null, deliveredVia: null,
    });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => t.svc.start()).not.toThrow();
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
    expect(t.store.getRun('stuck')).toMatchObject({ status: 'failed', deliveredAt: null });
  });

  it('views include words, running flag and last run', async () => {
    const t = setup(); svc = t.svc;
    const a = t.svc.create({ ...daily9, schedule: { type: 'daily', time: '09:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'] } });
    if (!a.ok) throw new Error(a.error);
    t.svc.start();
    t.svc.runNow(a.routine.id);
    let [v] = t.svc.views();
    expect(v).toMatchObject({
      id: a.routine.id, scheduleText: 'Every weekday at 09:00', deliveryText: 'at your first hello',
      nextRunText: 'tomorrow, Tuesday 20 Oct at 09:00', running: true,
    });
    expect(v.lastRun).toMatchObject({ status: 'running' });
    t.jobs[0].resolve('SUMMARY: ok.');
    await flush();
    [v] = t.svc.views();
    expect(v.running).toBe(false);
    expect(v.lastRun).toMatchObject({ status: 'ready', summary: 'ok.', late: false, deliveredVia: null });
    expect(v.lastRun).not.toHaveProperty('jobId');
    expect(t.svc.runs(a.routine.id)).toHaveLength(1);

    t.svc.setEnabled(a.routine.id, false);
    [v] = t.svc.views();
    expect(v).toMatchObject({ enabled: false, nextRunText: null });
  });

  it('activeRoutines lists only enabled ones', () => {
    const t = setup(); svc = t.svc;
    t.svc.create(daily9);
    t.svc.create({ ...daily9, name: 'Off' });
    t.svc.setEnabled('Off', false);
    expect(t.svc.activeRoutines()).toEqual([{ name: 'Morning briefing', instruction: 'Summarise my inbox' }]);
  });

  it('preview reports the computed next run without saving', () => {
    const t = setup(); svc = t.svc;
    const p = t.svc.preview({ type: 'daily', time: '09:00' }, 'now');
    expect(p).toEqual({
      ok: true, nextRunAt: at(9, 0, 1), nextRunText: 'tomorrow, Tuesday 20 Oct at 09:00',
      scheduleText: 'Every day at 09:00', deliveryText: 'right away',
    });
    expect(t.svc.preview({ type: 'every', minutes: 5 }).ok).toBe(false);
    expect(t.svc.preview({ type: 'daily', time: '09:00' }, 'bogus').ok).toBe(false);
    expect(t.store.list()).toEqual([]);
  });

  it('flattens newlines and control characters in a name', () => {
    const { svc } = setup();
    const r = svc.create({ name: 'Morning\n\u0007brief', instruction: 'x', schedule: { type: 'daily', time: '09:00' } });
    expect(r.ok && r.routine.name).toBe('Morning brief');
  });
});
