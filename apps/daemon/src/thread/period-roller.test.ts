import { describe, expect, it, vi } from 'vitest';
import type { PeriodSummary } from '@yuri/memory-engine';
import type { DayInfo } from './periods';
import {
  PeriodRoller, cutAtSentence, ROLLUP_DAILY_CAP, ROLLUP_DAILY_ATTEMPTS, ROLLUP_FAIL_STREAK, WEEK_MAX_CHARS, MONTH_MAX_CHARS, type RollerDeps,
} from './period-roller';

describe('cutAtSentence', () => {
  it('leaves short text unchanged', () => {
    expect(cutAtSentence('Short. Text.', 50)).toBe('Short. Text.');
  });
  it('cuts at the last sentence boundary before the max', () => {
    expect(cutAtSentence('One thing. Two things! Three things? Four things here.', 40)).toBe('One thing. Two things! Three things?');
    expect(cutAtSentence('First part. Second part runs long', 20)).toBe('First part.');
  });
  it('hard-cuts and adds … when there is no boundary', () => {
    const out = cutAtSentence('a'.repeat(30), 10);
    expect(out).toBe(`${'a'.repeat(9)}…`);
    expect(out.length).toBeLessThanOrEqual(10);
  });
});

/** Every day of the ISO week Mon 2026-10-12 … Sun 2026-10-18, plus Oct 5–11 (2026-W41). */
const day = (d: string, summary = `summary of ${d}`, summarizedAt = 1): DayInfo => ({ day: d, hasDialogue: true, summary, summarizedAt });

function harness(o: { days?: DayInfo[]; existing?: PeriodSummary[]; today?: string; summarise?: RollerDeps['summarise'] } = {}) {
  let today = o.today ?? '2026-10-24';
  let now = 1_000_000;
  const store: PeriodSummary[] = [...(o.existing ?? [])];
  const put = vi.fn((p: PeriodSummary) => {
    const i = store.findIndex((x) => x.period === p.period);
    if (i >= 0) store[i] = p; else store.push(p);
  });
  const summarise = vi.fn(o.summarise ?? (async (_t: string, _m: number) => 'Rolled up.'));
  const record = vi.fn();
  const state = { ready: true, busy: false };
  const deps: RollerDeps = {
    now: () => now,
    today: () => today,
    days: () => o.days ?? [day('2026-10-14'), day('2026-10-15')],
    existing: () => [...store],
    put,
    summarise,
    thinkerReady: () => state.ready,
    brainBusy: () => state.busy,
    record,
  };
  return {
    roller: new PeriodRoller(deps), put, summarise, record, state, store,
    setToday: (d: string) => { today = d; },
    advance: (ms: number) => { now += ms; },
  };
}

describe('PeriodRoller', () => {
  it('tick does nothing while thinker not ready or brain busy', async () => {
    const h = harness();
    h.state.ready = false;
    await h.roller.tick();
    h.state.ready = true;
    h.state.busy = true;
    await h.roller.tick();
    expect(h.summarise).not.toHaveBeenCalled();
    expect(h.put).not.toHaveBeenCalled();
    expect(h.record).not.toHaveBeenCalled();
  });

  it('tick rolls the newest ready period once and stores it', async () => {
    const h = harness({
      days: [day('2026-10-07'), day('2026-10-14'), day('2026-10-15')],
      summarise: async () => 'Talked trips. Decided Goa. ' + 'x'.repeat(700),
    });
    await h.roller.tick();
    expect(h.summarise).toHaveBeenCalledTimes(1);
    const [text, max] = h.summarise.mock.calls[0];
    expect(max).toBe(WEEK_MAX_CHARS);
    expect(text).toBe('Oct 14: summary of 2026-10-14\nOct 15: summary of 2026-10-15');
    expect(h.put).toHaveBeenCalledTimes(1);
    expect(h.put.mock.calls[0][0]).toEqual({
      period: '2026-W42', kind: 'week', startDay: '2026-10-12', endDay: '2026-10-18',
      summary: 'Talked trips. Decided Goa.', dayCount: 2, createdAt: expect.any(Number), source: 'thinker',
    });
    const titles = h.record.mock.calls.map((c) => c[0]);
    expect(titles[0]).toMatchObject({ title: 'Summarising week 2026-W42', status: 'running' });
    expect(titles.at(-1)).toMatchObject({ title: 'Summarising week 2026-W42', status: 'ok', refId: titles[0].refId });
  });

  it('a month is rolled with the month length and title', async () => {
    const h = harness({ days: [day('2026-09-10'), day('2026-09-11')], today: '2026-10-24' });
    // 2026-W37 (Sep 7–13) ends before the month; newest first by end day: the month (Sep 30) first.
    await h.roller.tick();
    expect(h.summarise.mock.calls[0][1]).toBe(MONTH_MAX_CHARS);
    expect(h.record.mock.calls[0][0]).toMatchObject({ title: 'Summarising month 2026-09' });
    expect(h.put.mock.calls[0][0]).toMatchObject({ period: '2026-09', kind: 'month', dayCount: 2 });
  });

  it('daily cap of 3', async () => {
    // Four ended weeks (W39–W42) and September: five ready periods.
    const h = harness({ days: [day('2026-09-21'), day('2026-09-28'), day('2026-10-07'), day('2026-10-14')], today: '2026-10-24' });
    for (let i = 0; i < 6; i++) await h.roller.tick();
    expect(h.summarise).toHaveBeenCalledTimes(ROLLUP_DAILY_CAP);
    expect(h.put).toHaveBeenCalledTimes(ROLLUP_DAILY_CAP);
    // The fourth waits for the next day.
    h.setToday('2026-10-25');
    await h.roller.tick();
    expect(h.summarise).toHaveBeenCalledTimes(ROLLUP_DAILY_CAP + 1);
  });

  it('3 failures in a row stop roll-ups for the day; only the first failure is a failed (toasted) entry', async () => {
    const h = harness({
      days: [day('2026-10-07'), day('2026-10-14')],
      summarise: async (t) => { if (t.includes('Oct 14')) throw new Error('timeout'); return 'Week 41.'; },
    });
    for (let i = 0; i < ROLLUP_FAIL_STREAK + 2; i++) await h.roller.tick();
    // The newest (W42) is tried, and fails, three times in a row; then nothing more today.
    expect(h.summarise.mock.calls.map((c) => c[0])).toEqual(Array(ROLLUP_FAIL_STREAK).fill('Oct 14: summary of 2026-10-14'));
    expect(h.put).not.toHaveBeenCalled();
    const ends = h.record.mock.calls.map((c) => c[0]).filter((a) => a.status !== 'running');
    expect(ends.map((a) => a.status)).toEqual(['failed', 'info', 'info']);
    expect(ends[0]).toMatchObject({ title: 'Summarising week 2026-W42', detail: expect.stringContaining('timeout') });
    expect(ends.at(-1)!.detail).toContain('until tomorrow');
    // A new day resets the counts: W42 is tried again, and its failure toasts again.
    h.setToday('2026-10-25');
    await h.roller.tick();
    expect(h.summarise).toHaveBeenCalledTimes(ROLLUP_FAIL_STREAK + 1);
    expect(h.summarise.mock.calls.at(-1)![0]).toContain('Oct 14');
    expect(h.record.mock.calls.at(-1)![0]).toMatchObject({ status: 'failed' });
  });

  it('caps attempts per day, failures included', async () => {
    // Fail, fail, ok, repeating: never 3 in a row and never 3 saved within the ceiling.
    let n = 0;
    const h = harness({
      days: [day('2026-08-03'), day('2026-08-17'), day('2026-09-07'), day('2026-09-21'), day('2026-10-07'), day('2026-10-14')],
      summarise: async () => { n++; if (n % 3 === 0) return 'Done.'; throw new Error('flaky'); },
    });
    for (let i = 0; i < 20; i++) await h.roller.tick();
    expect(h.summarise).toHaveBeenCalledTimes(ROLLUP_DAILY_ATTEMPTS);
    expect(h.put).toHaveBeenCalledTimes(2);
    h.setToday('2026-10-25');
    await h.roller.tick();
    expect(h.summarise).toHaveBeenCalledTimes(ROLLUP_DAILY_ATTEMPTS + 1);
  });

  it('10 ready periods that always fail: at most 6 calls and exactly one failed entry a day, reset the next day', async () => {
    // Ten ended weeks in July–September (plus their months): far more than ten ready periods.
    const days = ['2026-07-01', '2026-07-08', '2026-07-15', '2026-07-22', '2026-07-29', '2026-08-05', '2026-08-12', '2026-08-19', '2026-08-26', '2026-09-02'].map((d) => day(d));
    const h = harness({ days, summarise: async () => { throw new Error('quota'); } });
    for (let i = 0; i < 30; i++) await h.roller.tick();
    expect(h.summarise.mock.calls.length).toBeLessThanOrEqual(ROLLUP_DAILY_ATTEMPTS);
    const failed = () => h.record.mock.calls.map((c) => c[0]).filter((a) => a.status === 'failed');
    expect(failed()).toHaveLength(1);
    const calls = h.summarise.mock.calls.length;
    h.setToday('2026-10-25');
    for (let i = 0; i < 30; i++) await h.roller.tick();
    expect(h.summarise.mock.calls.length).toBeGreaterThan(calls);
    expect(h.summarise.mock.calls.length - calls).toBeLessThanOrEqual(ROLLUP_DAILY_ATTEMPTS);
    expect(failed()).toHaveLength(2);
  });

  it('a success resets the failure count (in a row)', async () => {
    let n = 0;
    const h = harness({ summarise: async () => { n++; if (n === 3) return 'Done.'; throw new Error('boom'); } });
    await h.roller.tick();
    await h.roller.tick();
    await h.roller.tick();
    expect(h.put).toHaveBeenCalledTimes(1);
  });

  it('a stale week is re-rolled', async () => {
    const existing: PeriodSummary = {
      period: '2026-W42', kind: 'week', startDay: '2026-10-12', endDay: '2026-10-18',
      summary: 'old', dayCount: 2, createdAt: 500, source: 'thinker',
    };
    const fresh = harness({ days: [day('2026-10-14', 's', 100), day('2026-10-15', 's', 200)], existing: [existing] });
    await fresh.roller.tick();
    expect(fresh.summarise).not.toHaveBeenCalled(); // up to date
    const stale = harness({ days: [day('2026-10-14', 's', 100), day('2026-10-15', 'rewritten', 900)], existing: [existing] });
    await stale.roller.tick();
    expect(stale.put.mock.calls[0][0]).toMatchObject({ period: '2026-W42', summary: 'Rolled up.' });
  });

  it('runs one roll-up at a time', async () => {
    let release!: () => void;
    const h = harness({
      days: [day('2026-10-07'), day('2026-10-14')],
      summarise: () => new Promise<string>((r) => { release = () => r('Done.'); }),
    });
    const first = h.roller.tick();
    await h.roller.tick();
    expect(h.summarise).toHaveBeenCalledTimes(1);
    release();
    await first;
  });

  it('an empty answer after cutting is a failure, not a stored row', async () => {
    const h = harness({ summarise: async () => '   ' });
    await h.roller.tick();
    expect(h.put).not.toHaveBeenCalled();
    expect(h.record.mock.calls.at(-1)![0]).toMatchObject({ status: 'failed' });
  });
});
