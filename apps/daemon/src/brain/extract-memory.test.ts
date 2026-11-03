import { describe, it, expect, vi } from 'vitest';
import type { StoredMessage } from '@yuri/memory-engine';

vi.mock('./recall', () => ({ embedText: async () => null }));
const upserts: Array<{ content: string; type: string }> = [];
vi.mock('@yuri/memory-engine', async (orig) => {
  const real: any = await orig();
  return { ...real, persistentMemory: { upsertMemory: (_k: string, content: string, type: string) => { upserts.push({ content, type }); return { created: true }; } } };
});

const { extractAndStoreMemories } = await import('./extract-memory');

const msg = (role: 'user' | 'assistant', content: string): StoredMessage => ({ id: content, conversationId: 'c', role, content, ts: 1 });

const twoMsgs = [msg('user', 'the vite cache bit us again today, remember that'), msg('assistant', 'noted')];
const okProvider = { generateStructured: async () => ({ data: { summary: 's', facts: [], preferences: [], state: '', projectNotes: [] } }) } as any;
const throwing = (message: string) => ({ generateStructured: async () => { throw new Error(message); } }) as any;


describe('extractAndStoreMemories outcome', () => {
  it('reports ok on a parsed reply and on too-short input', async () => {
    expect((await extractAndStoreMemories(okProvider, 'm', twoMsgs)).ok).toBe(true);
    expect((await extractAndStoreMemories(okProvider, 'm', [msg('user', 'hi')])).ok).toBe(true);
  });
  it('reports quota (not busy) on a daily 429, busy on a 503', async () => {
    const q = await extractAndStoreMemories(throwing('429 RESOURCE_EXHAUSTED'), 'm', twoMsgs);
    expect(q).toMatchObject({ ok: false, quota: true, busy: false });
    const b = await extractAndStoreMemories(throwing('503 UNAVAILABLE'), 'm', twoMsgs);
    expect(b).toMatchObject({ ok: false, busy: true });
  });
  it('reports parseFailed when the model replies with text that is not the JSON shape', async () => {
    const provider = { generateStructured: async () => ({ data: null, raw: 'Sorry, I cannot do that.' }) } as any;
    const r = await extractAndStoreMemories(provider, 'm', twoMsgs);
    expect(r).toMatchObject({ ok: false, parseFailed: true, busy: false, quota: false });
  });
  it('does not set parseFailed when the call throws', async () => {
    const r = await extractAndStoreMemories(throwing('503 UNAVAILABLE'), 'm', twoMsgs);
    expect(r.parseFailed).toBeFalsy();
  });
});

describe('extractAndStoreMemories projectNotes', () => {
  it('asks for project notes only for listed projects and returns them', async () => {
    let prompt = '';
    const provider = {
      generateStructured: async (req: any) => {
        prompt = req.userText;
        expect(req.schema.required).toContain('projectNotes');
        return { data: { summary: 's', facts: [], preferences: [], state: '', projectNotes: [{ project: 'app-1', note: 'gotchas', bullets: ['vite needs --force after lockfile change'] }, { project: 'other', note: 'x', bullets: ['y'] }] } };
      },
    } as any;
    const r = await extractAndStoreMemories(provider, 'm', [msg('user', 'the vite cache bit us again today, remember that'), msg('assistant', 'noted')], {
      projects: [{ slug: 'app-1', name: 'App', known: 'conventions: use pnpm' }],
    });
    expect(prompt).toContain('PROJECTS TOUCHED');
    expect(prompt).toContain('app-1 (App)');
    expect(prompt).toContain('use pnpm');
    expect(r.projectNotes).toEqual([{ project: 'app-1', note: 'gotchas', bullets: ['vite needs --force after lockfile change'] }]);
  });

  it('returns no project notes when no project was touched', async () => {
    const provider = { generateStructured: async () => ({ data: { summary: 's', facts: [], preferences: [], state: '', projectNotes: [{ project: 'x', note: 'y', bullets: ['z'] }] } }) } as any;
    const r = await extractAndStoreMemories(provider, 'm', [msg('user', 'a long enough message here'), msg('assistant', 'ok')]);
    expect(r.projectNotes).toEqual([]);
  });

  it('drops updates aimed at the work log', async () => {
    const provider = { generateStructured: async () => ({ data: { summary: 's', facts: [], preferences: [], state: '', projectNotes: [{ project: 'app-1', note: ' Log ', bullets: ['ran tests'] }, { project: 'app-1', note: 'gotchas', bullets: ['g'] }] } }) } as any;
    const r = await extractAndStoreMemories(provider, 'm', [msg('user', 'a long enough message here'), msg('assistant', 'ok')], {
      projects: [{ slug: 'app-1', name: 'App', known: '' }],
    });
    expect(r.projectNotes).toEqual([{ project: 'app-1', note: 'gotchas', bullets: ['g'] }]);
  });
});

describe('extractAndStoreMemories active routines', () => {
  const prefProvider = (prompts: string[]) => ({
    generateStructured: async (req: any) => {
      prompts.push(req.userText);
      return { data: { summary: 's', facts: [], preferences: ['Check my mail every morning at 9', 'prefers concise answers'], state: '', projectNotes: [] } };
    },
  }) as any;
  const routines = [{ name: 'Morning briefing', instruction: 'Check all mail from the last 2 days' }];

  it('drops a preference duplicating an active routine', async () => {
    const prompts: string[] = [];
    upserts.length = 0;
    const r = await extractAndStoreMemories(prefProvider(prompts), 'm', twoMsgs, { activeRoutines: routines });
    expect(r.preferencesAdded).toBe(1);
    expect(upserts.map((u) => u.content)).toEqual(['prefers concise answers']);
    expect(prompts[0]).toContain('ACTIVE ROUTINES (do not store preferences that restate these)');
    expect(prompts[0]).toContain('Morning briefing');
  });

  it('keeps it without routines', async () => {
    const prompts: string[] = [];
    upserts.length = 0;
    const r = await extractAndStoreMemories(prefProvider(prompts), 'm', twoMsgs);
    expect(r.preferencesAdded).toBe(2);
    expect(upserts.map((u) => u.content)).toContain('Check my mail every morning at 9');
  });
});

describe('lessons from spoken corrections (same call, no extra request)', () => {
  const reply = (lessons: unknown) => ({ generateStructured: vi.fn(async () => ({ data: { summary: 's', facts: [], preferences: [], state: '', projectNotes: [], lessons } })) }) as any;

  it('asks for lessons in the one extraction request and returns them cleaned', async () => {
    const provider = reply(['  Deploy with pnpm, not npm. ', '', 7, 'x'.repeat(2_000)]);
    const r = await extractAndStoreMemories(provider, 'm', twoMsgs);
    expect(provider.generateStructured).toHaveBeenCalledTimes(1);
    const req = provider.generateStructured.mock.calls[0][0];
    expect(req.userText).toContain('- lessons:');
    expect(req.schema.properties.lessons).toEqual({ type: 'array', items: { type: 'string' } });
    expect(req.schema.required).not.toContain('lessons');
    expect(r.lessons[0]).toBe('Deploy with pnpm, not npm.');
    expect(r.lessons).toHaveLength(2);
    expect(r.lessons[1].length).toBeLessThanOrEqual(1_000);
  });

  it('a reply without lessons (or a junk value) still parses, with none', async () => {
    expect((await extractAndStoreMemories(okProvider, 'm', twoMsgs)).lessons).toEqual([]);
    expect((await extractAndStoreMemories(reply('nope'), 'm', twoMsgs)).lessons).toEqual([]);
  });

  it('keeps at most 5 per run', async () => {
    const r = await extractAndStoreMemories(reply(['a', 'b', 'c', 'd', 'e', 'f', 'g']), 'm', twoMsgs);
    expect(r.lessons).toEqual(['a', 'b', 'c', 'd', 'e']);
  });
});
