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

  it('between() reads a time range oldest first, inclusive, kind-filtered and capped at 500', () => {
    store.record({ ts: 100, kind: 'focus', app: 'before' });
    store.record({ ts: 200, kind: 'focus', app: 'A' });
    store.record({ ts: 250, kind: 'agent', summary: 'Claude Code finished' });
    store.record({ ts: 300, kind: 'focus', app: 'B' });
    store.record({ ts: 400, kind: 'focus', app: 'after' });
    expect(store.between(200, 300).map((e) => e.ts)).toEqual([200, 250, 300]);
    expect(store.between(200, 300, { kinds: ['agent'] }).map((e) => e.summary)).toEqual(['Claude Code finished']);
    for (let i = 0; i < 600; i++) store.record({ ts: 1_000 + i, kind: 'focus', app: 'x' });
    expect(store.between(1_000, 2_000, { limit: 10_000 })).toHaveLength(500);
    expect(store.between(1_000, 2_000, { limit: 3 }).map((e) => e.ts)).toEqual([1_000, 1_001, 1_002]);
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
    expect(store.pruneOlderThan(Date.now() - 30 * 86_400_000)).toBe(1);
    const left = store.page({ limit: 10 }).events;
    expect(left).toHaveLength(1);
    expect(left[0].app).toBe('c');
  });

  it('rewrites in place by refId: ts is re-stamped, omitted fields survive, the row keeps its id', () => {
    store.record({ ts: 1, kind: 'focus', summary: 'first', app: 'Xcode', title: 'main.swift', sessionKey: 'sk-1', refId: 'run1' });
    const first = store.page({}).events[0];
    store.record({ ts: 2, summary: 'second', refId: 'run1' });
    const all = store.page({}).events;
    expect(all).toHaveLength(1);
    expect(all[0].id).toBe(first.id);
    expect(all[0]).toMatchObject({
      ts: 2, kind: 'focus', summary: 'second', app: 'Xcode', title: 'main.swift', sessionKey: 'sk-1',
    });
  });

  it('a rewrite touches only the newest row matching the refId', () => {
    store.record({ ts: 1, kind: 'screen', summary: 'oldest', refId: 'run1' });
    // A duplicate refId can only exist through a raw write; make one to pin the fence.
    db.prepare(`INSERT INTO awareness_events (ts, kind, summary, ref_id) VALUES (?, 'screen', 'middle', 'run1')`).run(2);
    store.record({ ts: 3, kind: 'screen', summary: 'rewritten', refId: 'run1' });
    const all = store.page({});
    expect(all.events).toHaveLength(2);
    expect(all.events[0]).toMatchObject({ ts: 3, summary: 'rewritten' });
    expect(all.events[0].id).toBe(2); // the rewrite target keeps its own id
    expect(all.events[1]).toMatchObject({ ts: 1, summary: 'oldest' }); // the older match is untouched
  });

  it('defaults kind on insert', () => {
    store.record({ ts: 3, app: 'Xcode', title: 'main.swift' });
    expect(store.page({}).events[0]).toMatchObject({ kind: 'screen', app: 'Xcode', title: 'main.swift' });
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

  it('caps strings nested in detail objects and arrays, keeping the JSON valid', () => {
    store.record({
      ts: 1, kind: 'agent', summary: 'obs',
      detail: { outer: { inner: 'y'.repeat(9_000) }, list: ['z'.repeat(9_000), 1] },
    });
    const e = store.page({}).events[0] as StoredAwareness & { detail: { outer: { inner: string }; list: unknown[] } };
    expect(e.detail.outer.inner.length).toBeLessThanOrEqual(4_001);
    expect((e.detail.list[0] as string).length).toBeLessThanOrEqual(4_001);
    expect(e.detail.list[1]).toBe(1);
  });

  it('keeps AWARENESS_KEEP_MS at 30 days', () => {
    expect(AWARENESS_KEEP_MS).toBe(30 * 86_400_000);
  });
});
