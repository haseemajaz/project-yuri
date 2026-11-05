import { describe, expect, it, vi } from 'vitest';
import { LessonStore, openDb } from '@yuri/memory-engine';
import { LessonConsolidator, nextTopWeeks, parseConsolidation, weekKey, type ConsolidatorDeps } from './consolidator';

const T = Date.UTC(2026, 10, 4, 12, 0); // a Wednesday, ISO week 2026-W45

describe('weekKey', () => {
  it('is the ISO week of the local day', () => {
    expect(weekKey(T, 'UTC')).toBe('2026-W45');
  });
});

describe('parseConsolidation', () => {
  const ids = new Set([1, 2, 3, 4]);
  it('reads merges from a fenced JSON reply, keeping only known ids, each id once', () => {
    const raw = 'Sure:\n```json\n{"merges":[{"into":1,"from":[2,99]},{"into":3,"from":[2,4]}],"playbook":null}\n```';
    expect(parseConsolidation(raw, ids)).toEqual({ merges: [{ into: 1, from: [2] }, { into: 3, from: [4] }] });
  });
  it('ignores a merge into itself and anything that is not the shape', () => {
    expect(parseConsolidation('{"merges":[{"into":1,"from":[1]},{"into":"x","from":[2]},7]}', ids)).toEqual({ merges: [] });
    expect(parseConsolidation('not json at all', ids)).toEqual({ merges: [] });
  });
  it('takes a playbook section only when one was asked for', () => {
    const raw = '{"merges":[],"playbook":{"section":"Deploys","content":"Use pnpm, then tag the release."}}';
    expect(parseConsolidation(raw, ids, true)).toEqual({ merges: [], playbook: { section: 'Deploys', content: 'Use pnpm, then tag the release.' } });
    expect(parseConsolidation(raw, ids, false)).toEqual({ merges: [] });
  });
});

describe('nextTopWeeks', () => {
  it('counts consecutive weekly runs a lesson was on top; anything else resets', () => {
    expect(nextTopWeeks({}, 5)).toEqual({ 5: 1 });
    expect(nextTopWeeks({ 5: 1 }, 5)).toEqual({ 5: 2 });
    expect(nextTopWeeks({ 5: 2 }, 7)).toEqual({ 7: 1 });
    expect(nextTopWeeks({ 5: 2 }, undefined)).toEqual({});
  });
});

function harness(over: Partial<ConsolidatorDeps> = {}) {
  const kv = new Map<string, string>();
  const lessons = new LessonStore(openDb(':memory:'));
  const records: Array<{ status: string; detail?: string }> = [];
  const prompts: string[] = [];
  const proposals: Array<{ section: string; content: string }> = [];
  const deps: ConsolidatorDeps = {
    now: () => T,
    timeZone: 'UTC',
    kv: { getKv: (k) => kv.get(k), setKv: (k, v) => { kv.set(k, v); } },
    lessons,
    judge: vi.fn(async (p: string) => { prompts.push(p); return '{"merges":[],"playbook":null}'; }),
    thinkerReady: () => true,
    brainBusy: () => false,
    proposeSection: async (section, content) => { proposals.push({ section, content }); return 'proposed'; },
    record: (a) => { records.push(a); },
    ...over,
  };
  return { c: new LessonConsolidator(deps), deps, kv, lessons, records, prompts, proposals };
}

describe('LessonConsolidator', () => {
  it('runs at most once a week, and only when ready and idle', async () => {
    const h = harness({ thinkerReady: () => false });
    h.lessons.record({ text: 'Use pnpm.', source: 'spoken', ts: T });
    h.lessons.record({ text: 'Deploy with pnpm.', source: 'spoken', ts: T });
    await h.c.tick();
    expect(h.deps.judge).not.toHaveBeenCalled();
    const ok = harness();
    ok.lessons.record({ text: 'Use pnpm.', source: 'spoken', ts: T });
    ok.lessons.record({ text: 'Deploy with pnpm.', source: 'spoken', ts: T });
    await ok.c.tick();
    await ok.c.tick();
    expect(ok.deps.judge).toHaveBeenCalledTimes(1);
    expect(ok.kv.get('lessons_consolidated_week')).toBe('2026-W45');
  });

  it('applies merges by superseding into the kept lesson; implicit lessons are never sent', async () => {
    const h = harness();
    const a = h.lessons.record({ text: 'Use pnpm.', source: 'spoken', ts: T });
    const b = h.lessons.record({ text: 'Deploy with pnpm.', source: 'spoken', ts: T });
    h.lessons.record({ text: 'Offering help when an agent keeps failing', source: 'implicit', ts: T });
    (h.deps.judge as any).mockImplementation(async (p: string) => { h.prompts.push(p); return JSON.stringify({ merges: [{ into: b, from: [a] }] }); });
    await h.c.tick();
    expect(h.prompts[0]).not.toContain('Offering help');
    expect(h.lessons.list('active').map((l) => l.id)).not.toContain(a);
    expect(h.lessons.list('superseded')[0]).toMatchObject({ id: a, supersededBy: b });
  });

  it('a failed call still counts as this week\'s run (no hourly retries) and says so once', async () => {
    const h = harness({ judge: vi.fn(async () => { throw new Error('timeout'); }) });
    h.lessons.record({ text: 'a', source: 'spoken', ts: T });
    h.lessons.record({ text: 'b', source: 'ui', ts: T });
    await h.c.tick();
    await h.c.tick();
    expect(h.deps.judge).toHaveBeenCalledTimes(1);
    expect(h.records.at(-1)).toMatchObject({ status: 'info' });
  });

  it('proposes a playbook section only for a lesson on top two weeks running, once', async () => {
    const h = harness();
    const top = h.lessons.record({ text: 'Deploy with pnpm, then tag.', source: 'spoken', ts: T });
    h.lessons.feedback(top, 'helpful');
    h.kv.set('lessons_top_weeks', JSON.stringify({ [top]: 1 }));
    (h.deps.judge as any).mockImplementation(async () => JSON.stringify({ merges: [], playbook: { section: 'Deploys', content: 'Deploy with pnpm, then tag.' } }));
    await h.c.tick();
    expect(h.proposals).toEqual([{ section: 'Deploys', content: 'Deploy with pnpm, then tag.' }]);
    expect(JSON.parse(h.kv.get('lessons_proposed') ?? '[]')).toEqual([top]);
  });

  it('with fewer than two lessons and nothing to propose, it spends no call', async () => {
    const h = harness();
    h.lessons.record({ text: 'only one', source: 'spoken', ts: T });
    await h.c.tick();
    expect(h.deps.judge).not.toHaveBeenCalled();
  });
});
