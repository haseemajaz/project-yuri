import { describe, it, expect } from 'vitest';
import { isoWeekOf, monthOf, periodLabel, readyPeriods, type DayInfo } from './periods';
import type { PeriodSummary } from '@yuri/memory-engine';

describe('isoWeekOf', () => {
  it('finds the Monday-Sunday week', () => {
    expect(isoWeekOf('2026-10-14')).toEqual({ period: '2026-W42', startDay: '2026-10-12', endDay: '2026-10-18' });
  });
  it('handles year ends', () => {
    expect(isoWeekOf('2027-01-01').period).toBe('2026-W53');
    expect(isoWeekOf('2026-12-28').period).toBe('2026-W53');
  });
});

describe('monthOf', () => {
  it('spans the calendar month', () => {
    expect(monthOf('2026-09-30')).toEqual({ period: '2026-09', startDay: '2026-09-01', endDay: '2026-09-30' });
  });
});

describe('periodLabel', () => {
  it('labels weeks and months', () => {
    expect(periodLabel({ kind: 'week', startDay: '2026-10-12', endDay: '2026-10-18' })).toBe('Week of Oct 12–18');
    expect(periodLabel({ kind: 'week', startDay: '2026-09-28', endDay: '2026-10-04' })).toBe('Week of Sep 28–Oct 4');
    expect(periodLabel({ kind: 'month', startDay: '2026-09-01', endDay: '2026-09-30' })).toBe('September 2026');
  });
});

const d = (day: string, extra: Partial<DayInfo> = {}): DayInfo =>
  ({ day, hasDialogue: true, summary: `sum ${day}`, summarizedAt: 100, ...extra });
const prior = (period: string, kind: 'week' | 'month', createdAt: number): PeriodSummary =>
  ({ period, kind, startDay: '', endDay: '', summary: 'x', dayCount: 1, createdAt, source: 'thinker' });

describe('readyPeriods', () => {
  it('a week is ready only after it ends', () => {
    const days = [d('2026-10-13'), d('2026-10-20')];
    const r = readyPeriods(days, [], '2026-10-21'); // Wed of W43
    expect(r.filter((x) => x.kind === 'week').map((x) => x.period)).toEqual(['2026-W42']);
    expect(r[0].days.map((x) => x.day)).toEqual(['2026-10-13']);
    expect(r[0].reason).toBe('new');
  });
  it('a dialogue day without a summary holds its week back', () => {
    const days = [d('2026-10-13'), d('2026-10-14', { summary: undefined }), d('2026-10-15', { summary: '' })];
    expect(readyPeriods(days, [], '2026-10-21').filter((x) => x.kind === 'week')).toEqual([]);
  });
  it('a week with no dialogue days yields nothing', () => {
    const days = [d('2026-10-13', { hasDialogue: false, summary: '' })];
    expect(readyPeriods(days, [], '2026-10-21')).toEqual([]);
  });
  it('a month is ready after it ends, from its day summaries', () => {
    const days = [d('2026-09-02'), d('2026-09-30')];
    const m = readyPeriods(days, [], '2026-10-01').filter((x) => x.kind === 'month');
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ period: '2026-09', startDay: '2026-09-01', endDay: '2026-09-30' });
    expect(m[0].days.map((x) => x.day)).toEqual(['2026-09-02', '2026-09-30']);
    expect(readyPeriods(days, [], '2026-09-30').filter((x) => x.kind === 'month')).toEqual([]);
  });
  it('a rewritten day summary makes its rolled week stale', () => {
    const days = [d('2026-10-13', { summarizedAt: 500 })];
    const r = readyPeriods(days, [prior('2026-W42', 'week', 200)], '2026-10-21');
    expect(r).toHaveLength(1);
    expect(r[0].reason).toBe('stale');
    expect(readyPeriods(days, [prior('2026-W42', 'week', 600)], '2026-10-21')).toEqual([]);
  });
  it('results are newest first', () => {
    const days = [d('2026-10-06'), d('2026-10-13')];
    const r = readyPeriods(days, [], '2026-10-21');
    expect(r.map((x) => x.period)).toEqual(['2026-W42', '2026-W41', '2026-10'].filter((p) => r.some((x) => x.period === p)));
    const ends = r.map((x) => x.endDay);
    expect(ends).toEqual([...ends].sort().reverse());
  });
});
