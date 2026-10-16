import { describe, it, expect } from 'vitest';
import { localDayKey, addDays, localDayBounds, msUntilNextLocalMidnight } from './day-key';

const NY = 'America/New_York';

describe('day keys', () => {
  it('keys by local date at the midnight edge', () => {
    expect(localDayKey(Date.UTC(2026, 9, 16, 3, 59, 59, 999), NY)).toBe('2026-10-15');
    expect(localDayKey(Date.UTC(2026, 9, 16, 4, 0), NY)).toBe('2026-10-16');
    expect(localDayKey(Date.UTC(2026, 9, 15, 18, 30), 'Asia/Kolkata')).toBe('2026-10-16');
  });

  it('adds calendar days across month/year ends', () => {
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    expect(addDays('2026-01-01', -1)).toBe('2025-12-31');
    expect(addDays('2026-03-08', 1)).toBe('2026-03-09');
  });

  it('has 23h and 25h days at DST changes', () => {
    const spring = localDayBounds('2026-03-08', NY);
    const fall = localDayBounds('2026-11-01', NY);
    expect(spring.endMs - spring.startMs).toBe(23 * 3_600_000);
    expect(fall.endMs - fall.startMs).toBe(25 * 3_600_000);
    expect(localDayKey(spring.startMs, NY)).toBe('2026-03-08');
    expect(localDayKey(spring.startMs - 1, NY)).toBe('2026-03-07');
  });

  it('counts down to the next local midnight, DST included', () => {
    expect(msUntilNextLocalMidnight(Date.UTC(2026, 9, 16, 3, 0), NY)).toBe(3_600_000);
    const sat = localDayBounds('2026-03-07', NY).startMs;
    expect(msUntilNextLocalMidnight(sat, NY)).toBe(24 * 3_600_000);
  });
});
