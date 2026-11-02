import { describe, expect, it } from 'vitest';
import { DEFAULT_AWARENESS_CONFIG, DEFAULT_AWARENESS_SCREEN, parseAwareness } from './awareness';

describe('parseAwareness', () => {
  it('resolves every field from the defaults when the section is absent or junk', () => {
    expect(parseAwareness(undefined)).toEqual(DEFAULT_AWARENESS_CONFIG);
    expect(parseAwareness('nonsense')).toEqual(DEFAULT_AWARENESS_CONFIG);
    expect(parseAwareness([])).toEqual(DEFAULT_AWARENESS_CONFIG);
    expect(parseAwareness({ screen: 'nope', proactive: 7 })).toEqual(DEFAULT_AWARENESS_CONFIG);
  });

  it('keeps a valid section verbatim', () => {
    expect(parseAwareness({ enabled: false, screen: { minGapMin: 30, dailyCap: 10 }, proactive: { maxPerDay: 1, quietHours: '22:00-07:30' } }))
      .toEqual({ enabled: false, screen: { minGapMin: 30, dailyCap: 10 }, proactive: { maxPerDay: 1, quietHours: '22:00-07:30' } });
  });

  it('falls back per field, so one bad value never drops the rest of the section', () => {
    expect(parseAwareness({ screen: { minGapMin: 'x', dailyCap: 8 }, proactive: { maxPerDay: 0 } }))
      .toEqual({ ...DEFAULT_AWARENESS_CONFIG, screen: { minGapMin: DEFAULT_AWARENESS_SCREEN.minGapMin, dailyCap: 8 }, proactive: { maxPerDay: DEFAULT_AWARENESS_CONFIG.proactive.maxPerDay } });
  });

  it('drops a malformed quiet window rather than speaking during it', () => {
    expect(parseAwareness({ proactive: { quietHours: '25:00-7' } }).proactive).toEqual({ maxPerDay: 3 });
    expect(parseAwareness({ proactive: { quietHours: ' 22:00-07:30 ' } }).proactive.quietHours).toBe('22:00-07:30');
  });

  it('only turns awareness off for a real boolean', () => {
    expect(parseAwareness({ enabled: 'false' }).enabled).toBe(true);
    expect(parseAwareness({ enabled: false }).enabled).toBe(false);
  });

  it('ships the sampler\'s defaults: 15 min, 48 a day', () => {
    expect(DEFAULT_AWARENESS_SCREEN).toEqual({ minGapMin: 15, dailyCap: 48 });
  });
});
