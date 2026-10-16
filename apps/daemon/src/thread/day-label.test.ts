import { describe, it, expect } from 'vitest';
import { dayLabel } from './day-label';

describe('dayLabel', () => {
  it('names the month and day of a day key', () => {
    expect(dayLabel('2026-10-14')).toBe('Oct 14');
    expect(dayLabel('2026-01-01')).toBe('Jan 1');
    expect(dayLabel('2026-12-31')).toBe('Dec 31');
  });

  it('never shifts across a time zone (the key is already local)', () => {
    // A UTC-midnight Date read in a western zone would say Feb 28.
    expect(dayLabel('2026-03-01')).toBe('Mar 1');
  });
});
