import { describe, expect, it } from 'vitest';
import { formatWhatHappened, whatHappenedRange } from './what-happened';

const T = Date.UTC(2026, 10, 2, 15, 0);
const MIN = 60_000;

describe('whatHappenedRange', () => {
  it('"at" is a half hour around that moment', () => {
    expect(whatHappenedRange({ at: '2026-11-02T15:00:00Z' }, T + 60 * MIN)).toEqual({ from: T - 15 * MIN, to: T + 15 * MIN });
  });
  it('from/to are taken as given; neither is the last 90 min', () => {
    expect(whatHappenedRange({ from: '2026-11-02T14:00:00Z', to: '2026-11-02T15:00:00Z' }, T)).toEqual({ from: T - 60 * MIN, to: T });
    expect(whatHappenedRange({}, T)).toEqual({ from: T - 90 * MIN, to: T });
  });
  it('a range is capped at a day and must run forwards; bad times are refused', () => {
    expect(whatHappenedRange({ from: '2026-10-01T00:00:00Z', to: '2026-11-02T15:00:00Z' }, T)).toEqual({ from: T - 24 * 60 * MIN, to: T });
    expect(whatHappenedRange({ from: '2026-11-02T15:00:00Z', to: '2026-11-02T14:00:00Z' }, T)).toEqual({ error: expect.stringContaining('before') });
    expect(whatHappenedRange({ at: 'three pm' }, T)).toEqual({ error: expect.stringContaining('ISO') });
  });
});

describe('formatWhatHappened', () => {
  const rows = [
    { ts: T, kind: 'focus', app: 'Xcode', title: 'main.swift — yuri', detail: { doc: 'main.swift' } },
    { ts: T + 5 * MIN, kind: 'focus', app: 'Xcode', title: 'server.ts — yuri', detail: { doc: 'server.ts' } },
    { ts: T + 6 * MIN, kind: 'agent', summary: 'Claude Code hit an error: tests failed' },
    { ts: T + 20 * MIN, kind: 'focus', app: 'Safari', title: 'PR #12', detail: { doc: 'PR #12' } },
  ];

  it('collapses a stretch on one app and keeps agent/screen lines, in time order', () => {
    expect(formatWhatHappened(rows, { timeZone: 'UTC' })).toEqual([
      '15:00–15:20 · Xcode (main.swift, server.ts)',
      '15:06 · Claude Code hit an error: tests failed',
      '15:20 · Safari (PR #12)',
    ]);
  });

  it('a query keeps only matching rows (app, title, document, summary), case-insensitively', () => {
    expect(formatWhatHappened(rows, { timeZone: 'UTC', query: 'claude' })).toEqual(['15:06 · Claude Code hit an error: tests failed']);
    expect(formatWhatHappened(rows, { timeZone: 'UTC', query: 'SERVER.TS' })).toEqual(['15:05 · Xcode (server.ts)']);
  });

  it('says so when nothing was recorded, and stops at 60 lines', () => {
    expect(formatWhatHappened([], {})).toEqual(['Nothing was recorded then.']);
    const many = Array.from({ length: 80 }, (_, i) => ({ ts: T + i * MIN, kind: 'agent', summary: `line ${i}` }));
    const out = formatWhatHappened(many, { timeZone: 'UTC' });
    expect(out).toHaveLength(61);
    expect(out.at(-1)).toBe('… and 20 more.');
  });
});
