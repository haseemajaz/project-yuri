import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type DB } from './db';
import { UsageStore, usageDayKey } from './usage-store';

describe('usageDayKey', () => {
  it('uses the Pacific calendar date (Gemini quota resets midnight PT)', () => {
    // 2026-06-27T05:00:00Z = 22:00 PDT on 2026-06-26
    expect(usageDayKey(Date.parse('2026-06-27T05:00:00Z'), 'America/Los_Angeles')).toBe('2026-06-26');
    // 2026-06-27T08:00:00Z = 01:00 PDT on 2026-06-27 (after the boundary)
    expect(usageDayKey(Date.parse('2026-06-27T08:00:00Z'), 'America/Los_Angeles')).toBe('2026-06-27');
  });
});

describe('UsageStore', () => {
  let db: DB; let store: UsageStore;
  beforeEach(() => { db = openDb(':memory:'); store = new UsageStore(db); });

  it('first increment creates a row with one request', () => {
    const rec = store.increment('gemini', 'gemini-2.5-flash', '2026-06-27', { tokensIn: 40, tokensOut: 2, at: 1000 });
    expect(rec.requests).toBe(1);
    expect(rec.tokensIn).toBe(40);
    expect(rec.tokensOut).toBe(2);
    expect(rec.errors).toBe(0);
    expect(rec.lastUsedAt).toBe(1000);
  });

  it('accumulates requests and tokens across increments', () => {
    store.increment('gemini', 'gemini-2.5-flash', '2026-06-27', { tokensIn: 10, tokensOut: 5 });
    const rec = store.increment('gemini', 'gemini-2.5-flash', '2026-06-27', { tokensIn: 10, tokensOut: 5 });
    expect(rec.requests).toBe(2);
    expect(rec.tokensIn).toBe(20);
    expect(rec.tokensOut).toBe(10);
  });

  it('tracks errors separately and stamps lastErrorAt', () => {
    const rec = store.increment('gemini', 'gemini-2.5-flash-lite', '2026-06-27', { error: true, at: 2000 });
    expect(rec.requests).toBe(1);
    expect(rec.errors).toBe(1);
    expect(rec.lastErrorAt).toBe(2000);
  });

  it('keeps separate days and models in separate rows', () => {
    store.increment('gemini', 'gemini-2.5-flash', '2026-06-27');
    store.increment('gemini', 'gemini-2.5-flash', '2026-06-28');
    store.increment('omniroute', 'groq/llama-3.3-70b-versatile', '2026-06-27');
    expect(store.listByDay('2026-06-27')).toHaveLength(2);
    expect(store.listByDay('2026-06-28')).toHaveLength(1);
  });

  it('get returns undefined for an unknown row', () => {
    expect(store.get('gemini', 'nope', '2026-06-27')).toBeUndefined();
  });
});
