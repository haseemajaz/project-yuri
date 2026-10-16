import { describe, it, expect } from 'vitest';
import type { DayStat } from '@yuri/memory-engine';
import { COMPACTION_DAILY_CAP, planCompaction, shouldApplyState, type CompactionPlanInput } from './compaction-plan';

const T = '2026-10-16', Y = '2026-10-15';
const st = (day: string, unarchived: number, chars = 0, rawRows = unarchived): DayStat =>
  ({ day, total: unarchived, unarchived, dialogueChars: chars, rawRows });
const input = (o: Partial<CompactionPlanInput>): CompactionPlanInput => ({
  today: T, stats: [], summaries: [], rawBudget: 40_000, callsUsedToday: 0, coolingDown: false, ...o,
});

describe('planCompaction', () => {
  it('compacts days older than yesterday that still have raw messages, oldest first', () => {
    const p = planCompaction(input({ stats: [st('2026-10-12', 4), st('2026-10-14', 2), st(Y, 3), st(T, 1)] }));
    expect(p.days).toEqual(['2026-10-12', '2026-10-14']); expect(p.newestCandidate).toBe('2026-10-14');
  });
  it('spends at most 5 calls a day across all reasons, newest days first', () => {
    const back = Array.from({ length: 9 }, (_, i) => st(`2026-10-0${i + 1}`, 3));
    expect(COMPACTION_DAILY_CAP).toBe(5);
    expect(planCompaction(input({ stats: back })).days).toEqual(['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09']);
    expect(planCompaction(input({ stats: back, callsUsedToday: 4 })).days).toEqual(['2026-10-09']);
    expect(planCompaction(input({ stats: back, callsUsedToday: 5 })).days).toEqual([]);
  });
  it('includes migrated days flagged for recompaction even though archived', () => {
    expect(planCompaction(input({ stats: [st('2026-10-10', 0)], summaries: [{ day: '2026-10-10', recompact: true }] })).days).toEqual(['2026-10-10']);
  });
  it('compacts yesterday early only when yesterday+today overflow the raw budget; never today', () => {
    expect(planCompaction(input({ stats: [st(Y, 3, 30_000), st(T, 3, 15_000)], rawBudget: 40_000 }))).toMatchObject({ days: [Y], earlyYesterday: true });
    expect(planCompaction(input({ stats: [st(Y, 3, 20_000), st(T, 3, 15_000)], rawBudget: 40_000 })).days).toEqual([]);
    expect(planCompaction(input({ stats: [st(T, 3, 90_000)], rawBudget: 40_000 })).days).toEqual([]);
  });
  it('skips everything while the text pool cools down on quota', () => {
    expect(planCompaction(input({ stats: [st('2026-10-12', 4)], coolingDown: true })).days).toEqual([]);
  });
  it('always archives a tool-only day (no dialogue, raw rows) without spending a call', () => {
    const toolOnly = st('2026-10-08', 0, 0, 6);
    const p = planCompaction(input({ stats: [toolOnly], callsUsedToday: 5 }));
    expect(p.days).toEqual(['2026-10-08']); expect(p.newestCandidate).toBeNull();
    expect(planCompaction(input({ stats: [toolOnly], coolingDown: true })).days).toEqual(['2026-10-08']);
  });
  it('does not charge tool-only days against the cap and keeps days ascending', () => {
    const back = Array.from({ length: 6 }, (_, i) => st(`2026-10-0${i + 1}`, 3));
    const p = planCompaction(input({ stats: [...back, st('2026-10-07', 0, 0, 2)] }));
    expect(p.days).toEqual(['2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07']);
    expect(p.newestCandidate).toBe('2026-10-06');
  });
  it('treats a flagged recompact day with no dialogue as a normal candidate, not free', () => {
    const p = planCompaction(input({ stats: [st('2026-10-10', 0, 0, 3)], summaries: [{ day: '2026-10-10', recompact: true }], callsUsedToday: 5 }));
    expect(p.days).toEqual([]); expect(p.newestCandidate).toBe('2026-10-10');
  });
});

describe('shouldApplyState', () => {
  it('rewrites state.md only for the newest candidate, and only if the note predates its end', () => {
    expect(shouldApplyState({ day: 'D', newestCandidate: 'D', stateUpdatedAt: 5, dayEndMs: 10 })).toBe(true);
    expect(shouldApplyState({ day: 'D', newestCandidate: 'D', stateUpdatedAt: 11, dayEndMs: 10 })).toBe(false); // hand-edited / newer
    expect(shouldApplyState({ day: 'C', newestCandidate: 'D', stateUpdatedAt: 5, dayEndMs: 10 })).toBe(false); // backlog day
    expect(shouldApplyState({ day: 'D', newestCandidate: 'D', dayEndMs: 10 })).toBe(true);
  });
});
