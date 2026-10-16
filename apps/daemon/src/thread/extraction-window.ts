// apps/daemon/src/thread/extraction-window.ts
//
// Memory extraction over the one continuous thread reads the messages after a
// persisted watermark, so a crash or a quit leaves a gap the next run catches up
// on instead of a conversation that is never summarized.

import { localDayKey, type StoredMessage } from '@yuri/memory-engine';
import type { ExtractionResult } from '../brain/extract-memory';

/**
 * Where the watermark moves after extracting `window`, or null to hold it.
 * Advances on a parsed reply and on an unparseable one (re-reading the same
 * window would fail the same way forever). Holds on an overload or quota, which
 * a later run retries, on any other failure, and on an empty window.
 */
export function nextWatermark(
  window: StoredMessage[],
  result: Pick<ExtractionResult, 'ok' | 'busy' | 'quota' | 'parseFailed'>,
): number | null {
  if (window.length === 0 || result.busy || result.quota) return null;
  if (!result.ok && !result.parseFailed) return null;
  return window[window.length - 1].ts;
}

/** The session_summaries row for a window, filed under the day it started; null when there is no summary. */
export function sessionSummaryRow(
  window: StoredMessage[],
  summary: string,
): { day: string; fromTs: number; toTs: number; summary: string } | null {
  const text = summary.trim();
  if (!text || window.length === 0) return null;
  const first = window[0];
  return { day: first.day ?? localDayKey(first.ts), fromTs: first.ts, toTs: window[window.length - 1].ts, summary: text };
}

/** Consecutive generic failures at one watermark before its window is skipped anyway. */
export const MAX_HOLDS = 3;

/** Generic (non-overload, non-quota) failures in a row at `watermark`, as kept in kv `memory_hold_count`. */
export interface HoldCount { watermark: number; count: number }

export function formatHoldCount(h: HoldCount): string {
  return `${h.watermark}:${h.count}`;
}

export function parseHoldCount(raw: string | undefined): HoldCount | undefined {
  const match = raw?.match(/^(\d+):(\d+)$/);
  return match ? { watermark: Number(match[1]), count: Number(match[2]) } : undefined;
}

/**
 * After a generic failure at `watermark`: hold, or — on the MAX_HOLDS-th in a row
 * at the same watermark — advance past the window anyway, so one window that
 * always errors cannot stall memory forever. `count` is what to store next.
 */
export function holdDecision(prev: HoldCount | undefined, watermark: number): { advance: boolean; count: number } {
  const count = (prev?.watermark === watermark ? prev.count : 0) + 1;
  return count >= MAX_HOLDS ? { advance: true, count: 0 } : { advance: false, count };
}

/**
 * A full window may cut through rows that share one ts — including rows past
 * its end, which it cannot see — and advancing to that ts would skip them (the
 * next read is `ts > watermark`). So drop every trailing row at the last ts and
 * let the next window start with all of them; unless every row shares the ts,
 * when dropping them would stall.
 */
export function trimTimestampTies(window: StoredMessage[], max: number): StoredMessage[] {
  if (window.length < max) return window;
  const lastTs = window[window.length - 1].ts;
  let i = window.length;
  while (i > 0 && window[i - 1].ts === lastTs) i--;
  return i === 0 ? window : window.slice(0, i);
}
