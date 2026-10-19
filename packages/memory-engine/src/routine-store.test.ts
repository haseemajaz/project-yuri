import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type DB } from './db';
import { RoutineStore, type Routine, type RoutineRun } from './routine-store';

function routine(p: Partial<Routine> = {}): Routine {
  return {
    id: 'r1', name: 'Morning briefing', instruction: 'Summarise my inbox',
    schedule: { type: 'daily', time: '09:00' }, delivery: 'next_greeting',
    allowChanges: false, enabled: true, createdAt: 1, updatedAt: 1, anchorAt: 1,
    nextRunAt: 1000, lastRunId: null, ...p,
  };
}

function run(p: Partial<RoutineRun> = {}): RoutineRun {
  return {
    id: 'run1', routineId: 'r1', scheduledFor: 100, late: false, startedAt: null, finishedAt: null,
    status: 'ready', summary: null, detailsMd: null, error: null, jobId: null,
    deliveredAt: null, deliveredVia: null, ...p,
  };
}

describe('RoutineStore', () => {
  let db: DB; let store: RoutineStore;
  beforeEach(() => { db = openDb(':memory:'); store = new RoutineStore(db); });

  it('save + get round-trips schedule JSON and booleans', () => {
    const r = routine({ schedule: { type: 'daily', time: '09:00', days: ['mon', 'fri'] }, allowChanges: true, enabled: false });
    store.save(r);
    expect(store.get('r1')).toEqual(r);
  });

  it('findByName is case-insensitive and trimmed', () => {
    store.save(routine());
    expect(store.findByName('  morning BRIEFING ')?.id).toBe('r1');
    expect(store.findByName('nope')).toBeUndefined();
  });

  it('list is ordered by created_at', () => {
    store.save(routine({ id: 'b', name: 'b', createdAt: 2 }));
    store.save(routine({ id: 'a', name: 'a', createdAt: 1 }));
    expect(store.list().map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('listDue returns only enabled routines with next_run_at <= now, earliest first', () => {
    store.save(routine({ id: 'late', name: 'late', nextRunAt: 50 }));
    store.save(routine({ id: 'early', name: 'early', nextRunAt: 10 }));
    store.save(routine({ id: 'future', name: 'future', nextRunAt: 500 }));
    store.save(routine({ id: 'off', name: 'off', nextRunAt: 5, enabled: false }));
    store.save(routine({ id: 'none', name: 'none', nextRunAt: null }));
    expect(store.listDue(100).map((r) => r.id)).toEqual(['early', 'late']);
  });

  it('earliestNextRunAt ignores disabled and null', () => {
    expect(store.earliestNextRunAt()).toBeNull();
    store.save(routine({ id: 'off', name: 'off', nextRunAt: 5, enabled: false }));
    store.save(routine({ id: 'none', name: 'none', nextRunAt: null }));
    expect(store.earliestNextRunAt()).toBeNull();
    store.save(routine({ id: 'a', name: 'a', nextRunAt: 70 }));
    store.save(routine({ id: 'b', name: 'b', nextRunAt: 30 }));
    expect(store.earliestNextRunAt()).toBe(30);
  });

  it('delete removes the routine and its runs', () => {
    store.save(routine());
    store.insertRun(run());
    store.delete('r1');
    expect(store.get('r1')).toBeUndefined();
    expect(store.getRun('run1')).toBeUndefined();
  });

  it('insertRun/getRun/updateRun/listRuns work', () => {
    store.save(routine());
    store.insertRun(run({ id: 'a', scheduledFor: 1 }));
    store.insertRun(run({ id: 'b', scheduledFor: 2 }));
    store.updateRun('a', { status: 'running', startedAt: 5, late: true, jobId: 'j' });
    expect(store.getRun('a')).toMatchObject({ status: 'running', startedAt: 5, late: true, jobId: 'j', routineId: 'r1' });
    expect(store.listRuns('r1').map((x) => x.id)).toEqual(['b', 'a']);
    expect(store.listRuns('r1', 1)).toHaveLength(1);
  });

  it('listUndelivered returns ready and failed runs without delivered_at, newest first', () => {
    store.save(routine());
    store.insertRun(run({ id: 'old', status: 'ready', finishedAt: 10 }));
    store.insertRun(run({ id: 'new', status: 'failed', finishedAt: 20, error: 'x' }));
    store.insertRun(run({ id: 'running', status: 'running' }));
    store.insertRun(run({ id: 'skipped', status: 'skipped', finishedAt: 30 }));
    store.insertRun(run({ id: 'done', status: 'delivered', finishedAt: 40, deliveredAt: 41, deliveredVia: 'spoken' }));
    expect(store.listUndelivered().map((x) => x.id)).toEqual(['new', 'old']);
  });

  it('markDelivered sets ready→delivered with via/at, keeps failed status', () => {
    store.save(routine());
    store.insertRun(run({ id: 'ok', status: 'ready', finishedAt: 1 }));
    store.insertRun(run({ id: 'bad', status: 'failed', finishedAt: 2 }));
    store.markDelivered(['ok', 'bad'], 'spoken', 99);
    expect(store.getRun('ok')).toMatchObject({ status: 'delivered', deliveredVia: 'spoken', deliveredAt: 99 });
    expect(store.getRun('bad')).toMatchObject({ status: 'failed', deliveredVia: 'spoken', deliveredAt: 99 });
    expect(store.listUndelivered()).toHaveLength(0);
    store.markDelivered([], 'spoken', 1);
  });

  it('failInterrupted marks running runs failed with the reason', () => {
    store.save(routine());
    store.insertRun(run({ id: 'r', status: 'running' }));
    store.insertRun(run({ id: 'k', status: 'ready' }));
    expect(store.failInterrupted('Yuri stopped while this was running', 50)).toBe(1);
    expect(store.getRun('r')).toMatchObject({ status: 'failed', error: 'Yuri stopped while this was running', finishedAt: 50 });
    expect(store.getRun('k')?.status).toBe('ready');
  });

  it('migrate is idempotent', () => {
    const dir = mkdtempSync(join(tmpdir(), 'yuri-routine-'));
    try {
      const p = join(dir, 'y.db');
      openDb(p).close();
      expect(() => openDb(p).close()).not.toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
