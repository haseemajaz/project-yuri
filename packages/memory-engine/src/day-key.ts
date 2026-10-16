const HOUR = 3_600_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function systemTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    // en-CA formats as YYYY-MM-DD, which is exactly the key we want.
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Local calendar day ('YYYY-MM-DD') of `ts`; defaults to the system time zone. */
export function localDayKey(ts: number, timeZone: string = systemTimeZone()): string {
  return formatterFor(timeZone).format(new Date(ts));
}

/** Calendar arithmetic on a day key. Goes through UTC dates so DST never shifts it. */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** First ms of local day `day`, found by bisection (no tz-offset tables needed). */
function dayStart(day: string, tz: string): number {
  // Local midnight is within ±14h of UTC midnight of the same date.
  // Invariant: key(lo) < day <= key(hi).
  let lo = Date.parse(`${day}T00:00:00Z`) - 14 * HOUR;
  let hi = lo + 28 * HOUR;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (localDayKey(mid, tz) >= day) hi = mid;
    else lo = mid;
  }
  return hi;
}

/** [startMs, endMs) of a local day; endMs is the next day's start (23h/25h at DST). */
export function localDayBounds(
  day: string,
  timeZone: string = systemTimeZone(),
): { startMs: number; endMs: number } {
  return { startMs: dayStart(day, timeZone), endMs: dayStart(addDays(day, 1), timeZone) };
}

export function msUntilNextLocalMidnight(now: number, timeZone: string = systemTimeZone()): number {
  return localDayBounds(localDayKey(now, timeZone), timeZone).endMs - now;
}
