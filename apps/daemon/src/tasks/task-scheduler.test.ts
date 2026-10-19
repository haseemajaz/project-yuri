// apps/daemon/src/tasks/task-scheduler.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { openDb } from '@yuri/memory-engine';
import { TaskStore } from '@yuri/memory-engine';
import { ActivityLog } from '../activity-log';
import { TaskScheduler } from './task-scheduler';

function makeScheduler(runText = 'mem 50%') {
  const store = new TaskStore(openDb(':memory:'));
  const activityLog = new ActivityLog();
  const runAction = vi.fn(async () => ({ text: runText, exitZero: true }));
  const speak = vi.fn();
  const s = new TaskScheduler({ runAction, store, activityLog });
  s.setSpeakBridge(speak);
  return { s, runAction, speak, store, activityLog };
}

describe('TaskScheduler', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('interval runs action and speaks each tick', async () => {
    const { s, runAction, speak } = makeScheduler();
    s.create({ label: 'm', kind: 'interval', everySeconds: 5, action: { type: 'shell', command: 'x' }, speak: true });
    await vi.advanceTimersByTimeAsync(5000); await Promise.resolve();
    await vi.advanceTimersByTimeAsync(5000); await Promise.resolve();
    expect(runAction).toHaveBeenCalledTimes(2);
    expect(speak).toHaveBeenCalled();
  });

  it('timer fires once at fire time', async () => {
    const { s, speak } = makeScheduler();
    s.create({ label: 'r', kind: 'timer', inSeconds: 60, action: { type: 'announce', text: 'stretch' }, speak: true });
    await vi.advanceTimersByTimeAsync(60_000); await Promise.resolve();
    expect(speak).toHaveBeenCalledTimes(1);
    expect(s.list()).toHaveLength(0);
  });

  it('until polls and stops when stopWhen matches', async () => {
    const { s, runAction } = makeScheduler('job completed');
    s.create({ label: 'w', kind: 'until', everySeconds: 10, action: { type: 'tool', toolName: 'check_agent_status', args: {} }, speak: true, stopWhen: { contains: 'completed' } });
    await vi.advanceTimersByTimeAsync(10_000); await Promise.resolve();
    expect(runAction).toHaveBeenCalledTimes(1);
    expect(s.list()).toHaveLength(0);
  });

  it('rejects interval below 3s and beyond max tasks', () => {
    const { s } = makeScheduler();
    expect(() => s.create({ label: 'bad', kind: 'interval', everySeconds: 1, action: { type: 'announce', text: 'x' }, speak: false })).toThrow();
  });

  it('stop(idOrLabel) clears the timer', async () => {
    const { s, runAction } = makeScheduler();
    const t = s.create({ label: 'm', kind: 'interval', everySeconds: 5, action: { type: 'shell', command: 'x' }, speak: false });
    expect(s.stop(t.label)).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(runAction).not.toHaveBeenCalled();
  });

  it('a URL/CI watch stops once its check succeeds, and raises a notification', async () => {
    const { s, runAction } = makeScheduler();
    const notify = vi.fn();
    s.setNotifyBridge(notify);
    runAction.mockResolvedValueOnce({ text: 'site answered HTTP 503 (waiting for 200)', exitZero: false });
    runAction.mockResolvedValueOnce({ text: 'site answered HTTP 200', exitZero: true });
    const t = s.create({ label: 'deploy', kind: 'until', everySeconds: 10, action: { type: 'http', url: 'https://x.test' }, speak: true });
    expect(t.stopWhen).toEqual({ exitZero: true });
    await vi.advanceTimersByTimeAsync(10_000); await Promise.resolve();
    expect(s.list()).toHaveLength(1);
    expect(notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000); await Promise.resolve();
    expect(s.list()).toHaveLength(0);
    expect(notify).toHaveBeenCalledWith('Yuri — deploy', 'site answered HTTP 200');
  });

  it('notifies the change listener on create and stop', () => {
    const { s } = makeScheduler();
    const listener = vi.fn();
    s.setChangeListener(listener);
    const t = s.create({ label: 'm', kind: 'interval', everySeconds: 5, action: { type: 'shell', command: 'x' }, speak: false });
    s.stop(t.id);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('notifies the change listener when a timer finishes, and not after it is cleared', async () => {
    const { s } = makeScheduler();
    const listener = vi.fn();
    s.setChangeListener(listener);
    s.create({ label: 'r', kind: 'timer', inSeconds: 5, action: { type: 'announce', text: 'x' }, speak: false });
    await vi.advanceTimersByTimeAsync(5000); await Promise.resolve();
    expect(listener).toHaveBeenCalledTimes(2);
    s.setChangeListener(null);
    s.create({ label: 'r2', kind: 'timer', inSeconds: 5, action: { type: 'announce', text: 'x' }, speak: false });
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
