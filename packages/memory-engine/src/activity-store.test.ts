import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type DB } from './db';
import { ActivityStore, type StoredActivity } from './activity-store';

const ev = (id: string, ts: number, extra: Partial<StoredActivity> = {}): StoredActivity =>
  ({ id, ts, kind: 'system', title: id, status: 'ok', ...extra });

describe('ActivityStore', () => {
  let db: DB; let store: ActivityStore;
  beforeEach(() => { db = openDb(':memory:'); store = new ActivityStore(db); });

  it('upsert replaces by id', () => {
    store.upsert(ev('a', 1, { title: 'first', debug: { error: 'x' } }));
    store.upsert(ev('a', 1, { title: 'second' }));
    const all = store.newest(10);
    expect(all).toHaveLength(1);
    expect(all[0].title).toBe('second');
    expect(all[0].debug).toBeUndefined();
  });

  it('round-trips debug and optional fields', () => {
    const e = ev('a', 1, { detail: 'd', refId: 'r', debug: { facts: { n: 1 } } });
    store.upsert(e);
    expect(store.newest(1)[0]).toEqual(e);
  });

  it('page orders ts DESC then id DESC and pages by cursor', () => {
    for (const e of [ev('e1', 1), ev('e3a', 3), ev('e3b', 3), ev('e4', 4), ev('e5', 5)]) store.upsert(e);
    const p1 = store.page({ limit: 2 });
    expect(p1.events.map((e) => e.id)).toEqual(['e5', 'e4']);
    expect(p1.hasMore).toBe(true);
    const last1 = p1.events[1];
    const p2 = store.page({ limit: 2, before: { ts: last1.ts, id: last1.id } });
    expect(p2.events.map((e) => e.id)).toEqual(['e3b', 'e3a']);
    expect(p2.hasMore).toBe(true);
    const last2 = p2.events[1];
    const p3 = store.page({ limit: 2, before: { ts: last2.ts, id: last2.id } });
    expect(p3.events.map((e) => e.id)).toEqual(['e1']);
    expect(p3.hasMore).toBe(false);
  });

  it('page filters kinds and statuses', () => {
    store.upsert(ev('a', 1, { kind: 'job', status: 'failed' }));
    store.upsert(ev('b', 2, { kind: 'job', status: 'ok' }));
    store.upsert(ev('c', 3, { kind: 'tool', status: 'failed' }));
    const r = store.page({ kinds: ['job'], statuses: ['failed'] });
    expect(r.events.map((e) => e.id)).toEqual(['a']);
  });

  it('page search is case-insensitive and escapes % and _', () => {
    store.upsert(ev('a', 1, { title: 'x', detail: 'done 50%' }));
    store.upsert(ev('b', 2, { title: 'x', detail: 'done 500' }));
    store.upsert(ev('c', 3, { title: 'a_b' }));
    store.upsert(ev('d', 4, { title: 'axb' }));
    expect(store.page({ query: '50%' }).events.map((e) => e.id)).toEqual(['a']);
    expect(store.page({ query: 'A_B' }).events.map((e) => e.id)).toEqual(['c']);
  });

  it('limit defaults to 100 and clamps to 200', () => {
    for (let i = 0; i < 250; i++) store.upsert(ev(`e${i}`, i));
    expect(store.page({}).events).toHaveLength(100);
    expect(store.page({ limit: 500 }).events).toHaveLength(200);
  });

  it('pruneOlderThan deletes only older rows', () => {
    store.upsert(ev('old', 1)); store.upsert(ev('new', 10));
    expect(store.pruneOlderThan(5)).toBe(1);
    expect(store.newest(10).map((e) => e.id)).toEqual(['new']);
  });

  it('failRunning flips running rows', () => {
    store.upsert(ev('r', 1, { status: 'running' }));
    store.upsert(ev('o', 2, { status: 'ok' }));
    const changed = store.failRunning('restarted');
    expect(changed).toHaveLength(1);
    expect(changed[0]).toMatchObject({ id: 'r', status: 'failed', detail: 'restarted' });
    const all = store.newest(10);
    expect(all.find((e) => e.id === 'r')).toMatchObject({ status: 'failed', detail: 'restarted' });
    expect(all.find((e) => e.id === 'o')!.status).toBe('ok');
  });

  it('a corrupt debug_json yields no debug instead of failing the query', () => {
    store.upsert(ev('a', 1));
    db.prepare(`UPDATE activity_events SET debug_json = '{bad' WHERE id = 'a'`).run();
    expect(store.newest(1)[0].debug).toBeUndefined();
    expect(store.page({}).events).toHaveLength(1);
  });

  it('newest returns oldest-first', () => {
    for (let i = 1; i <= 5; i++) store.upsert(ev(`e${i}`, i));
    expect(store.newest(3).map((e) => e.id)).toEqual(['e3', 'e4', 'e5']);
  });
});
