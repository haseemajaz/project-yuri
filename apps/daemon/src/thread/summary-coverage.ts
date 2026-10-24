// apps/daemon/src/thread/summary-coverage.ts
//
// Which summary lines cover the older days in the CONVERSATION SO FAR block once week and month roll-ups
// exist. Walking newest first, every older day is covered at most once: day lines from the daily share,
// then week lines back to a month start and month lines beyond it from the rest, the switch point chosen to
// reach furthest back. A period line is used only where it is cheaper than the lines it replaces. Pure.

import type { PeriodSummary } from '@yuri/memory-engine';
import { SUMMARY_BUDGET_CHARS } from '../brain/conversation-budget';
import { dayLabel } from './day-label';
import { isoWeekOf, monthOf, periodLabel } from './periods';
import type { OlderDay } from './conversation-so-far';

// The three shares of SUMMARY_BUDGET_CHARS. The daily share caps the newest day lines; the weekly and
// monthly shares (with anything the daily one left) are spent together on the older weeks and months.
export const DAILY_SHARE = 2000, WEEKLY_SHARE = 2000, MONTHLY_SHARE = 4000;

/** The summary line an older day contributes, or null if it has none (then it may be a raw fallback). */
export function summaryLine(d: OlderDay): string | null {
  const day = d.summary?.trim();
  if (day) return `- ${dayLabel(d.day)}: ${day}`;
  const sessions = d.sessionSummaries.map((s) => s.trim()).filter(Boolean);
  return sessions.length ? `- ${dayLabel(d.day)} (not yet summarized): ${sessions.join(' ')}` : null;
}

/**
 * One line to show (or none, for a day with nothing to say) and the oldest day it accounts for. A period
 * line keeps the finer items it stands for, to fall back on when it does not fit.
 */
interface Item { line: string | null; cost: number; oldest: string; finer?: Item[] }

/** Where a walk has got to: `pos` indexes the newest day not yet accounted for, `bound` is the oldest one that is. */
interface Walk { pos: number; bound: string | null; pool: number; out: string[] }

/**
 * Oldest-first lines covering `olderDays` (ascending) with day, week and month lines.
 *
 * - A week or month line is used only where it costs less than the finer lines it replaces (the week's day
 *   lines; the month's week/day lines), and one that does not fit falls back to them. So with rows the
 *   block covers every day the day-only block would, and usually far more.
 * - Daily share: day lines, a week at a time. A week whose day lines do not all fit is left whole for its
 *   week line when that line is cheaper; otherwise it keeps day lines while they fit, and the rest of its
 *   days follow at week level. A week is never split between day lines and its own week line.
 * - The rest of the budget (weekly + monthly shares + anything unused) covers what is older: week lines
 *   (else day lines) back to some month start, then month lines (a month without a row falls back to its
 *   weeks, then its days). The month start is chosen to reach furthest back; on a tie, the most lines.
 *
 * Each day is covered at most once and the covered days are the newest ones. A week spanning a month end
 * is a week line only inside the week-level stretch; at the switch to month lines the newer month's part
 * of it is day lines, so the older month's line never repeats a day. A period is used only if it ends
 * before every day already accounted for and never past `yesterday` (else the newest older day): a week or
 * month that ended yesterday is the one line that may repeat a day shown word for word; today never is.
 */
export function coverageLines(
  olderDays: OlderDay[],
  periods: PeriodSummary[],
  budget = SUMMARY_BUDGET_CHARS,
  yesterday?: string,
): string[] {
  const days = [...olderDays].reverse(); // newest first
  if (!days.length) return [];
  const rows = new Map(periods.filter((p) => p.summary.trim()).map((p) => [p.period, p]));
  // The newest day a period may reach: yesterday (shown word for word too — the one overlap allowed, so the
  // week that ended yesterday is one line on a Monday), else the newest older day.
  const newest = yesterday && yesterday > days[0].day ? yesterday : days[0].day;

  const eligible = (p: PeriodSummary | undefined, b: string | null): p is PeriodSummary =>
    !!p && (b === null ? p.endDay <= newest : p.endDay < b);
  const row = (period: string, kind: 'week' | 'month', b: string | null) => {
    const p = rows.get(period);
    return eligible(p, b) && p.kind === kind ? p : undefined;
  };
  const dayItem = (d: OlderDay): Item => {
    const line = summaryLine(d);
    return { line, cost: line ? line.length + 1 : 0, oldest: d.day };
  };
  const sum = (items: Item[]) => items.reduce((n, it) => n + it.cost, 0);

  /** The period's line if it is cheaper than `finer`, the items it would replace; else those items. */
  function choose(p: PeriodSummary | undefined, finer: () => Item[]): Item[] {
    const f = finer();
    if (!p) return f;
    const line = `- ${periodLabel(p)}: ${p.summary.trim()}`;
    return line.length + 1 < sum(f) ? [{ line, cost: line.length + 1, oldest: p.startDay, finer: f }] : f;
  }

  /** The day items of the remaining days from index `i` back to `stopDay` (inclusive). */
  function dayItems(i: number, stopDay: string): Item[] {
    const out: Item[] = [];
    for (; i < days.length && days[i].day >= stopDay; i++) out.push(dayItem(days[i]));
    return out;
  }

  /**
   * The items covering the remaining days from `w.pos` back to `stopDay` (inclusive), newest first. With
   * `weeks`, a week with a row is one week line (if cheaper) unless it starts before `stopDay`. Building
   * stops once the items cost more than `cap`: nothing past that could be taken.
   */
  function plan(w: Walk, stopDay: string, weeks: boolean, cap = Infinity): Item[] {
    const items: Item[] = [];
    let b = w.bound;
    let cost = 0;
    for (let i = w.pos; i < days.length && days[i].day >= stopDay && cost <= cap; ) {
      const week = isoWeekOf(days[i].day);
      const wk = weeks ? row(week.period, 'week', b) : undefined;
      const got = wk && wk.startDay >= stopDay ? choose(wk, () => dayItems(i, wk.startDay)) : [dayItem(days[i])];
      for (const it of got) { items.push(it); cost += it.cost; b = it.oldest; }
      while (i < days.length && days[i].day >= b!) i++;
    }
    return items;
  }

  /** The month of `days[w.pos]`: its line if it has a cheaper one, else its week/day items. */
  function monthItems(w: Walk): Item[] {
    const month = monthOf(days[w.pos].day);
    return choose(row(month.period, 'month', w.bound), () => plan(w, month.startDay, true));
  }

  /** Takes items while they fit the pool (a period that does not fit gives way to its finer items); true if all did. */
  function take(w: Walk, items: Item[]): boolean {
    for (const it of items) {
      if (it.cost > w.pool) {
        if (it.finer) take(w, it.finer);
        return false;
      }
      w.pool -= it.cost;
      if (it.line) w.out.push(it.line);
      w.bound = it.oldest;
      while (w.pos < days.length && days[w.pos].day >= it.oldest) w.pos++;
    }
    return true;
  }

  // 1. Day lines, a week at a time, from the daily share.
  const daily = Math.round((budget * DAILY_SHARE) / SUMMARY_BUDGET_CHARS);
  let walk: Walk = { pos: 0, bound: null, pool: daily, out: [] };
  while (walk.pos < days.length) {
    const week = isoWeekOf(days[walk.pos].day);
    const items = dayItems(walk.pos, week.startDay);
    if (sum(items) <= walk.pool) { take(walk, items); continue; }
    // Left whole for its week line when that is cheaper; else as many day lines as fit.
    if (choose(row(week.period, 'week', walk.bound), () => items)[0]?.finer) break;
    take(walk, items);
    break;
  }
  walk.pool += budget - daily;

  // 2. Week lines back to a month start, then month lines: try each start, keep the one reaching furthest.
  if (walk.pos < days.length) {
    const starts: string[] = [days[walk.pos].day + '~']; // sorts after the day: no week stretch
    for (let i = walk.pos; i < days.length; i++) {
      const m = monthOf(days[i].day).startDay;
      if (starts[starts.length - 1] !== m) starts.push(m);
    }
    let best: Walk | null = null;
    const consider = (w: Walk) => {
      if (!best || w.pos > best.pos || (w.pos === best.pos && w.out.length > best.out.length)) best = w;
    };
    // Week level all the way back.
    const all: Walk = { ...walk, out: [...walk.out] };
    take(all, plan(all, '', true, all.pool));
    consider(all);
    for (const start of starts) {
      const w: Walk = { ...walk, out: [...walk.out] };
      const reached = take(w, plan(w, start, true, w.pool));
      if (reached) while (w.pos < days.length && take(w, monthItems(w)));
      consider(w);
      // No early stop when a start is not reached: an older one can still be (a week straddling the
      // newer start is day lines there, but one week line for the older). plan()'s cap bounds the cost.
    }
    walk = best!;
  }

  // One huge newest line must not leave the block empty: cut it to fit, as the day-only block does.
  if (!walk.out.length && walk.pos < days.length) {
    const line = dayItem(days[walk.pos]).line;
    if (line && budget >= 3) walk.out.push(`${line.slice(0, budget - 2)}…`);
  }
  return walk.out.reverse();
}
