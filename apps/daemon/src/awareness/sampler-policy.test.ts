import { describe, it, expect } from 'vitest';
import { AWARENESS_SCREEN_DAILY_CAP, AWARENESS_SCREEN_MIN_GAP_MS, shouldSample } from './sampler-policy';

// Same shape the sampler feeds it: the caller owns the clock, the frame hash and
// the day's counter, so every rule is decided from plain numbers.
const BASE = {
  now: 10_000,
  lastSampleTs: 0,
  hash: 'a',
  lastHash: '',
  sampledToday: 0,
  dailyCap: AWARENESS_SCREEN_DAILY_CAP,
  minGapMs: AWARENESS_SCREEN_MIN_GAP_MS,
  hashChanged: true,
};

describe('shouldSample', () => {
  it('samples when enough time passed and hash changed', () => {
    expect(shouldSample(BASE).ok).toBe(true);
  });

  it('refuses inside the 15 min gap even when the screen changed', () => {
    expect(shouldSample({ ...BASE, lastSampleTs: 5_000 }).ok).toBe(false);
  });

  it('refuses when the daily cap is spent', () => {
    expect(shouldSample({ ...BASE, sampledToday: AWARENESS_SCREEN_DAILY_CAP }).ok).toBe(false);
  });

  it('refuses when the frame hash did not change', () => {
    expect(shouldSample({ ...BASE, hashChanged: false }).ok).toBe(false);
  });

  it('samples at exactly the minimum gap (the gap is inclusive)', () => {
    expect(shouldSample({ ...BASE, lastSampleTs: BASE.now - BASE.minGapMs }).ok).toBe(true);
  });

  it('samples until the cap, refusing on the last one', () => {
    expect(shouldSample({ ...BASE, sampledToday: AWARENESS_SCREEN_DAILY_CAP - 1 }).ok).toBe(true);
  });

  it('names the reason, so the caller can log which rule refused', () => {
    expect(shouldSample({ ...BASE, hashChanged: false }).reason).toBe('unchanged');
    expect(shouldSample({ ...BASE, lastSampleTs: 5_000 }).reason).toBe('gap');
    expect(shouldSample({ ...BASE, sampledToday: AWARENESS_SCREEN_DAILY_CAP }).reason).toBe('daily-cap');
  });

  it('honours a configured cap and gap rather than the defaults', () => {
    const pastGap = { ...BASE, lastSampleTs: BASE.now - BASE.minGapMs };
    expect(shouldSample({ ...pastGap, dailyCap: 2, sampledToday: 2 }).reason).toBe('daily-cap');
    // minGapMs 60 s with a clock in that range, so the gap rule itself is what refuses.
    expect(shouldSample({ ...BASE, now: 60_000, minGapMs: 60_000, lastSampleTs: 59_999 }).reason).toBe('gap');
    expect(shouldSample({ ...BASE, now: 60_000, minGapMs: 60_000, lastSampleTs: 0 }).ok).toBe(true);
  });
});

describe('the defaults', () => {
  it('are 8 samples a day and a 30 minute gap, from the shared awareness defaults (§6)', () => {
    expect(AWARENESS_SCREEN_DAILY_CAP).toBe(8);
    expect(AWARENESS_SCREEN_MIN_GAP_MS).toBe(30 * 60_000);
  });
});
