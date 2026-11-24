import { describe, it, expect, vi } from 'vitest';
import type { StoredMessage } from '@yuri/memory-engine';
import type { BrainRouter } from './brain-router';

vi.mock('./recall', () => ({ embedText: async () => null }));
const upserts: Array<{ content: string; type: string }> = [];
vi.mock('@yuri/memory-engine', async (orig) => {
  const real: any = await orig();
  return { ...real, persistentMemory: { upsertMemory: (_k: string, content: string, type: string) => { upserts.push({ content, type }); return { created: true }; } } };
});

const { extractAndStoreMemories, brain } = await import('./extract-memory');

const msg = (role: 'user' | 'assistant', content: string): StoredMessage => ({ id: content, conversationId: 'c', role, content, ts: 1 });

const twoMsgs = [msg('user', 'the vite cache bit us again today, remember that'), msg('assistant', 'noted')];

// Mock router with generateStructured method
const makeRouter = (response: any) => ({
  generateStructured: vi.fn(async () => ({ data: response.data, raw: response.raw ?? JSON.stringify(response.data) })),
}) as unknown as BrainRouter;

const makeThrowingRouter = (message: string) => ({
  generateStructured: vi.fn(async () => { throw new Error(message); }),
}) as unknown as BrainRouter;

const okRouter = makeRouter({ data: { summary: 's', facts: [], preferences: [], state: '', projectNotes: [] } });
const throwingRouter = (message: string) => makeThrowingRouter(message);
const nullDataRouter = makeRouter({ data: null, raw: 'Sorry, I cannot do that.' });
const projectNotesRouter = makeRouter({ data: { summary: 's', facts: [], preferences: [], state: '', projectNotes: [{ project: 'app-1', note: 'gotchas', bullets: ['vite needs --force after lockfile change'] }, { project: 'other', note: 'x', bullets: ['y'] }] } });
const logDroppingRouter = makeRouter({ data: { summary: 's', facts: [], preferences: [], state: '', projectNotes: [{ project: 'app-1', note: ' Log ', bullets: ['ran tests'] }, { project: 'app-1', note: 'gotchas', bullets: ['g'] }] } });
const noProjectRouter = makeRouter({ data: { summary: 's', facts: [], preferences: [], state: '', projectNotes: [{ project: 'x', note: 'y', bullets: ['z'] }] } });
const prefProvider = (prompts: string[]) => makeRouter({ data: { summary: 's', facts: [], preferences: ['Check my mail every morning at 9', 'prefers concise answers'], state: '', projectNotes: [] } });
const routines = [{ name: 'Morning briefing', instruction: 'Check all mail from the last 2 days' }];
const lessonRouter = (lessons: unknown) => makeRouter({ data: { summary: 's', facts: [], preferences: [], state: '', projectNotes: [], lessons } });


describe('extractAndStoreMemories outcome', () => {
  it('reports ok on a parsed reply and on too-short input', async () => {
    expect((await extractAndStoreMemories(twoMsgs, {}, okRouter)).ok).toBe(true);
    expect((await extractAndStoreMemories([msg('user', 'hi')], {}, okRouter)).ok).toBe(true);
  });
  it('reports quota (not busy) on a daily 429, busy on a 503', async () => {
    const q = await extractAndStoreMemories(twoMsgs, {}, throwingRouter('429 RESOURCE_EXHAUSTED'));
    expect(q).toMatchObject({ ok: false, quota: true, busy: false });
    const b = await extractAndStoreMemories(twoMsgs, {}, throwingRouter('503 UNAVAILABLE'));
    expect(b).toMatchObject({ ok: false, busy: true });
  });
  it('reports parseFailed when the model replies with text that is not the JSON shape', async () => {
    const r = await extractAndStoreMemories(twoMsgs, {}, nullDataRouter);
    expect(r).toMatchObject({ ok: false, parseFailed: true, busy: false, quota: false });
  });
  it('does not set parseFailed when the call throws', async () => {
    const r = await extractAndStoreMemories(twoMsgs, {}, throwingRouter('503 UNAVAILABLE'));
    expect(r.parseFailed).toBeFalsy();
  });
});

describe('extractAndStoreMemories projectNotes', () => {
  it('asks for project notes only for listed projects and returns them', async () => {
    let prompt = '';
    const router = makeRouter({
      data: { summary: 's', facts: [], preferences: [], state: '', projectNotes: [{ project: 'app-1', note: 'gotchas', bullets: ['vite needs --force after lockfile change'] }, { project: 'other', note: 'x', bullets: ['y'] }] },
    });
    const r = await extractAndStoreMemories(
      [msg('user', 'the vite cache bit us again today, remember that'), msg('assistant', 'noted')],
      { projects: [{ slug: 'app-1', name: 'App', known: 'conventions: use pnpm' }] },
      router
    );
    expect(r.projectNotes).toEqual([{ project: 'app-1', note: 'gotchas', bullets: ['vite needs --force after lockfile change'] }]);
  });

  it('returns no project notes when no project was touched', async () => {
    const r = await extractAndStoreMemories([msg('user', 'a long enough message here'), msg('assistant', 'ok')], {}, noProjectRouter);
    expect(r.projectNotes).toEqual([]);
  });

  it('drops updates aimed at the work log', async () => {
    const r = await extractAndStoreMemories(
      [msg('user', 'a long enough message here'), msg('assistant', 'ok')],
      { projects: [{ slug: 'app-1', name: 'App', known: '' }] },
      logDroppingRouter
    );
    expect(r.projectNotes).toEqual([{ project: 'app-1', note: 'gotchas', bullets: ['g'] }]);
  });
});

describe('extractAndStoreMemories active routines', () => {
  it('drops a preference duplicating an active routine', async () => {
    const prompts: string[] = [];
    upserts.length = 0;
    const router = prefProvider(prompts);
    const r = await extractAndStoreMemories(twoMsgs, { activeRoutines: routines }, router);
    expect(r.preferencesAdded).toBe(1);
    expect(upserts.map((u) => u.content)).toEqual(['prefers concise answers']);
    expect(router.generateStructured.mock.calls[0][0].context).toContain('ACTIVE ROUTINES (do not store preferences that restate these)');
    expect(router.generateStructured.mock.calls[0][0].context).toContain('Morning briefing');
  });

  it('keeps it without routines', async () => {
    const prompts: string[] = [];
    upserts.length = 0;
    const router = prefProvider(prompts);
    const r = await extractAndStoreMemories(twoMsgs, {}, router);
    expect(r.preferencesAdded).toBe(2);
    expect(upserts.map((u) => u.content)).toContain('Check my mail every morning at 9');
  });
});

describe('lessons from spoken corrections (same call, no extra request)', () => {
  it('asks for lessons in the one extraction request and returns them cleaned', async () => {
    const router = lessonRouter(['  Deploy with pnpm, not npm. ', '', 7, 'x'.repeat(2_000)]);
    const r = await extractAndStoreMemories(twoMsgs, {}, router);
    expect(router.generateStructured).toHaveBeenCalledTimes(1);
    const req = router.generateStructured.mock.calls[0][0];
    expect(req.context).toContain('- lessons:');
    expect(req.schema.properties.lessons).toEqual({ type: 'array', items: { type: 'string' } });
    expect(req.schema.required).not.toContain('lessons');
    expect(r.lessons[0]).toBe('Deploy with pnpm, not npm.');
    expect(r.lessons).toHaveLength(2);
    expect(r.lessons[1].length).toBeLessThanOrEqual(1_000);
  });

  it('a reply without lessons (or a junk value) still parses, with none', async () => {
    expect((await extractAndStoreMemories(twoMsgs, {}, okRouter)).lessons).toEqual([]);
    expect((await extractAndStoreMemories(twoMsgs, {}, lessonRouter('nope'))).lessons).toEqual([]);
  });

  it('keeps at most 5 per run', async () => {
    const r = await extractAndStoreMemories(twoMsgs, {}, lessonRouter(['a', 'b', 'c', 'd', 'e', 'f', 'g']));
    expect(r.lessons).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});