import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type DB } from './db';
import { SpendStore, type SpendEntryInput } from './spend-store';
import { UsageStore } from './usage-store';

function entry(over: Partial<SpendEntryInput>): SpendEntryInput {
  return {
    at: 1000, day: '2026-10-24', source: 'job', agent: 'opencode', refId: 'j1', label: 'a job',
    costUsd: 1, tokensIn: 10, tokensOut: 5, tokensCache: 3, ...over,
  };
}

describe('SpendStore', () => {
  let db: DB; let store: SpendStore;
  beforeEach(() => { db = openDb(':memory:'); store = new SpendStore(db); });

  it('days() returns every day in range, empty ones included, with sums', () => {
    store.record(entry({ costUsd: 1.5 }));
    store.record(entry({ refId: 'j2', costUsd: 0.5, tokensIn: 1, tokensOut: 1, tokensCache: 1 }));
    store.record(entry({ day: '2026-10-20', costUsd: 2 }));
    const rows = store.days('2026-10-18', '2026-10-24');
    expect(rows).toHaveLength(7);
    expect(rows.map((r) => r.day)[0]).toBe('2026-10-18');
    expect(rows[1]).toEqual({ day: '2026-10-19', costUsd: 0, tokens: 0, unpriced: 0 });
    const last = rows[6];
    expect(last.costUsd).toBeCloseTo(2);
    expect(last.tokens).toBe(18 + 3);
  });

  it('does not count an entry recorded for the 25th on the 24th', () => {
    store.record(entry({ day: '2026-10-25', costUsd: 9 }));
    expect(store.days('2026-10-24', '2026-10-24')[0].costUsd).toBe(0);
  });

  it('bySource keeps think and routine apart and counts unpriced', () => {
    store.record(entry({ source: 'think', agent: 'opencode', refId: 't1', costUsd: 1 }));
    store.record(entry({ source: 'routine', agent: 'opencode', refId: 'r1', costUsd: 2 }));
    store.record(entry({ source: 'routine', agent: 'opencode', refId: 'r2', costUsd: null }));
    const rows = store.bySource('2026-10-24', '2026-10-24');
    const think = rows.find((r) => r.source === 'think')!;
    const routine = rows.find((r) => r.source === 'routine')!;
    expect(think).toMatchObject({ runs: 1, costUsd: 1, unpriced: 0 });
    expect(routine).toMatchObject({ runs: 2, costUsd: 2, unpriced: 1 });
  });

  it('top sums by refId and orders by cost descending', () => {
    store.record(entry({ refId: 'a', label: 'A', costUsd: 1 }));
    store.record(entry({ refId: 'a', label: 'A', costUsd: 1.5 }));
    store.record(entry({ refId: 'b', label: 'B', costUsd: 2 }));
    store.record(entry({ refId: 'c', label: 'C', costUsd: 0.1 }));
    store.record(entry({ refId: 'd', label: 'D', costUsd: 0.05 }));
    const top = store.top('2026-10-24', '2026-10-24', 3);
    expect(top.map((t) => t.refId)).toEqual(['a', 'b', 'c']);
    expect(top[0].costUsd).toBeCloseTo(2.5);
    expect(top[0].agent).toBe(entry({}).agent);
  });
});

describe('UsageStore.tokensBetween', () => {
  it('sums in+out across days in range', () => {
    const db = openDb(':memory:');
    const u = new UsageStore(db);
    u.increment('gemini', 'm1', '2026-10-23', { tokensIn: 10, tokensOut: 2 });
    u.increment('gemini', 'm2', '2026-10-24', { tokensIn: 5, tokensOut: 1 });
    u.increment('gemini', 'm2', '2026-10-25', { tokensIn: 100, tokensOut: 100 });
    expect(u.tokensBetween('2026-10-23', '2026-10-24')).toBe(18);
    expect(u.tokensBetween('2026-10-01', '2026-10-02')).toBe(0);
  });
});
