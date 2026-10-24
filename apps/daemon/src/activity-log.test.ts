// apps/daemon/src/activity-log.test.ts
import { describe, it, expect, vi } from 'vitest';
import { ActivityLog, capDebug, describeError, ACTIVITY_KEEP_MS, INTERRUPTED_DETAIL, type ActivityEvent, type ActivityPersistence } from './activity-log';

describe('ActivityLog', () => {
  it('records events newest-last and assigns id/ts', () => {
    const log = new ActivityLog();
    const e = log.record({ kind: 'tool', title: 'tool · x', status: 'running' });
    expect(e.id).toBeTruthy();
    expect(e.ts).toBeGreaterThan(0);
    expect(log.list()).toHaveLength(1);
  });

  it('caps at 200, dropping oldest', () => {
    const log = new ActivityLog();
    for (let i = 0; i < 250; i++) log.record({ kind: 'system', title: `e${i}`, status: 'info' });
    const list = log.list();
    expect(list).toHaveLength(200);
    expect(list[0].title).toBe('e50');
    expect(list[199].title).toBe('e249');
  });

  it('update() flips status in place by refId and fires onChange', () => {
    const log = new ActivityLog();
    let fired = 0;
    log.onChange = () => { fired++; };
    log.record({ kind: 'tool', title: 'tool · run', status: 'running', refId: 'call_1' });
    log.update('call_1', { status: 'ok', detail: 'done' });
    const found = log.list().find((e) => e.refId === 'call_1')!;
    expect(found.status).toBe('ok');
    expect(found.detail).toBe('done');
    expect(fired).toBe(2);
  });

  it('clear() empties the buffer', () => {
    const log = new ActivityLog();
    log.record({ kind: 'system', title: 'x', status: 'info' });
    log.clear();
    expect(log.list()).toHaveLength(0);
  });
});

describe('debug details', () => {
  it('keeps the END of long output, where the failure is', () => {
    const d = capDebug({ output: 'x'.repeat(10_000) + 'FATAL: boom' });
    expect(d?.output?.endsWith('FATAL: boom')).toBe(true);
    expect(d!.output!.length).toBeLessThan(4100);
  });

  it('drops empty facts and clamps long ones', () => {
    const d = capDebug({ facts: { a: '', b: 0, c: 'y'.repeat(1000), d: false } });
    expect(d?.facts).toMatchObject({ b: 0, d: false });
    expect('a' in d!.facts!).toBe(false);
    expect(String(d!.facts!.c).length).toBeLessThan(310);
  });

  it('returns undefined for an empty block', () => {
    expect(capDebug({})).toBeUndefined();
    expect(capDebug(undefined)).toBeUndefined();
  });

  it('merges debug on update instead of replacing it', () => {
    const log = new ActivityLog();
    log.record({ kind: 'job', title: 'job', status: 'running', refId: 'j1', debug: { facts: { agent: 'claude' } } });
    log.update('j1', { status: 'failed', debug: { error: 'exit 1' } });
    const e = log.list()[0];
    expect(e.debug).toEqual({ facts: { agent: 'claude' }, error: 'exit 1' });
  });

  it('keeps the facts from the start when the finish adds more', () => {
    const log = new ActivityLog();
    log.record({ kind: 'tool', title: 't', status: 'running', refId: 't1', debug: { facts: { tool: 'x', args: '{}' } } });
    log.update('t1', { status: 'failed', debug: { error: 'nope', facts: { duration: '1.0s' } } });
    expect(log.list()[0].debug).toEqual({ error: 'nope', facts: { tool: 'x', args: '{}', duration: '1.0s' } });
  });

  it('describes errors with their code, status and cause', () => {
    const err: any = new Error('spawn claude ENOENT');
    err.code = 'ENOENT';
    err.cause = new Error('not on PATH');
    const text = describeError(err);
    expect(text).toContain('Error · ENOENT: spawn claude ENOENT');
    expect(text).toContain('cause: Error: not on PATH');
    expect(describeError('plain')).toBe('plain');
    expect(describeError({ status: 500, message: 'Internal' })).toContain('500: Internal');
  });
});

describe('ActivityLog persistence', () => {
  const fakeStore = () => {
    const rows = new Map<string, ActivityEvent>();
    const calls = { prune: [] as number[], failRunning: [] as string[], upsert: 0 };
    const store: ActivityPersistence & { rows: typeof rows; calls: typeof calls; throwOnUpsert?: boolean } = {
      rows, calls,
      upsert(e) { calls.upsert++; if (store.throwOnUpsert) throw new Error('disk full'); rows.set(e.id, e); },
      newest: (n) => [...rows.values()].sort((a, b) => a.ts - b.ts).slice(-n),
      pruneOlderThan: (ts) => { calls.prune.push(ts); return 0; },
      failRunning: (detail) => {
        calls.failRunning.push(detail);
        const out: ActivityEvent[] = [];
        for (const [id, e] of rows) if (e.status === 'running') { const f = { ...e, status: 'failed' as const, detail }; rows.set(id, f); out.push(f); }
        return out;
      },
    };
    return store;
  };

  it('record writes the capped event through', () => {
    const store = fakeStore(); const log = new ActivityLog(); log.attachStore(store);
    const big = 'x'.repeat(9000);
    const e = log.record({ kind: 'tool', title: 't', status: 'ok', debug: { output: big } });
    expect(store.rows.get(e.id)!.debug).toEqual(capDebug({ output: big }));
  });

  it('update upserts the existing event id even when matched by refId', () => {
    const store = fakeStore(); const log = new ActivityLog(); log.attachStore(store);
    const e = log.record({ kind: 'tool', title: 't', status: 'running', refId: 'r1' });
    log.update('r1', { status: 'ok' });
    log.update('r1', { detail: 'again' });
    expect([...store.rows.keys()]).toEqual([e.id]);
    expect(store.rows.get(e.id)).toMatchObject({ status: 'ok', detail: 'again' });
  });

  it('a throwing store never breaks record/update', () => {
    const store = fakeStore(); store.throwOnUpsert = true;
    let t = 1_000_000; const log = new ActivityLog(); log.attachStore(store, () => t);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const e = log.record({ kind: 'tool', title: 't', status: 'running', refId: 'r' });
    log.update('r', { status: 'ok' });
    log.record({ kind: 'system', title: 'u', status: 'info' });
    expect(log.list()).toHaveLength(2);
    expect(log.list()[0]).toMatchObject({ id: e.id, status: 'ok' });
    expect(err.mock.calls.length).toBe(1);
    t += 61_000;
    log.record({ kind: 'system', title: 'v', status: 'info' });
    expect(err.mock.calls.length).toBe(2);
    err.mockRestore();
  });

  it('attachStore loads the newest 200 and marks running entries failed', () => {
    const store = fakeStore();
    for (let i = 0; i < 250; i++) store.rows.set(`e${i}`, { id: `e${i}`, ts: 1000 + i, kind: 'system', title: `e${i}`, status: i === 249 ? 'running' : 'ok' });
    const log = new ActivityLog(); let fired = 0; log.onChange = () => { fired++; };
    log.attachStore(store, () => 2000);
    const list = log.list();
    expect(list).toHaveLength(200);
    expect(list[0].id).toBe('e50');
    expect(list[199]).toMatchObject({ id: 'e249', status: 'failed', detail: INTERRUPTED_DETAIL });
    expect(fired).toBe(0);
  });

  it('attachStore keeps and stores entries recorded before it', () => {
    const store = fakeStore(); const log = new ActivityLog();
    const early = log.record({ kind: 'error', title: 'vault', status: 'failed', ts: 5000 });
    log.attachStore(store, () => 6000);
    expect(store.rows.has(early.id)).toBe(true);
    expect(log.list().map((e) => e.id)).toContain(early.id);
  });

  it('attachStore prunes older than 7 days', () => {
    const store = fakeStore(); const log = new ActivityLog();
    log.attachStore(store, () => 10 * ACTIVITY_KEEP_MS);
    expect(store.calls.prune).toEqual([9 * ACTIVITY_KEEP_MS]);
    log.prune();
    expect(store.calls.prune).toEqual([9 * ACTIVITY_KEEP_MS, 9 * ACTIVITY_KEEP_MS]);
  });
});
