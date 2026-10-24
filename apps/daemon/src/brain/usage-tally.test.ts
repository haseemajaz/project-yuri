import { describe, it, expect } from 'vitest';
import { UsageTally } from './usage-tally';

const u = (costUsd: number | null, i: number, o: number, c: number) => ({ costUsd, tokensIn: i, tokensOut: o, tokensCache: c });

describe('UsageTally', () => {
  it('sums across sessions and forgets what it handed out', () => {
    const t = new UsageTally();
    t.add('s1', u(0.01, 10, 1, 0));
    t.add('s1', u(0.02, 20, 2, 5));
    t.add('s2', u(0.03, 30, 3, 0));
    expect(t.take(['s1', 's2'])).toEqual(u(0.06, 60, 6, 5));
    expect(t.take(['s1'])).toBeNull();
  });

  it('is null when nothing was seen, and keeps an unknown price unknown', () => {
    const t = new UsageTally();
    expect(t.take(['nope'])).toBeNull();
    t.add('s', u(null, 5, 1, 0));
    expect(t.take(['s'])?.costUsd).toBeNull();
  });

  it('drops late adds for a taken id, then accepts the id again after the tombstone expires', () => {
    let now = 0;
    const t = new UsageTally(() => now);
    t.add('s', u(1, 1, 1, 0));
    expect(t.take(['s'])).not.toBeNull();
    t.add('s', u(1, 1, 1, 0));
    expect(t.size).toBe(0);
    expect(t.take(['s'])).toBeNull();
    now += 61_000;
    t.add('s', u(2, 2, 2, 0));
    expect(t.take(['s'])?.costUsd).toBe(2);
  });

  it('does not grow past its cap', () => {
    const t = new UsageTally();
    for (let i = 0; i < 2000; i++) t.add(`s${i}`, u(1, 1, 1, 0));
    expect(t.size).toBeLessThanOrEqual(500);
    expect(t.take(['s1999'])).not.toBeNull();
  });

  it('reopen lets a resumed session count again right after a take', () => {
    const t = new UsageTally(() => 0);
    t.add('s1', u(1, 1, 1, 0));
    t.take(['s1']);
    t.reopen('s1');
    t.add('s1', u(3, 3, 3, 0));
    expect(t.take(['s1'])).toEqual(u(3, 3, 3, 0));
  });
});
