import { describe, it, expect } from 'vitest';
import type { MemoryEntry } from '@yuri/memory-engine';
import { applyMemoryUpdates, memoriesOfferedFor, type MemoryUpdateOps } from './memory-updates';

// Timestamps are epoch ms in these fixtures; the entries store them as ISO strings, as the store does.
const fact = (id: string, ts: number): MemoryEntry => ({ id, key: id, content: `fact ${id}`, timestamp: new Date(ts).toISOString(), type: 'fact' });
const pref = (id: string, ts: number): MemoryEntry => ({ id, key: id, content: `pref ${id}`, timestamp: new Date(ts).toISOString(), type: 'preference' });
const task = (id: string, ts: number, status: MemoryEntry['status']): MemoryEntry => ({ id, key: id, content: `task ${id}`, timestamp: new Date(ts).toISOString(), type: 'task', status });
const job = (id: string, ts: number, status: MemoryEntry['status']): MemoryEntry => ({ id, key: id, content: `job ${id}`, timestamp: new Date(ts).toISOString(), type: 'job', status });

function fakeOps(overrides: Partial<MemoryUpdateOps> = {}): MemoryUpdateOps & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    complete: (id) => { calls.push(`complete:${id}`); return true; },
    drop: (id) => { calls.push(`drop:${id}`); return true; },
    update: async (id, content) => { calls.push(`update:${id}:${content}`); return true; },
    ...overrides,
  };
}

describe('memoriesOfferedFor', () => {
  it('offers only memories created by the end of the day, and only open tasks', () => {
    const out = memoriesOfferedFor([fact('f1', 5), fact('f2', 20), task('t1', 5, 'pending'), task('t2', 5, 'completed')], 10);
    expect(out.map((m) => m.id)).toEqual(['f1', 't1']);
  });

  it('includes active tasks and jobs, and excludes finished or failed ones', () => {
    const out = memoriesOfferedFor(
      [task('a', 5, 'active'), job('j-pending', 5, 'pending'), job('j-failed', 5, 'failed'), job('j-done', 5, 'completed')],
      10,
    );
    expect(out.map((m) => m.id)).toEqual(['a', 'j-pending']);
  });

  it('offers preferences created by the end of the day', () => {
    const out = memoriesOfferedFor([pref('p1', 5), pref('p2', 20)], 10);
    expect(out.map((m) => m.id)).toEqual(['p1']);
  });

  it('includes a memory created exactly at the day end', () => {
    expect(memoriesOfferedFor([fact('edge', 10)], 10).map((m) => m.id)).toEqual(['edge']);
  });
});

describe('applyMemoryUpdates', () => {
  const offered = [task('t1', 5, 'pending'), fact('f1', 5), fact('f2', 5), fact('f3', 5), fact('f4', 5), fact('f5', 5)];

  it('applies complete/update/drop and ignores the rest', async () => {
    const ops = fakeOps();
    const c = await applyMemoryUpdates(
      [
        { id: 't1', action: 'complete' },
        { id: 'f1', action: 'update', content: 'moved to Pune' },
        { id: 'f3', action: 'drop' },
        { id: 'f1', action: 'drop' }, // duplicate id: the first one wins
        { id: 'zzz', action: 'drop' }, // unknown id
        { id: 'f2', action: 'complete' }, // a fact cannot be completed
        { id: 'f4', action: 'update', content: '  ' }, // empty after trimming
        { id: 'f5', action: 'keep' }, // keep does nothing and is not counted
      ],
      offered,
      ops,
    );
    expect(c).toEqual({ completed: 1, updated: 1, dropped: 1, ignored: 4 });
    expect(ops.calls).toEqual(['complete:t1', 'update:f1:moved to Pune', 'drop:f3']);
  });

  it('ignores an update whose content is unchanged from the current content', async () => {
    const ops = fakeOps();
    const c = await applyMemoryUpdates([{ id: 'f1', action: 'update', content: 'fact f1' }], offered, ops);
    expect(c).toEqual({ completed: 0, updated: 0, dropped: 0, ignored: 1 });
    expect(ops.calls).toEqual([]);
  });

  it('never touches a memory newer than the day even if the model names it', async () => {
    const ops = fakeOps();
    const c = await applyMemoryUpdates([{ id: 'newer', action: 'drop' }], memoriesOfferedFor([fact('newer', 20)], 10), ops);
    expect(c.ignored).toBe(1);
    expect(ops.calls).toEqual([]);
  });

  it('counts an op that returns false as ignored', async () => {
    const ops = fakeOps({
      drop: () => false,
      update: async () => false,
      complete: () => false,
    });
    const c = await applyMemoryUpdates(
      [{ id: 'f1', action: 'drop' }, { id: 'f2', action: 'update', content: 'x' }, { id: 't1', action: 'complete' }],
      offered,
      ops,
    );
    expect(c).toEqual({ completed: 0, updated: 0, dropped: 0, ignored: 3 });
  });
});
