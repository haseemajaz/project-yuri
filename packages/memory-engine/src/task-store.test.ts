import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type DB } from './db';
import { TaskStore, type BackgroundTask } from './task-store';

function task(p: Partial<BackgroundTask> = {}): BackgroundTask {
  return {
    id: p.id ?? 'task_1', label: p.label ?? 'memory-watch', kind: p.kind ?? 'interval',
    everySeconds: p.everySeconds ?? 5, fireAtMs: p.fireAtMs, action: p.action ?? { type: 'shell', command: 'echo hi' },
    stopWhen: p.stopWhen, speak: p.speak ?? true, status: p.status ?? 'running', createdAt: p.createdAt ?? 1,
  };
}

describe('TaskStore', () => {
  let db: DB; let store: TaskStore;
  beforeEach(() => { db = openDb(':memory:'); store = new TaskStore(db); });

  it('save + listByStatus round-trips with parsed action', () => {
    store.save(task());
    const running = store.listByStatus('running');
    expect(running).toHaveLength(1);
    expect(running[0].action).toEqual({ type: 'shell', command: 'echo hi' });
    expect(running[0].speak).toBe(true);
  });

  it('updateStatus changes status', () => {
    store.save(task());
    store.updateStatus('task_1', 'stopped');
    expect(store.listByStatus('running')).toHaveLength(0);
    expect(store.listByStatus('stopped')).toHaveLength(1);
  });

  it('delete removes the row', () => {
    store.save(task());
    store.delete('task_1');
    expect(store.listAll()).toHaveLength(0);
  });

  it('persists stopWhen + timer fields', () => {
    store.save(task({ id: 't2', kind: 'until', stopWhen: { contains: 'done' } }));
    const [t] = store.listByStatus('running').filter((x) => x.id === 't2');
    expect(t.stopWhen).toEqual({ contains: 'done' });
  });
});
