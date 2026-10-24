import { describe, it, expect, beforeEach } from 'vitest';
import { openDb } from './db';
import { PeriodStore, type PeriodSummary } from './period-store';

const p = (period: string, kind: 'week' | 'month', summary = 's'): PeriodSummary =>
  ({ period, kind, startDay: '2026-10-12', endDay: '2026-10-18', summary, dayCount: 3, createdAt: 1, source: 'thinker' });

describe('PeriodStore', () => {
  let store: PeriodStore;
  beforeEach(() => { store = new PeriodStore(openDb(':memory:')); });

  it('put replaces by period', () => {
    store.put(p('2026-W42', 'week', 'first'));
    store.put(p('2026-W42', 'week', 'second'));
    expect(store.list()).toHaveLength(1);
    expect(store.get('2026-W42')?.summary).toBe('second');
    expect(store.get('nope')).toBeUndefined();
  });

  it('list filters kind', () => {
    store.put(p('2026-W42', 'week'));
    store.put(p('2026-09', 'month'));
    expect(store.list('week').map((x) => x.period)).toEqual(['2026-W42']);
    expect(store.list('month').map((x) => x.period)).toEqual(['2026-09']);
    expect(store.list()).toHaveLength(2);
  });
});
