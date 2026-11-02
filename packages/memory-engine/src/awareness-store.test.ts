import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type DB } from './db';
import { AwarenessStore, AWARENESS_KEEP_MS, type StoredAwareness } from './awareness-store';

describe('AwarenessStore', () => {
  let db: DB; let store: AwarenessStore;
  beforeEach(() => { db = openDb(':memory:'); store = new AwarenessStore(db); });

  it('records and reads events newest first', () => {
    store.record({ ts: 1_000, kind: 'focus', app: 'Xcode', title: 'main.swift' });
    store.record({ ts: 2_000, kind: 'screen', summary: 'Terminal showing a failing build' });
    const page = store.page({});
    expect(page.events.map((e) => e.ts)).toEqual([2_000, 1_000]);
    expect(page.hasMore).toBe(false);
    expect(page.events[1]).toMatchObject({ kind: 'focus', app: 'Xcode', title: 'main.swift' });
    expect(page.events[0]).toMatchObject({ kind: 'screen', summary: 'Terminal showing a failing build' });
  });

  it('pages by (ts, id) cursor so equal timestamps never skip or repeat', () => {
    for (let i = 1; i <= 5; i++) store.record({ ts: 3, kind: 'focus', app: `a${i}` });
    const p1 = store.page({ limit: 3 });
    expect(p1.hasMore).toBe(true);
    const last1 = p1.events[2];
    const p2 = store.page({ limit: 3, before: { ts: last1.ts, id: last1.id } });
    expect(p2.hasMore).toBe(false);
    expect([...p1.events, ...p2.events].map((e) => e.app)).toEqual(['a5', 'a4', 'a3', 'a2', 'a1']);
  });

  it('page filters kinds and since', () => {
    store.record({ ts: 1, kind: 'focus', app: 'a' });
    store.record({ ts: 2, kind: 'screen', summary: 'b' });
    store.record({ ts: 3, kind: 'focus', app: 'c' });
    expect(store.page({ kinds: ['focus'] }).events).toHaveLength(2);
    expect(store.page({ kinds: ['focus'], since: 3 }).events.map((e) => e.app)).toEqual(['c']);
  });

  it('limit defaults to 100 and clamps to 200', () => {
    for (let i = 0; i < 250; i++) store.record({ ts: i, kind: 'focus', app: `a${i}` });
    expect(store.page({}).events).toHaveLength(100);
    expect(store.page({ limit: 500 }).events).toHaveLength(200);
  });

  it('prunes events older than retention', () => {
    store.record({ ts: Date.now() - 31 * 86_400_000, kind: 'focus', app: 'a', title: 'b' });
    store.record({ ts: Date.now(), kind: 'focus', app: 'c', title: 'd' });
    store.pruneOlderThan(Date.now() - 30 * 86_400_000);
    expect(store.page({ limit: 10 }).events).toHaveLength(1);
  });

  it('rewrites in place by refId like the Activity log and defaults kind', () => {
    store.record({ ts: 1, kind: 'screen', summary: 'first', refId: 'run1' });
    store.record({ ts: 2, kind: 'screen', summary: 'second', refId: 'run1' });
    store.record({ ts: 3, app: 'Xcode', title: 'main.swift' });
    const all = store.page({}).events;
    expect(all).toHaveLength(2);
    expect(all.find((e) => e.refId === 'run1')).toMatchObject({ ts: 2, summary: 'second' });
    expect(all.find((e) => e.ts === 3)).toMatchObject({ kind: 'screen', app: 'Xcode', title: 'main.swift' });
  });

  it('caps and round-trips detail, tolerating a corrupt row', () => {
    store.record({ ts: 1, kind: 'agent', summary: 'obs', detail: { error: 'x'.repeat(9_000), ok: 1 } });
    const first = store.page({}).events[0] as StoredAwareness & { detail: Record<string, unknown> };
    expect(first.detail.ok).toBe(1);
    expect((first.detail.error as string).length).toBeLessThanOrEqual(4_001);
    db.prepare(`UPDATE awareness_events SET detail_json = '{bad' WHERE id = ?`).run(first.id);
    expect(store.page({}).events).toHaveLength(1);
    expect(store.page({}).events[0].detail).toBeUndefined();
  });

  it('keeps AWARENESS_KEEP_MS at 30 days', () => {
    expect(AWARENESS_KEEP_MS).toBe(30 * 86_400_000);
  });
});
