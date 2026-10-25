import { describe, it, expect, vi, afterEach } from 'vitest';
import type { BrainRun } from './runs';
import { RunQuestions, QUESTION_TIMEOUT_MS } from './run-questions';
import { formToQuestionRequest, type YuriForm } from './forms';

afterEach(() => { vi.useRealTimers(); });

const run = (o: Partial<BrainRun> = {}): BrainRun => ({
  id: 'r1', agent: 'claude', sessionId: 'sess-1', kind: 'job', cwd: '/proj', title: 'T', workers: [],
  token: 'tok-1', state: 'running', startedAt: 0, ...o,
});

function setup() {
  const q = new RunQuestions();
  const forms: YuriForm[] = [];
  const resolved: string[] = [];
  q.onForm = (f) => forms.push(f);
  q.onResolved = (id) => resolved.push(id);
  return { q, forms, resolved };
}

describe('RunQuestions', () => {
  it('a question with options becomes one choice field, card id yuri-form-cq_…', () => {
    const t = setup();
    void t.q.ask(run(), 'Which colour?', ['green', 'blue'], new AbortController().signal);
    const f = t.forms[0]!;
    expect(f.id).toMatch(/^cq_[0-9a-f-]{36}$/);
    expect(f).toMatchObject({ sessionId: 'sess-1', directory: '/proj' });
    expect(f.fields).toEqual([expect.objectContaining({ label: 'Which colour?', kind: 'choice', options: ['green', 'blue'] })]);
    expect(formToQuestionRequest(f).id).toBe(`yuri-form-${f.id}`);
    expect(t.q.owns(`yuri-form-${f.id}`)).toBe(true);
    expect(t.q.owns('yuri-form-frm_x')).toBe(false);
  });

  it('without options it is a text field', () => {
    const t = setup();
    void t.q.ask(run(), 'Name?', undefined, new AbortController().signal);
    expect(t.forms[0]!.fields).toEqual([expect.objectContaining({ kind: 'text' })]);
    expect(t.forms[0]!.fields[0]!.options).toBeUndefined();
  });

  it('caps the question, the number of options and each option', () => {
    const t = setup();
    void t.q.ask(run(), 'q'.repeat(1500), Array.from({ length: 9 }, (_, i) => `${i}${'o'.repeat(200)}`), new AbortController().signal);
    const f = t.forms[0]!.fields[0]!;
    expect(f.label.length).toBe(1000);
    expect(f.options).toHaveLength(6);
    expect(f.options!.every((o) => o.length <= 120)).toBe(true);
  });

  it('a reply (keyed by the card\'s question) resolves with the answer', async () => {
    const t = setup();
    const p = t.q.ask(run(), 'Which colour?', ['green', 'blue'], new AbortController().signal);
    const f = t.forms[0]!;
    expect(t.q.reply(`yuri-form-${f.id}`, { 'Which colour?': 'blue' })).toBe(true);
    expect(await p).toBe('blue');
    expect(t.resolved).toEqual([f.id]);
    expect(t.q.list()).toEqual([]);
    expect(t.q.reply(`yuri-form-${f.id}`, { 'Which colour?': 'blue' })).toBe(false);
  });

  it('a blank reply leaves the question open', () => {
    const t = setup();
    void t.q.ask(run(), 'Name?', undefined, new AbortController().signal);
    const f = t.forms[0]!;
    expect(t.q.reply(f.id, { 'Name?': '  ' })).toBe(false);
    expect(t.q.list()).toHaveLength(1);
  });

  it('no answer in 5 minutes → "No answer from the user."', async () => {
    vi.useFakeTimers();
    const t = setup();
    const p = t.q.ask(run(), 'Name?', undefined, new AbortController().signal);
    await vi.advanceTimersByTimeAsync(QUESTION_TIMEOUT_MS);
    expect(QUESTION_TIMEOUT_MS).toBe(5 * 60_000);
    expect(await p).toBe('No answer from the user.');
    expect(t.resolved).toEqual([t.forms[0]!.id]);
  });

  it('abort resolves the card', async () => {
    const t = setup();
    const ac = new AbortController();
    const p = t.q.ask(run(), 'Name?', undefined, ac.signal);
    ac.abort();
    await p;
    expect(t.resolved).toEqual([t.forms[0]!.id]);
    expect(t.q.list()).toEqual([]);
  });

  it('list() serves the join snapshot with a fixed askedAt; expireRun clears only that run', async () => {
    const t = setup();
    const pa = t.q.ask(run(), 'A?', undefined, new AbortController().signal);
    void t.q.ask(run({ id: 'r2', token: 'tok-2' }), 'B?', undefined, new AbortController().signal);
    const first = t.q.list().map((f) => f.askedAt);
    expect(first.every((x) => typeof x === 'number')).toBe(true);
    expect(t.q.list().map((f) => f.askedAt)).toEqual(first);
    t.q.expireRun('tok-1');
    await pa;
    expect(t.q.list().map((f) => f.fields[0]!.label)).toEqual(['B?']);
    expect(t.resolved).toEqual([t.forms[0]!.id]);
  });
});
