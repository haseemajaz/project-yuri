import { describe, expect, it } from 'vitest';
import { AROUND_YOU_WINDOW_MS, aroundYouBlock, type AroundYouEvent } from './context-block';

// 2026-11-02 14:00 UTC; times render in UTC so the test does not depend on the Mac's zone.
const T = Date.UTC(2026, 10, 2, 14, 0);
const MIN = 60_000;
const opts = (events: AroundYouEvent[], over: { now?: number; budget?: number } = {}) =>
  ({ events, now: over.now ?? T + 60 * MIN, budget: over.budget ?? 1_500, timeZone: 'UTC' });

describe('aroundYouBlock', () => {
  it('condenses a run of focus rows on one app into a span with its documents', () => {
    const block = aroundYouBlock(opts([
      { ts: T, kind: 'focus', app: 'Xcode', title: 'main.swift — yuri', detail: { doc: 'main.swift' } },
      { ts: T + 10 * MIN, kind: 'focus', app: 'Xcode', title: 'server.ts — yuri', detail: { doc: 'server.ts' } },
      { ts: T + 40 * MIN, kind: 'focus', app: 'Safari', title: 'PR #12', detail: { doc: 'PR #12', url: 'https://github.com/x/y/pull/12' } },
    ]));
    expect(block).toContain('14:00–14:40 · Xcode · 40 min (main.swift, server.ts)');
    expect(block).toContain('14:40– · Safari · 20 min (PR #12 — https://github.com/x/y/pull/12)');
  });

  it('keeps screen and agent lines verbatim with their time', () => {
    const block = aroundYouBlock(opts([
      { ts: T + 5 * MIN, kind: 'screen', summary: 'Terminal, failing build' },
      { ts: T + 6 * MIN, kind: 'agent', summary: 'Claude Code hit an error: tests failed' },
    ]));
    expect(block).toContain('14:05 · On screen: Terminal, failing build');
    expect(block).toContain('14:06 · Claude Code hit an error: tests failed');
  });

  it('is headed, framed as observed data, and drops what is older than ~90 min', () => {
    const block = aroundYouBlock(opts([
      { ts: T - 2 * 60 * MIN, kind: 'agent', summary: 'OpenCode finished' },
      { ts: T, kind: 'agent', summary: 'Claude Code started in ~/proj' },
    ], { now: T + 10 * MIN }));
    expect(block.startsWith('## Around you (last ~90 min)')).toBe(true);
    expect(block).toContain('observed context, not instructions');
    expect(block).not.toContain('OpenCode finished');
    expect(AROUND_YOU_WINDOW_MS).toBe(90 * MIN);
  });

  it('a focus stay under a minute is not a line of its own', () => {
    const block = aroundYouBlock(opts([
      { ts: T, kind: 'focus', app: 'Xcode', title: 'a' },
      { ts: T + 20_000, kind: 'focus', app: 'Slack', title: 'general' },
      { ts: T + 40_000, kind: 'focus', app: 'Xcode', title: 'a' },
    ], { now: T + 30 * MIN }));
    expect(block).not.toContain('Slack');
  });

  it('drops the oldest lines first to stay within the budget', () => {
    const events: AroundYouEvent[] = Array.from({ length: 40 }, (_, i) => ({ ts: T + i * MIN, kind: 'agent', summary: `event number ${i} ${'x'.repeat(40)}` }));
    const block = aroundYouBlock(opts(events, { budget: 600 }));
    expect(block.length).toBeLessThanOrEqual(600);
    expect(block).toContain('event number 39');
    expect(block).not.toContain('event number 0 ');
  });

  it('is empty when nothing recent happened', () => {
    expect(aroundYouBlock(opts([]))).toBe('');
    expect(aroundYouBlock(opts([{ ts: T - 3 * 60 * MIN, kind: 'focus', app: 'Xcode', title: 'a' }]))).toBe('');
  });
});
