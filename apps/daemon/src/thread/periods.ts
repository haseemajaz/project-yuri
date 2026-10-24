import type { PeriodSummary } from '@yuri/memory-engine';

// Calendar math on 'YYYY-MM-DD' day keys, done on UTC dates so the machine's zone and DST never matter.

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function parse(day: string): Date {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
const key = (dt: Date): string => dt.toISOString().slice(0, 10);
const shift = (dt: Date, n: number): Date => new Date(dt.getTime() + n * 86_400_000);

/** ISO week (Monday–Sunday) containing `day`. The period year is the ISO week-year. */
export function isoWeekOf(day: string): { period: string; startDay: string; endDay: string } {
  const dt = parse(day);
  const dow = (dt.getUTCDay() + 6) % 7; // Mon=0
  const monday = shift(dt, -dow);
  const thursday = shift(monday, 3); // the Thursday decides the ISO year
  const year = thursday.getUTCFullYear();
  const jan1 = Date.UTC(year, 0, 1);
  const week = Math.floor((thursday.getTime() - jan1) / (7 * 86_400_000)) + 1;
  return { period: `${year}-W${String(week).padStart(2, '0')}`, startDay: key(monday), endDay: key(shift(monday, 6)) };
}

export function monthOf(day: string): { period: string; startDay: string; endDay: string } {
  const dt = parse(day);
  const y = dt.getUTCFullYear();
  const m = dt.getUTCMonth();
  return {
    period: `${y}-${String(m + 1).padStart(2, '0')}`,
    startDay: key(new Date(Date.UTC(y, m, 1))),
    endDay: key(new Date(Date.UTC(y, m + 1, 0))),
  };
}

export function periodLabel(p: { kind: 'week' | 'month'; startDay: string; endDay: string }): string {
  const s = parse(p.startDay);
  if (p.kind === 'month') return `${MONTHS[s.getUTCMonth()]} ${s.getUTCFullYear()}`;
  const e = parse(p.endDay);
  const mon = (dt: Date) => MONTHS[dt.getUTCMonth()].slice(0, 3);
  const end = s.getUTCMonth() === e.getUTCMonth() ? `${e.getUTCDate()}` : `${mon(e)} ${e.getUTCDate()}`;
  return `Week of ${mon(s)} ${s.getUTCDate()}–${end}`;
}

export interface DayInfo { day: string; hasDialogue: boolean; summary?: string; summarizedAt?: number }
export interface ReadyPeriod {
  period: string; kind: 'week' | 'month'; startDay: string; endDay: string;
  days: { day: string; summary: string }[]; reason: 'new' | 'stale';
}

/** Periods that have ended, whose every dialogue day is summarized, and that are new or out of date. Newest first. */
export function readyPeriods(days: DayInfo[], existing: PeriodSummary[], today: string): ReadyPeriod[] {
  const have = new Map(existing.map((e) => [e.period, e]));
  const groups = new Map<string, { kind: 'week' | 'month'; startDay: string; endDay: string; days: DayInfo[] }>();
  for (const info of days) {
    if (!info.hasDialogue) continue;
    for (const [kind, p] of [['week', isoWeekOf(info.day)], ['month', monthOf(info.day)]] as const) {
      let g = groups.get(p.period);
      if (!g) groups.set(p.period, (g = { kind, startDay: p.startDay, endDay: p.endDay, days: [] }));
      g.days.push(info);
    }
  }
  const out: ReadyPeriod[] = [];
  for (const [period, g] of groups) {
    if (g.endDay >= today) continue;
    if (g.days.some((x) => !x.summary || !x.summary.trim())) continue;
    const sorted = [...g.days].sort((a, b) => a.day.localeCompare(b.day));
    const prior = have.get(period);
    if (prior && !sorted.some((x) => (x.summarizedAt ?? 0) > prior.createdAt)) continue;
    out.push({
      period, kind: g.kind, startDay: g.startDay, endDay: g.endDay,
      days: sorted.map((x) => ({ day: x.day, summary: x.summary as string })),
      reason: prior ? 'stale' : 'new',
    });
  }
  return out.sort((a, b) => b.endDay.localeCompare(a.endDay) || b.startDay.localeCompare(a.startDay));
}
