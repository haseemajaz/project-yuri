import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type DB } from './db';
import { PlaybookVersionStore } from './playbook-version-store';

describe('PlaybookVersionStore', () => {
  let db: DB; let store: PlaybookVersionStore;
  beforeEach(() => { db = openDb(':memory:'); store = new PlaybookVersionStore(db); });

  it('keeps whole-file before/after snapshots per change, newest first', () => {
    const a = store.add({ ts: 1_000, section: 'Deploys', kind: 'append', before: '', after: '## Deploys\nuse pnpm\n' });
    const b = store.add({ ts: 2_000, section: 'Deploys', kind: 'rewrite', before: '## Deploys\nuse pnpm\n', after: '## Deploys\nuse pnpm, then tag\n' });
    expect(store.since(0).map((r) => r.id)).toEqual([b, a]);
    expect(store.get(a)).toMatchObject({ section: 'Deploys', kind: 'append', before: '', after: '## Deploys\nuse pnpm\n', revertedAt: undefined });
  });

  it('since() reads only rows at or after a time; a reverted row says when', () => {
    const a = store.add({ ts: 1_000, section: 'A', kind: 'append', before: '', after: 'x' });
    store.add({ ts: 5_000, section: 'B', kind: 'append', before: 'x', after: 'xy' });
    store.markReverted(a, 9_000);
    expect(store.since(2_000).map((r) => r.section)).toEqual(['B']);
    expect(store.get(a)?.revertedAt).toBe(9_000);
  });

  it('prunes rows older than a time', () => {
    store.add({ ts: 1_000, section: 'old', kind: 'append', before: '', after: 'a' });
    store.add({ ts: 9_000, section: 'new', kind: 'append', before: 'a', after: 'ab' });
    expect(store.pruneOlderThan(5_000)).toBe(1);
    expect(store.since(0).map((r) => r.section)).toEqual(['new']);
  });
});
