import { describe, it, expect } from 'vitest';
import type { RoutineSchedule, Weekday } from '@yuri/memory-engine';
import {
  MIN_EVERY_MINUTES, LATE_AFTER_MS, validateSchedule, nextRunAt, describeSchedule, describeNextRun,
  describeDelivery, dueAction, isStaleResult, localParts, zonedWallToEpoch, localDayKeyIn,
} from './schedule';

const IST = 'Asia/Kolkata';
const NY = 'America/New_York';
const at = (iso: string) => Date.parse(iso);
const daily = (time: string, days?: Weekday[]): RoutineSchedule =>
  (days ? { type: 'daily', time, days } : { type: 'daily', time });

describe('validateSchedule', () => {
  it('rejects every below 15 minutes and accepts 15', () => {
    expect(MIN_EVERY_MINUTES).toBe(15);
    const bad = validateSchedule({ type: 'every', minutes: 14 });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain('at least 15 minutes');
    expect(validateSchedule({ type: 'every', minutes: 15 })).toEqual({ ok: true, schedule: { type: 'every', minutes: 15 } });
  });
  it('rejects a time that is not HH:MM', () => {
    expect(validateSchedule({ type: 'daily', time: '9:00' }).ok).toBe(false);
    expect(validateSchedule({ type: 'daily', time: '24:00' }).ok).toBe(false);
  });
  it('rejects an empty days list', () => {
    expect(validateSchedule({ type: 'daily', time: '09:00', days: [] }).ok).toBe(false);
  });
  it('stores all seven days as no days', () => {
    const r = validateSchedule({ type: 'daily', time: '09:00', days: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] });
    expect(r).toEqual({ ok: true, schedule: { type: 'daily', time: '09:00' } });
  });
  it("normalises 'monday' to 'mon' and orders days", () => {
    expect(validateSchedule({ type: 'daily', time: '09:00', days: ['friday', 'monday'] }))
      .toEqual({ ok: true, schedule: { type: 'daily', time: '09:00', days: ['mon', 'fri'] } });
    expect(validateSchedule({ type: 'weekly', day: 'Friday', time: '18:00' }))
      .toEqual({ ok: true, schedule: { type: 'weekly', day: 'fri', time: '18:00' } });
  });
  it('rejects duplicate or unknown days', () => {
    expect(validateSchedule({ type: 'daily', time: '09:00', days: ['mon', 'mon'] }).ok).toBe(false);
    expect(validateSchedule({ type: 'weekly', day: 'funday', time: '09:00' }).ok).toBe(false);
  });
  it('rejects a once date that is not a real calendar date', () => {
    expect(validateSchedule({ type: 'once', at: '2026-02-30T10:00' }).ok).toBe(false);
    expect(validateSchedule({ type: 'once', at: '2026-02-28T10:00' }).ok).toBe(true);
  });
  it('rejects an unknown type or non-object', () => {
    expect(validateSchedule(null).ok).toBe(false);
    expect(validateSchedule({ type: 'hourly' }).ok).toBe(false);
    expect(validateSchedule({ type: 'every', minutes: 10081 }).ok).toBe(false);
    expect(validateSchedule({ type: 'every', minutes: 20.5 }).ok).toBe(false);
  });
});

describe('localParts / zonedWallToEpoch', () => {
  it('reads wall-clock parts in a given zone', () => {
    expect(localParts(at('2026-10-19T10:00:00+05:30'), IST)).toEqual({ y: 2026, m: 10, d: 19, hh: 10, mm: 0, weekday: 'mon' });
    expect(localDayKeyIn(at('2026-10-19T23:30:00Z'), IST)).toBe('2026-10-20');
  });
  it('round-trips a wall time', () => {
    expect(zonedWallToEpoch({ y: 2026, m: 10, d: 20, hh: 9, mm: 0 }, IST)).toBe(at('2026-10-20T09:00:00+05:30'));
  });
});

describe('nextRunAt — daily', () => {
  const s = daily('09:00');
  it('after 10:00 → tomorrow 09:00', () => {
    expect(nextRunAt(s, at('2026-10-19T10:00:00+05:30'), { tz: IST })).toBe(at('2026-10-20T09:00:00+05:30'));
  });
  it('after 08:59 → today 09:00', () => {
    expect(nextRunAt(s, at('2026-10-19T08:59:00+05:30'), { tz: IST })).toBe(at('2026-10-19T09:00:00+05:30'));
  });
  it('exactly at 09:00 → tomorrow (strictly after)', () => {
    expect(nextRunAt(s, at('2026-10-19T09:00:00+05:30'), { tz: IST })).toBe(at('2026-10-20T09:00:00+05:30'));
  });
});

describe('nextRunAt — weekdays', () => {
  it('after Friday 10:00 → Monday 09:00', () => {
    const s = daily('09:00', ['mon', 'tue', 'wed', 'thu', 'fri']);
    expect(nextRunAt(s, at('2026-10-23T10:00:00+05:30'), { tz: IST })).toBe(at('2026-10-26T09:00:00+05:30'));
  });
});

describe('nextRunAt — weekly', () => {
  it('after Friday 18:00 → next Friday 18:00', () => {
    const s: RoutineSchedule = { type: 'weekly', day: 'fri', time: '18:00' };
    expect(nextRunAt(s, at('2026-10-23T18:00:00+05:30'), { tz: IST })).toBe(at('2026-10-30T18:00:00+05:30'));
  });
});

describe('nextRunAt — every', () => {
  const A = at('2026-10-19T09:13:00+05:30');
  const s: RoutineSchedule = { type: 'every', minutes: 120 };
  it('after the anchor → anchor + 2h', () => {
    expect(nextRunAt(s, A, { tz: IST, anchor: A })).toBe(A + 2 * 3_600_000);
  });
  it('after anchor + 5h → anchor + 6h (missed slots collapse onto the grid)', () => {
    expect(nextRunAt(s, A + 5 * 3_600_000, { tz: IST, anchor: A })).toBe(A + 6 * 3_600_000);
  });
  it('throws without an anchor', () => {
    expect(() => nextRunAt(s, A, { tz: IST })).toThrow();
  });
});

describe('nextRunAt — once', () => {
  const s: RoutineSchedule = { type: 'once', at: '2026-10-20T16:00' };
  it('future → its instant', () => {
    expect(nextRunAt(s, at('2026-10-19T10:00:00+05:30'), { tz: IST })).toBe(at('2026-10-20T16:00:00+05:30'));
  });
  it('past → null', () => {
    expect(nextRunAt(s, at('2026-10-20T16:00:00+05:30'), { tz: IST })).toBeNull();
  });
});

describe('nextRunAt — DST (America/New_York)', () => {
  it('daily 09:00 stays 09:00 local across spring-forward', () => {
    expect(nextRunAt(daily('09:00'), at('2026-03-07T12:00:00-05:00'), { tz: NY })).toBe(at('2026-03-08T13:00:00Z'));
  });
  it('a 02:30 slot that does not exist fires at 03:30', () => {
    expect(nextRunAt(daily('02:30'), at('2026-03-08T00:00:00-05:00'), { tz: NY })).toBe(at('2026-03-08T07:30:00Z'));
  });
  it('an ambiguous 01:30 fires at its first occurrence', () => {
    expect(nextRunAt(daily('01:30'), at('2026-11-01T00:00:00-04:00'), { tz: NY })).toBe(at('2026-11-01T05:30:00Z'));
  });
  it('daily 09:00 stays 09:00 local across fall-back', () => {
    expect(nextRunAt(daily('09:00'), at('2026-10-31T12:00:00-04:00'), { tz: NY })).toBe(at('2026-11-01T14:00:00Z'));
  });
  it('every 60 counts elapsed time across spring-forward', () => {
    const A = at('2026-03-08T06:30:00Z'); // 01:30 EST, the next hour is 03:30 EDT
    expect(nextRunAt({ type: 'every', minutes: 60 }, A, { tz: NY, anchor: A })).toBe(A + 3_600_000);
  });
});

describe('nextRunAt — DST in zones east of UTC', () => {
  const cases: Array<[string, string, string, string, string]> = [
    // zone, time, searched from (UTC), expected (UTC), what
    ['Europe/Berlin', '02:30', '2026-03-28T23:30:00Z', '2026-03-29T01:30:00Z', 'gap → 03:30 CEST'],
    ['Europe/Berlin', '02:30', '2026-10-24T23:00:00Z', '2026-10-25T00:30:00Z', 'overlap → first 02:30 (CEST)'],
    ['Europe/Berlin', '09:00', '2026-03-28T12:00:00Z', '2026-03-29T07:00:00Z', '09:00 after spring-forward'],
    ['Europe/London', '01:30', '2026-03-29T00:00:00Z', '2026-03-29T01:30:00Z', 'gap → 02:30 BST'],
    ['Europe/London', '01:30', '2026-10-24T23:30:00Z', '2026-10-25T00:30:00Z', 'overlap → first 01:30 (BST)'],
    ['Europe/London', '09:00', '2026-10-24T12:00:00Z', '2026-10-25T09:00:00Z', '09:00 after fall-back'],
    ['Australia/Sydney', '02:30', '2026-10-03T14:00:00Z', '2026-10-03T16:30:00Z', 'gap → 03:30 AEDT'],
    ['Australia/Sydney', '02:30', '2026-04-04T14:00:00Z', '2026-04-04T15:30:00Z', 'overlap → first 02:30 (AEDT)'],
  ];
  it.each(cases)('%s daily %s from %s → %s (%s)', (tz, time, from, expected) => {
    expect(nextRunAt(daily(time), at(from), { tz })).toBe(at(expected));
  });
  it('a zone without DST is a plain offset', () => {
    expect(zonedWallToEpoch({ y: 2026, m: 3, d: 29, hh: 2, mm: 30 }, IST)).toBe(at('2026-03-29T02:30:00+05:30'));
    expect(zonedWallToEpoch({ y: 2026, m: 6, d: 1, hh: 0, mm: 0 }, 'UTC')).toBe(at('2026-06-01T00:00:00Z'));
  });
});

describe('describeSchedule', () => {
  it('words each schedule type', () => {
    expect(describeSchedule(daily('09:00'), IST)).toBe('Every day at 09:00');
    expect(describeSchedule(daily('09:00', ['mon', 'tue', 'wed', 'thu', 'fri']), IST)).toBe('Every weekday at 09:00');
    expect(describeSchedule(daily('10:00', ['sat', 'sun']), IST)).toBe('Every weekend at 10:00');
    expect(describeSchedule(daily('09:00', ['mon', 'wed', 'fri']), IST)).toBe('Every Mon, Wed and Fri at 09:00');
    expect(describeSchedule({ type: 'weekly', day: 'fri', time: '18:00' }, IST)).toBe('Every Friday at 18:00');
    expect(describeSchedule({ type: 'every', minutes: 15 }, IST)).toBe('Every 15 minutes');
    expect(describeSchedule({ type: 'every', minutes: 120 }, IST)).toBe('Every 2 hours');
    expect(describeSchedule({ type: 'every', minutes: 90 }, IST)).toBe('Every 90 minutes');
    expect(describeSchedule({ type: 'once', at: '2026-10-20T16:00' }, IST)).toBe('Once, on Tuesday 20 Oct at 16:00');
  });
});

describe('describeNextRun', () => {
  const now = at('2026-10-19T10:00:00+05:30'); // Monday
  it('same day → today', () => {
    expect(describeNextRun(at('2026-10-19T16:00:00+05:30'), now, IST)).toBe('today at 16:00');
  });
  it('next day → tomorrow with the date', () => {
    expect(describeNextRun(at('2026-10-20T09:00:00+05:30'), now, IST)).toBe('tomorrow, Tuesday 20 Oct at 09:00');
  });
  it('later → the date', () => {
    expect(describeNextRun(at('2026-10-23T18:00:00+05:30'), now, IST)).toBe('Friday 23 Oct at 18:00');
  });
});

describe('describeDelivery', () => {
  it('words each delivery', () => {
    expect(describeDelivery('next_greeting')).toBe('at your first hello');
    expect(describeDelivery('now')).toBe('right away');
    expect(describeDelivery('quiet')).toBe('quietly, on the dashboard');
  });
});

describe('dueAction', () => {
  const slot = at('2026-10-19T09:00:00+05:30');
  const r = (schedule: RoutineSchedule, next: number | null, enabled = true) => ({ schedule, nextRunAt: next, enabled });
  it('daily slot missed earlier today runs late', () => {
    expect(dueAction(r(daily('09:00'), slot), at('2026-10-19T11:00:00+05:30'), IST)).toEqual({ kind: 'run', scheduledFor: slot, late: true });
  });
  it("yesterday's missed daily slot is skipped", () => {
    expect(dueAction(r(daily('09:00'), slot), at('2026-10-20T08:00:00+05:30'), IST)).toEqual({ kind: 'skip', scheduledFor: slot });
  });
  it('once missed by 3 days still runs, late', () => {
    expect(dueAction(r({ type: 'once', at: '2026-10-19T09:00' }, slot), slot + 3 * 86_400_000, IST))
      .toEqual({ kind: 'run', scheduledFor: slot, late: true });
  });
  it('every missed by 5 slots runs once', () => {
    expect(dueAction(r({ type: 'every', minutes: 60 }, slot), slot + 5 * 3_600_000 + 60_000, IST))
      .toEqual({ kind: 'run', scheduledFor: slot, late: true });
  });
  it('disabled, unscheduled or not yet due → wait', () => {
    expect(dueAction(r(daily('09:00'), slot, false), slot + 60_000, IST)).toEqual({ kind: 'wait' });
    expect(dueAction(r(daily('09:00'), null), slot + 60_000, IST)).toEqual({ kind: 'wait' });
    expect(dueAction(r(daily('09:00'), slot), slot - 1, IST)).toEqual({ kind: 'wait' });
  });
  it('on time is not late', () => {
    expect(LATE_AFTER_MS).toBe(300_000);
    expect(dueAction(r(daily('09:00'), slot), slot + 10_000, IST)).toEqual({ kind: 'run', scheduledFor: slot, late: false });
  });
});

describe('isStaleResult', () => {
  const mon = at('2026-10-19T09:00:00+05:30');
  it("a daily result is fresh until that routine's next slot passes", () => {
    expect(isStaleResult(daily('09:00'), mon, at('2026-10-20T08:59:00+05:30'), { tz: IST })).toBe(false);
    expect(isStaleResult(daily('09:00'), mon, at('2026-10-20T09:01:00+05:30'), { tz: IST })).toBe(true);
  });
  it('once is never stale', () => {
    expect(isStaleResult({ type: 'once', at: '2026-10-19T09:00' }, mon, mon + 30 * 86_400_000, { tz: IST })).toBe(false);
  });
});
