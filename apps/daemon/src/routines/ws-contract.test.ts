import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { openDb, RoutineStore } from '@yuri/memory-engine';
import { RoutineGrants } from './grants';
import { RoutineService } from './service';
import { handleRoutineMessage } from './ws-contract';

/** Monday 19 Oct 2026, 08:00 UTC. */
const NOW = Date.UTC(2026, 9, 19, 8);

function setup() {
  const store = new RoutineStore(openDb(':memory:'));
  const svc = new RoutineService({
    store,
    startJob: vi.fn(() => ({ jobId: 'job1', done: new Promise<string>(() => {}) })),
    cancelJob: vi.fn(),
    activityLog: { record: vi.fn() },
    grants: new RoutineGrants(() => NOW),
    now: () => NOW,
    tz: () => 'UTC',
  });
  const replies: any[] = [];
  const reply = (m: object) => { replies.push(m); };
  const stopTask = vi.fn((id: string) => id === 'task_1');
  const handle = (payload: any) => handleRoutineMessage(svc, payload, reply, stopTask);
  return { svc, store, replies, stopTask, handle };
}

const input = { name: 'Morning mail', instruction: 'Summarize my unread mail', schedule: { type: 'daily', time: '09:00' } };

describe('handleRoutineMessage', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); });

  it('create_routine replies routine_op_result ok with id', () => {
    const { handle, replies, svc } = setup();
    expect(handle({ type: 'create_routine', requestId: 'r1', input })).toBe(true);
    expect(replies).toHaveLength(1);
    const id = svc.views()[0].id;
    expect(replies[0]).toEqual({ type: 'routine_op_result', requestId: 'r1', ok: true, id });
  });

  it('create_routine with invalid input replies ok:false with the reason', () => {
    const { handle, replies, svc } = setup();
    handle({ type: 'create_routine', requestId: 'r2', input: { ...input, schedule: { type: 'every', minutes: 5 } } });
    expect(replies[0]).toMatchObject({ type: 'routine_op_result', requestId: 'r2', ok: false });
    expect(replies[0].error).toContain('15 minutes');
    expect(svc.views()).toHaveLength(0);
  });

  it('create_routine without an input object is refused, not thrown', () => {
    const { handle, replies } = setup();
    expect(handle({ type: 'create_routine', requestId: 'r3' })).toBe(true);
    expect(replies[0]).toMatchObject({ type: 'routine_op_result', requestId: 'r3', ok: false });
  });

  it('update_routine replies routine_op_result with the id', () => {
    const { handle, replies, svc } = setup();
    handle({ type: 'create_routine', requestId: 'c', input });
    const id = svc.views()[0].id;
    handle({ type: 'update_routine', requestId: 'u1', id, patch: { name: 'Mail digest' } });
    expect(replies[1]).toEqual({ type: 'routine_op_result', requestId: 'u1', ok: true, id });
    expect(svc.views()[0].name).toBe('Mail digest');
    handle({ type: 'update_routine', requestId: 'u2', id: 'nope', patch: { name: 'x' } });
    expect(replies[2]).toMatchObject({ requestId: 'u2', ok: false });
  });

  it('preview_routine replies routine_preview with the requestId echoed', () => {
    const { handle, replies } = setup();
    handle({ type: 'preview_routine', requestId: 'p1', schedule: { type: 'daily', time: '09:00' }, delivery: 'now' });
    expect(replies[0]).toMatchObject({
      type: 'routine_preview', requestId: 'p1', ok: true, nextRunAt: Date.UTC(2026, 9, 19, 9),
    });
    expect(typeof replies[0].nextRunText).toBe('string');
    expect(typeof replies[0].scheduleText).toBe('string');
    expect(typeof replies[0].deliveryText).toBe('string');
    handle({ type: 'preview_routine', requestId: 'p2', schedule: { type: 'every', minutes: 1 } });
    expect(replies[1]).toMatchObject({ type: 'routine_preview', requestId: 'p2', ok: false });
    expect(replies[1].error).toContain('15 minutes');
  });

  it('get_routine_runs replies routine_runs', () => {
    const { handle, replies, svc } = setup();
    handle({ type: 'create_routine', requestId: 'c', input });
    const id = svc.views()[0].id;
    handle({ type: 'get_routine_runs', routineId: id });
    expect(replies[1]).toEqual({ type: 'routine_runs', routineId: id, runs: [] });
  });

  it('pause/resume/delete/run_now call the service and reply errors only on failure', () => {
    const { handle, replies, svc } = setup();
    svc.start(); // run_now is refused until the runner has started
    handle({ type: 'create_routine', requestId: 'c', input });
    const id = svc.views()[0].id;
    replies.length = 0;

    const setEnabled = vi.spyOn(svc, 'setEnabled');
    const runNow = vi.spyOn(svc, 'runNow');
    const remove = vi.spyOn(svc, 'remove');

    handle({ type: 'pause_routine', id });
    expect(setEnabled).toHaveBeenLastCalledWith(id, false);
    expect(svc.views()[0].enabled).toBe(false);
    handle({ type: 'resume_routine', id });
    expect(setEnabled).toHaveBeenLastCalledWith(id, true);
    handle({ type: 'run_routine_now', id });
    expect(runNow).toHaveBeenCalledWith(id);
    handle({ type: 'delete_routine', id });
    expect(remove).toHaveBeenCalledWith(id);
    expect(replies).toEqual([]);

    // Each one on an unknown routine says why, to the asking window.
    for (const type of ['pause_routine', 'resume_routine', 'run_routine_now', 'delete_routine']) {
      handle({ type, id: 'gone', requestId: `x-${type}` });
    }
    expect(replies).toHaveLength(4);
    for (const r of replies) {
      expect(r).toMatchObject({ type: 'routine_op_result', ok: false, id: 'gone' });
      expect(r.error).toMatch(/No routine/);
    }
    expect(replies[0].requestId).toBe('x-pause_routine');
    svc.stop();
  });

  it('skip_routine_today calls the service and reports failure', () => {
    const { handle, replies, svc } = setup();
    const skip = vi.spyOn(svc, 'skipToday');
    expect(handle({ type: 'skip_routine_today', id: 'gone', requestId: 'q1' })).toBe(true);
    expect(skip).toHaveBeenCalledWith('gone');
    expect(replies[0]).toMatchObject({ type: 'routine_op_result', requestId: 'q1', ok: false, id: 'gone' });
  });

  it('a failure without a requestId still carries one (empty)', () => {
    const { handle, replies } = setup();
    handle({ type: 'pause_routine', id: 'gone' });
    expect(replies[0]).toMatchObject({ type: 'routine_op_result', requestId: '', ok: false });
  });

  it('stop_task calls stopTask', () => {
    const { handle, replies, stopTask } = setup();
    expect(handle({ type: 'stop_task', id: 'task_1' })).toBe(true);
    expect(stopTask).toHaveBeenCalledWith('task_1');
    expect(replies).toEqual([]);
    handle({ type: 'stop_task', id: 'task_9' });
    expect(replies[0]).toMatchObject({ type: 'error' });
    expect(replies[0].message).toContain('task_9');
  });

  it('ignores malformed ids rather than calling the service', () => {
    const { handle, replies, stopTask, svc } = setup();
    const setEnabled = vi.spyOn(svc, 'setEnabled');
    expect(handle({ type: 'pause_routine', id: 42 })).toBe(true);
    expect(handle({ type: 'stop_task' })).toBe(true);
    expect(handle({ type: 'get_routine_runs' })).toBe(true);
    expect(setEnabled).not.toHaveBeenCalled();
    expect(stopTask).not.toHaveBeenCalled();
    expect(replies).toEqual([]);
  });

  it('returns false for unrelated types', () => {
    const { handle, replies } = setup();
    expect(handle({ type: 'audio', data: 'x' })).toBe(false);
    expect(handle({ type: 'cancel_job', id: 'j' })).toBe(false);
    expect(handle(null)).toBe(false);
    expect(replies).toEqual([]);
  });
});
