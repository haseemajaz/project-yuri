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
    expect(parseAwareness({ enabled: false, screen: { enabled: true, minGapMin: 45, dailyCap: 4 }, proactive: { maxPerDay: 1, quietHours: '22:00-07:30' }, mutedApps: ['1Password'], detectors: { 'focus-churn': true } }))
      .toEqual({ enabled: false, urls: false, screen: { enabled: true, minGapMin: 45, dailyCap: 4 }, proactive: { maxPerDay: 1, quietHours: '22:00-07:30' }, mutedApps: ['1Password'], detectors: { 'focus-churn': true } });
  });

  it('screen sampling is OFF unless asked for, and capped at 8 a day, 30 min apart', () => {
    expect(DEFAULT_AWARENESS_SCREEN).toEqual({ enabled: false, minGapMin: 30, dailyCap: 8 });
    expect(parseAwareness({ screen: { enabled: 'yes' } }).screen.enabled).toBe(false);
  });

  it('muted apps keep only non-empty strings, trimmed; detectors only real booleans', () => {
    const a = parseAwareness({ mutedApps: [' Messages ', '', 3, null, 'Slack'], detectors: { 'long-stall': false, 'repeated-failure': 'off' } });
    expect(a.mutedApps).toEqual(['Messages', 'Slack']);
    expect(a.detectors).toEqual({ 'long-stall': false });
  });

  it('falls back per field, so one bad value never drops the rest of the section', () => {
    expect(parseAwareness({ screen: { minGapMin: 'x', dailyCap: 5 }, proactive: { maxPerDay: 0 } }))
      .toEqual({ ...DEFAULT_AWARENESS_CONFIG, screen: { ...DEFAULT_AWARENESS_SCREEN, dailyCap: 5 }, proactive: { maxPerDay: DEFAULT_AWARENESS_CONFIG.proactive.maxPerDay } });
  });

  it('drops a malformed quiet window rather than speaking during it', () => {
    expect(parseAwareness({ proactive: { quietHours: '25:00-7' } }).proactive).toEqual({ maxPerDay: 3 });
    expect(parseAwareness({ proactive: { quietHours: ' 22:00-07:30 ' } }).proactive.quietHours).toBe('22:00-07:30');
  });

  it('only turns awareness off for a real boolean', () => {
    expect(parseAwareness({ enabled: 'false' }).enabled).toBe(true);
    expect(parseAwareness({ enabled: false }).enabled).toBe(false);
  });
});

describe('awareness.urls', () => {
  it('browser addresses are opt-in: off by default, on only for a real true', () => {
    expect(DEFAULT_AWARENESS_CONFIG.urls).toBe(false);
    expect(parseAwareness({}).urls).toBe(false);
    expect(parseAwareness({ urls: 'yes' }).urls).toBe(false);
    expect(parseAwareness({ urls: true }).urls).toBe(true);
  });
});
