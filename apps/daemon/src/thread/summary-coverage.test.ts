import { describe, it, expect } from 'vitest';
import { addDays, type PeriodSummary } from '@yuri/memory-engine';
import { coverageLines, DAILY_SHARE, MONTHLY_SHARE, WEEKLY_SHARE } from './summary-coverage';
import { SUMMARY_BUDGET_CHARS } from '../brain/conversation-budget';
import { isoWeekOf, monthOf, periodLabel } from './periods';
import { dayLabel } from './day-label';
import type { OlderDay } from './conversation-so-far';
import { MONTH_MAX_CHARS, WEEK_MAX_CHARS } from './period-roller';

const od = (day: string, summary?: string): OlderDay => ({ day, summary, sessionSummaries: [], messages: [] });
/** Consecutive days ending on `last`, ascending. */
const daysEnding = (last: string, n: number) => Array.from({ length: n }, (_, i) => addDays(last, i - n + 1));
const row = (kind: 'week' | 'month', p: { period: string; startDay: string; endDay: string }, summary: string): PeriodSummary => ({
  ...p, kind, summary, dayCount: 7, createdAt: 1, source: 'thinker',
});
const weekRow = (day: string, summary = `week ${isoWeekOf(day).period}`) => row('week', isoWeekOf(day), summary);
const monthRow = (day: string, summary = `month ${monthOf(day).period}`) => row('month', monthOf(day), summary);
/** Rows for every ended week and month touching `days` (ended = before `today`), oldest first. */
function allRows(days: OlderDay[], today: string, week: string, month: string): PeriodSummary[] {
  const out = new Map<string, PeriodSummary>();
  for (const d of days) for (const p of [weekRow(d.day, week), monthRow(d.day, month)]) if (p.endDay < today) out.set(p.period, p);
  return [...out.values()].sort((a, b) => a.startDay.localeCompare(b.startDay));
}

/** How many lines cover each older day: a day line covers its day, a period line every day in its range. */
function coverage(lines: string[], days: OlderDay[], periods: PeriodSummary[]): Map<string, number> {
  const count = new Map<string, number>();
  const bump = (d: string) => count.set(d, (count.get(d) ?? 0) + 1);
  for (const line of lines) {
    const p = periods.find((x) => line === `- ${periodLabel(x)}: ${x.summary}`);
    if (p) { for (const d of days) if (d.day >= p.startDay && d.day <= p.endDay) bump(d.day); continue; }
    const d = days.find((x) => line === `- ${dayLabel(x.day)}: ${x.summary}`);
    if (!d) throw new Error(`unknown line ${line.slice(0, 40)}`);
    bump(d.day);
  }
  return count;
}
/** Each covered day once, and the covered days are the newest ones, with no hole in the middle. */
function expectCoveredOnceNewestFirst(lines: string[], days: OlderDay[], periods: PeriodSummary[]) {
  const count = coverage(lines, days, periods);
  for (const [, n] of count) expect(n).toBe(1);
  const newestFirst = [...days].reverse().map((d) => count.has(d.day));
  const firstGap = newestFirst.indexOf(false);
  if (firstGap >= 0) expect(newestFirst.slice(firstGap).some(Boolean)).toBe(false);
}

describe('coverageLines', () => {
  it('splits the one summary budget into shares', () => {
    expect(DAILY_SHARE + WEEKLY_SHARE + MONTHLY_SHARE).toBe(SUMMARY_BUDGET_CHARS);
  });

  it('labels week and month lines', () => {
    const days = [od('2026-09-10', 'y'.repeat(5000)), od('2026-10-07', 'seven '.repeat(10).trim()), od('2026-10-14', 'x'.repeat(500)), od('2026-10-20', 'a'.repeat(1900)), od('2026-10-21', 'b'.repeat(1900))];
    const periods = [monthRow('2026-09-10', 'SEPT'), weekRow('2026-10-07', 'W41'), weekRow('2026-10-14', 'W42')];
    const lines = coverageLines(days, periods);
    expect(lines).toEqual([`- September 2026: SEPT`, '- Week of Oct 5–11: W41', '- Week of Oct 12–18: W42', `- Oct 20: ${'a'.repeat(1900)}`, `- Oct 21: ${'b'.repeat(1900)}`]);
  });

  it('shows each day once when a week spans a month end', () => {
    // Sep 28–Oct 4 straddles the month end; every week and both months have rows.
    const days = daysEnding('2026-10-21', 80).map((d) => od(d, `d${d}${'.'.repeat(60)}`));
    const periods = allRows(days, '2026-10-23', 'w'.repeat(100), 'm'.repeat(150));
    for (let budget = 100; budget <= 8000; budget += 97) {
      const lines = coverageLines(days, periods, budget);
      expectCoveredOnceNewestFirst(lines, days, periods);
      expect(lines.join('\n').length).toBeLessThanOrEqual(budget);
    }
  });

  /** 200 days of 670-char day summaries ending two days before `today`, every ended week and month rolled up at its length target. */
  function history(today: string) {
    const days = daysEnding(addDays(today, -2), 200).map((d) => od(d, `${d} ${'s'.repeat(659)}`));
    return { days, periods: allRows(days, today, 'w'.repeat(WEEK_MAX_CHARS), 'm'.repeat(MONTH_MAX_CHARS)) };
  }
  const monthsBefore = (day: string, n: number) => {
    const [y, m, d] = day.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1 - n, d));
    return t.toISOString().slice(0, 10);
  };

  it('reaches at least six full months back within 8,000 chars: days, then weeks, then months', () => {
    const today = '2026-11-05';
    const { days, periods } = history(today);
    const lines = coverageLines(days, periods, SUMMARY_BUDGET_CHARS, addDays(today, -1));
    expect(lines.join('\n').length).toBeLessThanOrEqual(SUMMARY_BUDGET_CHARS);
    expectCoveredOnceNewestFirst(lines, days, periods);
    const kinds = lines.map((l) => (l.includes('sss') ? 'day' : l.startsWith('- Week of') ? 'week' : 'month'));
    // Oldest first: month lines, then the newer days at week or day level; the newest are day lines.
    const firstNonMonth = kinds.findIndex((k) => k !== 'month');
    expect(firstNonMonth).toBeGreaterThan(0);
    expect(kinds.slice(firstNonMonth)).not.toContain('month');
    expect(kinds[kinds.length - 1]).toBe('day');
    const oldest = periods.find((p) => p.kind === 'month' && lines[0] === `- ${periodLabel(p)}: ${p.summary}`)!;
    expect(oldest.startDay <= monthsBefore(today, 6)).toBe(true); // April 2026
  });

  it('at the worst point of the week still covers each day once, within budget, ~2.3 months back', () => {
    // Today Sun Oct 25: the current week (Oct 19–23) has not ended, so it has no row and its five days are
    // day lines (~3,400 chars). Across Sep 30–Dec 8 as today this is the minimum reach (69 days).
    const today = '2026-10-25';
    const { days, periods } = history(today);
    const lines = coverageLines(days, periods, SUMMARY_BUDGET_CHARS, addDays(today, -1));
    expect(lines.join('\n').length).toBeLessThanOrEqual(SUMMARY_BUDGET_CHARS);
    expectCoveredOnceNewestFirst(lines, days, periods);
    const count = coverage(lines, days, periods);
    const oldestCovered = days.find((d) => count.has(d.day))!.day;
    expect(oldestCovered <= addDays(today, -69)).toBe(true);
  });

  it('tries an older month start even when a newer one cannot be reached', () => {
    // One 300-char day a week for a year, every ended week and month rolled up, and one huge day (Oct 1) in
    // the week that straddles Sep/Oct. The stretch to the Oct 1 start must show Oct 1 as a day line (its week
    // starts in September) and cannot fit it; the Sep 1 start covers it with that week's line, then months.
    const today = '2026-10-24';
    const days: OlderDay[] = [];
    for (let d = '2025-10-01'; d <= '2026-10-14'; d = addDays(d, 7)) days.push(od(d, `${d} ${'s'.repeat(300)}`));
    days.push(od('2026-10-01', `2026-10-01 ${'b'.repeat(8000)}`));
    days.sort((a, b) => a.day.localeCompare(b.day));
    const periods = allRows(days, today, 'w'.repeat(WEEK_MAX_CHARS), 'm'.repeat(MONTH_MAX_CHARS));
    const lines = coverageLines(days, periods, SUMMARY_BUDGET_CHARS, addDays(today, -1));
    expect(lines.join('\n').length).toBeLessThanOrEqual(SUMMARY_BUDGET_CHARS);
    expectCoveredOnceNewestFirst(lines, days, periods);
    const count = coverage(lines, days, periods);
    // Week level all the way back (the best start before) reached only May 6; months reach a year back.
    expect(days.find((d) => count.has(d.day))!.day <= '2025-11-05').toBe(true);
    expect(lines).toContain('- Week of Sep 28–Oct 4: ' + 'w'.repeat(WEEK_MAX_CHARS));
  });

  it('falls back to day lines from the weekly share when a week has no row', () => {
    const days = daysEnding('2026-10-21', 21).map((d) => od(d, `day ${d}`));
    // Oct 12–18 has no row; the week before has one.
    const periods = [weekRow('2026-10-07', 'W41')];
    const lines = coverageLines(days, periods, 400);
    expect(lines).toContain('- Oct 12: day 2026-10-12');
    expect(lines).toContain('- Week of Oct 5–11: W41');
    expect(lines.indexOf('- Week of Oct 5–11: W41')).toBeLessThan(lines.indexOf('- Oct 12: day 2026-10-12'));
    expectCoveredOnceNewestFirst(lines, days, periods);
  });

  it('spends what the daily share leaves on an older week line bigger than the weekly share', () => {
    const days = [...daysEnding('2026-10-11', 7).map((d) => od(d, 'x'.repeat(700))), od('2026-10-20', 'a'), od('2026-10-21', 'b')];
    const big = 'w'.repeat(WEEKLY_SHARE + 500);
    const lines = coverageLines(days, [weekRow('2026-10-07', big)]);
    expect(lines).toEqual([`- Week of Oct 5–11: ${big}`, '- Oct 20: a', '- Oct 21: b']);
  });

  it('never uses a period that reaches past yesterday (or the newest older day without one)', () => {
    // Older days end Wed Oct 21 with no summaries; yesterday is Thu Oct 22 and the week runs to Sun Oct 25.
    const days = daysEnding('2026-10-21', 3).map((d) => od(d));
    expect(coverageLines(days, [weekRow('2026-10-21', 'CURRENT')])).toEqual([]);
    expect(coverageLines(days, [weekRow('2026-10-21', 'CURRENT')], SUMMARY_BUDGET_CHARS, '2026-10-22')).toEqual([]);
  });

  it('on a Monday, shows the week that ended yesterday as one week line', () => {
    // Today Mon Oct 26; yesterday Sun Oct 25 is shown word for word; Oct 19–24 are older days.
    const today = '2026-10-26';
    const { days, periods } = history(today);
    const lines = coverageLines(days, periods, SUMMARY_BUDGET_CHARS, addDays(today, -1));
    expect(lines[lines.length - 1]).toBe(`- Week of Oct 19–25: ${'w'.repeat(WEEK_MAX_CHARS)}`);
    expect(lines.some((l) => /^- Oct (19|2[0-4]): /.test(l))).toBe(false);
    expectCoveredOnceNewestFirst(lines, days, periods);
    // Without yesterday the same week cannot be used: it would reach past the newest older day.
    expect(coverageLines(days, periods)).not.toContain(`- Week of Oct 19–25: ${'w'.repeat(WEEK_MAX_CHARS)}`);
  });
});
