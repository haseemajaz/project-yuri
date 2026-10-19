import { WEEKDAYS } from '@yuri/memory-engine';
import type { Routine, RoutineDelivery, RoutineSchedule, Weekday } from '@yuri/memory-engine';

/** Pure schedule math for routines. The zone is never stored: every computation reads the Mac's
 *  current zone unless a caller (tests) injects one, so travelling just moves the wall clock. */

export const MIN_EVERY_MINUTES = 15;
const MAX_EVERY_MINUTES = 7 * 24 * 60;
/** A run that starts this long after its slot says it is late. */
export const LATE_AFTER_MS = 5 * 60_000;

const MINUTE = 60_000;
const DAY_NAMES: Record<Weekday, string> = {
  mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday',
};
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const ONCE_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export interface LocalParts { y: number; m: number; d: number; hh: number; mm: number; weekday: Weekday }
type Wall = { y: number; m: number; d: number; hh: number; mm: number };

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Weekday of a calendar date, independent of any zone. */
function weekdayOf(y: number, m: number, d: number): Weekday {
  return WEEKDAYS[(new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7];
}

/** Calendar date `n` days after the given one (pure date arithmetic). */
function addDays(y: number, m: number, d: number, n: number): { y: number; m: number; d: number } {
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

export function localParts(ms: number, tz: string): LocalParts {
  const out: Record<string, number> = {};
  for (const p of formatterFor(tz).formatToParts(new Date(ms))) {
    if (p.type === 'year' || p.type === 'month' || p.type === 'day' || p.type === 'hour' || p.type === 'minute') {
      out[p.type] = Number(p.value);
    }
  }
  const y = out.year, m = out.month, d = out.day;
  return { y, m, d, hh: out.hour % 24, mm: out.minute, weekday: weekdayOf(y, m, d) };
}

/** The instant a local wall time happens in `tz`. A time inside a spring-forward gap lands after
 *  the gap (02:30 → 03:30, as JS `Date` does); one in a fall-back overlap takes its first occurrence.
 *  Offsets are sampled 14h either side so both sides of any transition near the date are seen,
 *  whatever the sign of the zone's offset. */
export function zonedWallToEpoch(p: Wall, tz: string): number {
  const { y, m, d, hh, mm } = p;
  const offset = (ms: number) => {
    const l = localParts(ms, tz);
    return Date.UTC(l.y, l.m - 1, l.d, l.hh, l.mm) - Math.floor(ms / MINUTE) * MINUTE;
  };
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const oA = offset(guess - 14 * 3_600_000);
  const oB = offset(guess + 14 * 3_600_000);
  const matches = [guess - oA, guess - oB].filter((t) => {
    const w = localParts(t, tz);
    return w.y === y && w.m === m && w.d === d && w.hh === hh && w.mm === mm;
  });
  if (matches.length) return Math.min(...matches);
  // The wall time doesn't exist: read it with the pre-gap (smaller) offset, which lands after the gap.
  return guess - Math.min(oA, oB);
}

const pad = (n: number) => String(n).padStart(2, '0');

export function localDayKeyIn(ms: number, tz: string): string {
  const p = localParts(ms, tz);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

function parseTime(time: string): { hh: number; mm: number } {
  const [hh, mm] = time.split(':').map(Number);
  return { hh, mm };
}

function parseOnce(at: string): Wall | null {
  const g = ONCE_RE.exec(at);
  if (!g) return null;
  const [y, m, d, hh, mm] = g.slice(1).map(Number);
  if (hh > 23 || mm > 59) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return { y, m, d, hh, mm };
}

/** 'mon', 'Mon', 'monday' → 'mon'; anything else → null. */
function normaliseDay(v: unknown): Weekday | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  const hit = WEEKDAYS.find((w) => s === w || s === DAY_NAMES[w].toLowerCase());
  return hit ?? null;
}

type Validation = { ok: true; schedule: RoutineSchedule } | { ok: false; error: string };

export function validateSchedule(raw: unknown): Validation {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'Schedule must be an object' };
  const r = raw as Record<string, unknown>;
  const badTime = (t: unknown) => typeof t !== 'string' || !TIME_RE.test(t);
  switch (r.type) {
    case 'once': {
      if (typeof r.at !== 'string' || !parseOnce(r.at)) {
        return { ok: false, error: 'Once needs a real local date and time as YYYY-MM-DDTHH:MM' };
      }
      return { ok: true, schedule: { type: 'once', at: r.at } };
    }
    case 'daily': {
      if (badTime(r.time)) return { ok: false, error: 'Time must be HH:MM (24-hour)' };
      const time = r.time as string;
      if (r.days === undefined) return { ok: true, schedule: { type: 'daily', time } };
      if (!Array.isArray(r.days) || r.days.length === 0) return { ok: false, error: 'Days must list at least one day' };
      const days = r.days.map(normaliseDay);
      if (days.some((d) => d === null)) return { ok: false, error: 'Days must be weekday names' };
      if (new Set(days).size !== days.length) return { ok: false, error: 'Days must not repeat' };
      const ordered = WEEKDAYS.filter((w) => days.includes(w));
      // Every day is the same as no filter — store it that way so the words read "Every day".
      if (ordered.length === WEEKDAYS.length) return { ok: true, schedule: { type: 'daily', time } };
      return { ok: true, schedule: { type: 'daily', time, days: ordered } };
    }
    case 'weekly': {
      const day = normaliseDay(r.day);
      if (!day) return { ok: false, error: 'Weekly needs a weekday' };
      if (badTime(r.time)) return { ok: false, error: 'Time must be HH:MM (24-hour)' };
      return { ok: true, schedule: { type: 'weekly', day, time: r.time as string } };
    }
    case 'every': {
      const n = r.minutes;
      if (typeof n !== 'number' || !Number.isInteger(n)) return { ok: false, error: 'Every needs a whole number of minutes' };
      if (n < MIN_EVERY_MINUTES) return { ok: false, error: `Every must be at least ${MIN_EVERY_MINUTES} minutes` };
      if (n > MAX_EVERY_MINUTES) return { ok: false, error: `Every must be at most ${MAX_EVERY_MINUTES} minutes (a week)` };
      return { ok: true, schedule: { type: 'every', minutes: n } };
    }
    default:
      return { ok: false, error: "Schedule type must be 'once', 'daily', 'weekly' or 'every'" };
  }
}

/** First fire time strictly after `after`, or null when there is none (a past `once`). */
export function nextRunAt(s: RoutineSchedule, after: number, opts: { tz?: string; anchor?: number } = {}): number | null {
  const tz = opts.tz ?? systemTimeZone();
  switch (s.type) {
    case 'once': {
      const w = parseOnce(s.at);
      if (!w) return null;
      const t = zonedWallToEpoch(w, tz);
      return t > after ? t : null;
    }
    case 'every': {
      if (opts.anchor === undefined) throw new Error('nextRunAt: an every schedule needs its anchor');
      // Elapsed time, not wall clock: DST never stretches or shrinks an interval.
      const interval = s.minutes * MINUTE;
      const k = Math.max(1, Math.floor((after - opts.anchor) / interval) + 1);
      return opts.anchor + k * interval;
    }
    case 'daily':
    case 'weekly': {
      const allowed: readonly Weekday[] = s.type === 'weekly' ? [s.day] : (s.days ?? WEEKDAYS);
      const { hh, mm } = parseTime(s.time);
      const start = localParts(after, tz);
      for (let i = 0; i <= 8; i++) {
        const day = addDays(start.y, start.m, start.d, i);
        if (!allowed.includes(weekdayOf(day.y, day.m, day.d))) continue;
        const t = zonedWallToEpoch({ ...day, hh, mm }, tz);
        if (t > after) return t;
      }
      return null;
    }
  }
}

function joinWords(items: string[]): string {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** "Tuesday 20 Oct" for a calendar date. */
function dateWords(y: number, m: number, d: number): string {
  return `${DAY_NAMES[weekdayOf(y, m, d)]} ${d} ${MONTHS[m - 1]}`;
}

/** "Tuesday 20 Oct" for an instant, in `tz`. */
export function formatLocalDate(ms: number, tz: string = systemTimeZone()): string {
  const p = localParts(ms, tz);
  return dateWords(p.y, p.m, p.d);
}

/** "16:00" for an instant, in `tz`. */
export function formatLocalTime(ms: number, tz: string = systemTimeZone()): string {
  const p = localParts(ms, tz);
  return `${pad(p.hh)}:${pad(p.mm)}`;
}

// `tz` is accepted for symmetry with the other helpers; every wording here is zone-free.
export function describeSchedule(s: RoutineSchedule, _tz: string = systemTimeZone()): string {
  switch (s.type) {
    case 'daily': {
      const days = s.days ?? WEEKDAYS;
      const key = days.join(',');
      if (days.length === WEEKDAYS.length) return `Every day at ${s.time}`;
      if (key === 'mon,tue,wed,thu,fri') return `Every weekday at ${s.time}`;
      if (key === 'sat,sun') return `Every weekend at ${s.time}`;
      return `Every ${joinWords(days.map((d) => DAY_NAMES[d].slice(0, 3)))} at ${s.time}`;
    }
    case 'weekly':
      return `Every ${DAY_NAMES[s.day]} at ${s.time}`;
    case 'every': {
      if (s.minutes === 60) return 'Every hour';
      if (s.minutes % 60 === 0) return `Every ${s.minutes / 60} hours`;
      return `Every ${s.minutes} minutes`;
    }
    case 'once': {
      const w = parseOnce(s.at);
      if (!w) return `Once, at ${s.at}`;
      return `Once, on ${dateWords(w.y, w.m, w.d)} at ${pad(w.hh)}:${pad(w.mm)}`;
    }
  }
}

export function describeNextRun(at: number, now: number, tz: string = systemTimeZone()): string {
  const time = formatLocalTime(at, tz);
  const a = localParts(at, tz);
  const n = localParts(now, tz);
  if (a.y === n.y && a.m === n.m && a.d === n.d) return `today at ${time}`;
  const t = addDays(n.y, n.m, n.d, 1);
  const date = dateWords(a.y, a.m, a.d);
  if (a.y === t.y && a.m === t.m && a.d === t.d) return `tomorrow, ${date} at ${time}`;
  return `${date} at ${time}`;
}

export function describeDelivery(d: RoutineDelivery): string {
  switch (d) {
    case 'next_greeting': return 'at your first hello';
    case 'now': return 'right away';
    case 'quiet': return 'quietly, on the dashboard';
  }
}

export type DueAction =
  | { kind: 'wait' }
  | { kind: 'run'; scheduledFor: number; late: boolean }
  | { kind: 'skip'; scheduledFor: number };

/** What to do with a routine at `now`. A missed `once` still fires and a missed `every` fires once;
 *  a missed daily/weekly slot catches up only while it is still the same local day. */
export function dueAction(r: Pick<Routine, 'schedule' | 'nextRunAt' | 'enabled'>, now: number, tz: string = systemTimeZone()): DueAction {
  const slot = r.nextRunAt;
  if (!r.enabled || slot == null || slot > now) return { kind: 'wait' };
  const late = now - slot > LATE_AFTER_MS;
  if (r.schedule.type === 'once' || r.schedule.type === 'every') return { kind: 'run', scheduledFor: slot, late };
  if (localDayKeyIn(slot, tz) === localDayKeyIn(now, tz)) return { kind: 'run', scheduledFor: slot, late };
  return { kind: 'skip', scheduledFor: slot };
}

/** A daily/weekly result is stale once that routine's next slot after it has passed — saying it
 *  then would report yesterday's news. `once` never is; `every` is handled by supersede. */
export function isStaleResult(s: RoutineSchedule, scheduledFor: number, now: number, opts: { tz?: string; anchor?: number } = {}): boolean {
  if (s.type !== 'daily' && s.type !== 'weekly') return false;
  const next = nextRunAt(s, scheduledFor, opts);
  return next !== null && next <= now;
}
