import { describe, expect, it } from 'vitest';
import { FakeBrain, pickScript, type FakeScript } from './fake-brain';
import { DECLINED_TEXT } from '../job-progress';
import type { StageEvent } from './brain';

const model = { model: '', effort: 'default' as const };
const brainWith = (scripts: FakeScript[]) => new FakeBrain(() => scripts);

describe('FakeBrain', () => {
  it('picks the first script whose match is in the task, case-insensitively', () => {
    const s: FakeScript[] = [{ match: 'review', steps: [] }, { match: 'build', steps: [] }];
    expect(pickScript(s, 'Please REVIEW this')?.match).toBe('review');
    expect(pickScript(s, 'nothing here')).toBeNull();
  });

  it('replays stages, books usage to the session and returns the answer', async () => {
    const b = brainWith([{ match: 'review', steps: [
      { stage: 'thinking', log: 'Reading files' }, { usage: { costUsd: 0.01, tokensIn: 100, tokensOut: 20 } }, { answer: 'Two issues.' },
    ] }]);
    const stages: StageEvent[] = [];
    let sid = '';
    const text = await b.runJob('review the diff', '/w', { model, onStage: (s) => stages.push(s), onSession: (id) => { sid = id; } });
    expect(text).toBe('Two issues.');
    expect(stages.map((s) => s.stage)).toEqual(['starting', 'thinking', 'done']);
    expect(stages[1]?.logLine).toBe('Reading files');
    expect(b.ownsSession(sid)).toBe(true);
    expect(b.takeUsage([sid])).toEqual({ costUsd: 0.01, tokensIn: 100, tokensOut: 20, tokensCache: 0 });
    expect(b.takeUsage([sid])).toBeNull();
  });

  it('raises a permission card, waits for the reply, and stops on reject', async () => {
    const b = brainWith([{ match: 'edit', steps: [{ permission: { kind: 'edit', target: 'src/a.ts' } }, { answer: 'Edited.' }] }]);
    const cards: string[] = [];
    b.onPermission = (p) => { cards.push(p.id); };
    const run = b.runJob('edit a file', '/w', { model });
    await new Promise((r) => setTimeout(r, 0));
    expect(cards).toHaveLength(1);
    expect(b.listPermissions()[0]?.target).toBe('src/a.ts');
    await b.replyPermission(cards[0]!, 'once');
    expect(await run).toBe('Edited.');

    const declined = b.runJob('edit again', '/w', { model });
    await new Promise((r) => setTimeout(r, 0));
    await b.replyPermission(cards[1]!, 'reject');
    expect(await declined).toBe(DECLINED_TEXT);
  });

  it('a hang ends at the time limit, or on cancel', async () => {
    const b = brainWith([{ match: 'slow', steps: [{ hang: true }] }]);
    await expect(b.runJob('slow job', '/w', { model, timeoutMs: 20 })).rejects.toThrow('timed out after 0 min');
    const ctrl = new AbortController();
    const run = b.runJob('slow job', '/w', { model, timeoutMs: 60_000, signal: ctrl.signal });
    ctrl.abort();
    await expect(run).rejects.toThrow('cancelled');
  });

  it('answers "OK (no script)" when nothing matches, and fails on a fail step', async () => {
    const b = brainWith([{ match: 'boom', steps: [{ fail: 'scripted failure' }] }]);
    expect(await b.runJob('anything', '/w', { model })).toBe('OK (no script)');
    await expect(b.runJob('boom', '/w', { model })).rejects.toThrow('scripted failure');
  });
});
