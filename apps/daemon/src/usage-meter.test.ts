import { describe, it, expect } from 'vitest';
import { openDb, UsageStore } from '@yuri/memory-engine';
import { UsageMeter } from './usage-meter';

// 2026-06-27T20:00:00Z = 13:00 PDT → day 2026-06-27
const FIXED = Date.parse('2026-06-27T20:00:00Z');

function makeMeter() {
  const store = new UsageStore(openDb(':memory:'));
  return new UsageMeter({
    store,
    timeZone: 'America/Los_Angeles',
    limits: { 'gemini-2.5-flash': 20 },
    defaultLimit: 5,
    now: () => FIXED,
  });
}

describe('UsageMeter', () => {
  it('record returns an entry with the configured limit and role', () => {
    const m = makeMeter();
    const e = m.record('gemini', 'gemini-2.5-flash', { tokensIn: 40, tokensOut: 2 }, 'classifier');
    expect(e.requests).toBe(1);
    expect(e.tokensIn).toBe(40);
    expect(e.limit).toBe(20);
    expect(e.role).toBe('classifier');
  });

  it('falls back to the default limit for unknown models', () => {
    const m = makeMeter();
    expect(m.record('gemini', 'mystery-model').limit).toBe(5);
  });

  it('fires onChange with the updated entry', () => {
    const m = makeMeter();
    let got: any;
    m.onChange = (e) => { got = e; };
    m.record('gemini', 'gemini-2.5-flash');
    expect(got?.model).toBe('gemini-2.5-flash');
    expect(got?.requests).toBe(1);
  });

  it('accumulates repeated calls for the same model+day', () => {
    const m = makeMeter();
    m.record('gemini', 'gemini-2.5-flash');
    expect(m.record('gemini', 'gemini-2.5-flash').requests).toBe(2);
  });

  it('snapshot reports the day, timezone, and folds in cooldown + omniroute', () => {
    const m = makeMeter();
    m.record('gemini', 'gemini-2.5-flash', {}, 'classifier');
    const s = m.snapshot({ cooldownUntil: 123, omniroute: { reachable: true, accounts: [] } });
    expect(s.day).toBe('2026-06-27');
    expect(s.timeZone).toBe('America/Los_Angeles');
    expect(s.cooldownUntil).toBe(123);
    expect(s.models.find((x) => x.model === 'gemini-2.5-flash')?.requests).toBe(1);
    expect(s.omniroute?.reachable).toBe(true);
  });
});
