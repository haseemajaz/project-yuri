import { describe, it, expect } from 'vitest';
import type { StoredMessage } from '@yuri/memory-engine';
import { formatHoldCount, holdDecision, nextWatermark, parseHoldCount, sessionSummaryRow, trimTimestampTies } from './extraction-window';

const m = (ts: number, day?: string): StoredMessage => ({ id: `m${ts}`, conversationId: 'main', role: 'user', content: `t${ts}`, ts, day });

describe('nextWatermark', () => {
  it('advances to the last message read on success or an unparseable reply', () => {
    expect(nextWatermark([m(5), m(9)], { ok: true })).toBe(9);
    expect(nextWatermark([m(5), m(9)], { ok: false, parseFailed: true })).toBe(9); // unparseable → don't loop forever
  });
  it('holds the watermark on overload, quota, another failure, or an empty window', () => {
    expect(nextWatermark([m(5)], { ok: false, busy: true })).toBeNull();
    expect(nextWatermark([m(5)], { ok: false, quota: true })).toBeNull();
    expect(nextWatermark([m(5)], { ok: false })).toBeNull();
    expect(nextWatermark([], { ok: true })).toBeNull();
  });
});

describe('sessionSummaryRow', () => {
  it('files a session summary under the day the window started (midnight-spanning)', () => {
    expect(sessionSummaryRow([m(1, '2026-10-15'), m(2, '2026-10-16')], ' Talked graph. ')).toEqual({ day: '2026-10-15', fromTs: 1, toTs: 2, summary: 'Talked graph.' });
    expect(sessionSummaryRow([m(1, '2026-10-15')], '  ')).toBeNull();
  });
});

describe('holdDecision', () => {
  it('counts consecutive generic failures at the same watermark and advances on the third', () => {
    expect(holdDecision(undefined, 7)).toEqual({ advance: false, count: 1 });
    expect(holdDecision({ watermark: 7, count: 1 }, 7)).toEqual({ advance: false, count: 2 });
    expect(holdDecision({ watermark: 7, count: 2 }, 7)).toEqual({ advance: true, count: 0 });
  });
  it('restarts the count when the watermark is a different one', () => {
    expect(holdDecision({ watermark: 7, count: 2 }, 9)).toEqual({ advance: false, count: 1 });
  });
});

describe('trimTimestampTies', () => {
  it('leaves a window that is not full alone', () => {
    const w = [m(1), m(2), m(2)];
    expect(trimTimestampTies(w, 4)).toBe(w);
  });
  it('drops trailing rows that share the last ts from a full window', () => {
    expect(trimTimestampTies([m(1), m(2), m(3), m(3)], 4).map((x) => x.ts)).toEqual([1, 2]);
    // The unseen next row may share the last ts too, so even a lone last row goes back.
    expect(trimTimestampTies([m(1), m(2), m(3), m(4)], 4).map((x) => x.ts)).toEqual([1, 2, 3]);
  });
  it('keeps a full window whose rows all share one ts', () => {
    const w = [m(5), m(5), m(5)];
    expect(trimTimestampTies(w, 3)).toBe(w);
  });
});

describe('hold counter encoding', () => {
  it('round-trips through the kv string', () => {
    expect(parseHoldCount(formatHoldCount({ watermark: 12, count: 2 }))).toEqual({ watermark: 12, count: 2 });
    expect(parseHoldCount(undefined)).toBeUndefined();
    expect(parseHoldCount('junk')).toBeUndefined();
  });
});
