import { describe, expect, it } from 'vitest';
import type { Routine, RoutineRun } from '@yuri/memory-engine';
import { composeGreetingNote, composeNowSpeech, planGreetingDelivery, runLine } from './delivery';
import type { DeliverableRun } from './delivery';
import { zonedWallToEpoch } from './schedule';

const TZ = 'America/New_York';
const at = (d: number, hh: number, mm = 0) => zonedWallToEpoch({ y: 2026, m: 10, d, hh, mm }, TZ);

function routine(id: string, over: Partial<Routine> = {}): Routine {
  return {
    id, name: `Routine ${id}`, instruction: 'x', schedule: { type: 'daily', time: '09:00' },
    delivery: 'next_greeting', allowChanges: false, enabled: true, createdAt: 0, updatedAt: 0,
    anchorAt: 0, nextRunAt: null, lastRunId: null, ...over,
  } as Routine;
}
function run(id: string, routineId: string, scheduledFor: number, over: Partial<RoutineRun> = {}): RoutineRun {
  return {
    id, routineId, scheduledFor, late: false, startedAt: scheduledFor, finishedAt: scheduledFor + 60_000,
    status: 'ready', summary: 'all good', detailsMd: null, error: null, jobId: null,
    deliveredAt: null, deliveredVia: null, ...over,
  };
}
const d = (r: RoutineRun, rt: Routine): DeliverableRun => ({ run: r, routine: rt });

describe('planGreetingDelivery', () => {
  it('three days without speaking: only the newest daily result is spoken', () => {
    const rt = routine('a');
    const runs = [at(19, 9), at(20, 9), at(21, 9)].map((t, i) => run(`r${i}`, 'a', t));
    const plan = planGreetingDelivery(runs.map((r) => d(r, rt)), at(21, 12), TZ);
    expect(plan.speak.map((x) => x.run.id)).toEqual(['r2']);
    expect(plan.superseded.sort()).toEqual(['r0', 'r1']);
    expect(plan.stale).toEqual([]);
  });

  it("a result past its routine's next slot is stale", () => {
    const rt = routine('a');
    const plan = planGreetingDelivery([d(run('r', 'a', at(19, 9)), rt)], at(20, 9, 5), TZ);
    expect(plan.stale).toEqual(['r']);
    expect(plan.speak).toEqual([]);
    expect(composeGreetingNote(plan, TZ)).toBeNull();
  });

  it('combines several routines newest first, max three', () => {
    const items = [1, 2, 3, 4, 5].map((i) => d(run(`r${i}`, `x${i}`, at(19, 8, i)), routine(`x${i}`, { schedule: { type: 'every', minutes: 60 } as Routine['schedule'] })));
    const plan = planGreetingDelivery(items, at(19, 10), TZ);
    expect(plan.speak.map((x) => x.run.id)).toEqual(['r5', 'r4', 'r3']);
    expect(plan.more.map((x) => x.run.id)).toEqual(['r2', 'r1']);
    expect(composeGreetingNote(plan, TZ)).toContain('and 2 more on their dashboard');
  });

  it('a failed run is spoken with its reason', () => {
    const rt = routine('a');
    const f = run('f', 'a', at(19, 9), { status: 'failed', summary: null, error: 'the thinker returned nothing' });
    const note = composeGreetingNote(planGreetingDelivery([d(f, rt)], at(19, 10), TZ), TZ);
    expect(note).toContain("didn't finish: the thinker returned nothing");
  });

  it('a late once run says when it was due', () => {
    const rt = routine('o', { schedule: { type: 'once', at: '2026-10-19T16:00' } as Routine['schedule'] });
    const r = run('o1', 'o', at(19, 16), { late: true, finishedAt: at(19, 18) });
    const note = composeGreetingNote(planGreetingDelivery([d(r, rt)], at(19, 19), TZ), TZ);
    expect(note).toContain('(this was due at 16:00)');
  });

  it('single result uses the spec sentence', () => {
    const rt = routine('a');
    const note = composeGreetingNote(planGreetingDelivery([d(run('r', 'a', at(19, 9)), rt)], at(19, 10), TZ), TZ)!;
    expect(note).toBe(
      '[System] Before replying, tell the user this routine result in one or two sentences, then answer them: Routine a: all good. Full details are on their dashboard. If their message is a command, give this in one line first, then do the command. Do not repeat it later.',
    );
  });

  it('several results use the plural sentence', () => {
    const items = [1, 2].map((i) => d(run(`r${i}`, `x${i}`, at(19, 9, i)), routine(`x${i}`)));
    const note = composeGreetingNote(planGreetingDelivery(items, at(19, 10), TZ), TZ)!;
    expect(note).toContain('tell the user these routine results in one or two short sentences, newest first, then answer them: Routine x2: all good; Routine x1: all good. Full details');
    expect(note).not.toContain('more on their dashboard');
  });

  it('quiet routines are never candidates', () => {
    const rt = routine('q', { delivery: 'quiet' });
    const plan = planGreetingDelivery([d(run('r', 'q', at(19, 9)), rt)], at(19, 10), TZ);
    expect(plan).toEqual({ speak: [], more: [], superseded: [], stale: [] });
  });
});

describe('runLine / composeNowSpeech', () => {
  it('truncates long errors to 120 chars', () => {
    const f = run('f', 'a', at(19, 9), { status: 'failed', error: 'e'.repeat(300) });
    expect(runLine(d(f, routine('a')), TZ)).toBe(`Routine a didn't finish: ${'e'.repeat(120)}`);
  });
  it('now speech has the announcement shape', () => {
    expect(composeNowSpeech(d(run('r', 'a', at(19, 9)), routine('a')), TZ)).toBe(
      '[routine "Routine a" result] Routine a: all good\nTell the user this briefly in your own voice; full details are on their dashboard.',
    );
  });

  it('drops a trailing full stop so the combined note never reads ".."', () => {
    const line = runLine({ routine: { name: 'Brief', schedule: { type: 'daily', time: '09:00' } }, run: { status: 'ready', summary: 'All quiet today.', late: false, scheduledFor: 0 } } as any, 'UTC');
    expect(line).toBe('Brief: All quiet today');
  });
});
