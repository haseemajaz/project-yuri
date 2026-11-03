import { describe, expect, it, vi } from 'vitest';
import { BRAIN_TOOLS, callBrainTool, isBrainTool } from './brain-tools';
import { pluginHandlers, type BrainRunSources, type PluginSources } from './plugin-routes';
import { saveMemoryFor } from '../agents/save-memory';
import { RoutineGrants } from '../routines/grants';
import type { BrainRun } from '../brain/runs';

function sources(o: Partial<PluginSources & BrainRunSources> = {}): PluginSources & BrainRunSources {
  return {
    context: async () => '',
    sessionInfo: async () => null,
    projectBrief: async () => undefined,
    userName: () => 'Ankur',
    saveMemory: (c, k, t) => saveMemoryFor(c, k, t, { embed: () => null, add: () => ({ id: 1 }) }),
    person: () => 'nobody',
    searchNotes: async () => 'hit',
    readNote: () => 'note body',
    updateNote: () => 'Added 1 line to a.md.',
    reach: { ask: async () => 'blue', remember: async () => ({ ok: true, memory: {} }), notify: () => {}, record: () => {} },
    sessionWorkers: async () => [],
    sessionKind: async () => undefined,
    runDelegate: async () => 'delegated (opencode)',
    grants: new RoutineGrants(),
    record: () => {},
    ...o,
  };
}

const run = (o: Partial<BrainRun> = {}): BrainRun => ({
  id: 'r1', agent: 'claude', sessionId: 'ses_c', kind: 'job', cwd: '/w', title: 'Fix the build', workers: [],
  token: 't'.repeat(64), state: 'running', startedAt: 0, ...o,
});

describe('BRAIN_TOOLS', () => {
  it('lists Yuri\'s own tools with object schemas', () => {
    expect(BRAIN_TOOLS.map((t) => t.name)).toEqual([
      'yuri_recall', 'yuri_what_happened', 'yuri_remember', 'yuri_learn', 'yuri_self_edit', 'yuri_person', 'yuri_notes_search', 'yuri_note_read',
      'yuri_note_update', 'yuri_notify', 'yuri_ask_user', 'yuri_delegate',
      'yuri_specialist_create', 'yuri_specialist_update', 'yuri_specialist_retire',
    ]);
    for (const t of BRAIN_TOOLS) expect(t.inputSchema.type).toBe('object');
    const delegate = BRAIN_TOOLS.find((t) => t.name === 'yuri_delegate')!;
    expect(delegate.inputSchema.properties.specialist).toMatchObject({ type: 'string' });
    expect(delegate.inputSchema.required).toEqual(['task']);
    expect(isBrainTool('yuri_recall')).toBe(true);
    expect(isBrainTool('github__list_issues')).toBe(false);
  });
});

describe('callBrainTool', () => {
  it('yuri_remember tags "(via Claude Code)" for claude runs and "(via Antigravity)" for agy runs', async () => {
    const saveMemory = vi.fn(async () => ({ ok: true as const, memory: {} }));
    const h = pluginHandlers(sources({ saveMemory }));
    expect(await callBrainTool('yuri_remember', { content: 'likes tea', type: 'preference' }, run(), h)).toEqual({ text: 'Saved.', isError: false });
    await callBrainTool('yuri_remember', { content: 'uses pnpm', type: 'fact' }, run({ agent: 'agy' }), h);
    expect(saveMemory.mock.calls).toEqual([
      ['likes tea (via Claude Code)', 'Claude Code: likes tea', 'preference'],
      ['uses pnpm (via Antigravity)', 'Antigravity: uses pnpm', 'fact'],
    ]);
    // opencode's own path keeps its tag.
    await h.opencode.remember('ses_o', { content: 'x', type: 'fact' });
    expect(saveMemory.mock.calls[2]).toEqual(['x (via opencode)', 'opencode: x', 'fact']);
  });

  it('reads go to the same handlers as /plugin/*', async () => {
    const context = vi.fn(async (q: string) => `about ${q}`);
    const h = pluginHandlers(sources({ context, person: (n) => `${n} is a friend` }));
    expect(await callBrainTool('yuri_recall', { query: 'tea' }, run(), h)).toEqual({ text: 'about tea', isError: false });
    expect((await callBrainTool('yuri_person', { name: 'Riya' }, run(), h)).text).toBe('Riya is a friend');
    expect((await callBrainTool('yuri_notes_search', { query: 'plan' }, run(), h)).text).toBe('hit');
    expect((await callBrainTool('yuri_note_read', { path: 'a.md' }, run(), h)).text).toBe('note body');
    expect((await callBrainTool('yuri_note_update', { path: 'a.md', bullets: ['x'] }, run(), h)).text).toBe('Added 1 line to a.md.');
    // Missing arguments are the model's to fix, as on /plugin/*.
    expect(await callBrainTool('yuri_recall', {}, run(), h)).toEqual({ text: '"query" is required.', isError: true });
    expect((await callBrainTool('yuri_nope', {}, run(), h)).isError).toBe(true);
  });

  it('yuri_ask_user goes to the run\'s askUser (with options), never the ReachLimiter path', async () => {
    const reachAsk = vi.fn(async () => 'from reach');
    const askUser = vi.fn(async () => 'green');
    const h = pluginHandlers(sources({ askUser, reach: { ask: reachAsk, remember: async () => ({ ok: true, memory: {} }), notify: () => {}, record: () => {} } }));
    const r = run();
    const ac = new AbortController();
    expect(await callBrainTool('yuri_ask_user', { question: 'Which colour?', options: ['green', 'blue', 3] }, r, h, ac.signal)).toEqual({ text: 'green', isError: false });
    expect(askUser).toHaveBeenCalledWith(r, 'Which colour?', ['green', 'blue'], ac.signal);
    await callBrainTool('yuri_ask_user', { question: 'Why?' }, r, h);
    expect(askUser.mock.calls[1]![2]).toBeUndefined();
    expect(reachAsk).not.toHaveBeenCalled();
    // Without the dep the question cannot be asked: a refusal, not a crash.
    const none = pluginHandlers(sources());
    expect((await callBrainTool('yuri_ask_user', { question: 'Q?' }, r, none)).isError).toBe(true);
  });

  it('yuri_delegate is refused unless the run lists the worker', async () => {
    const delegateForRun = vi.fn(async () => 'job done');
    const runDelegate = vi.fn(async () => 'opencode path');
    const h = pluginHandlers(sources({ delegateForRun, runDelegate }));
    const refused = await callBrainTool('yuri_delegate', { worker: 'claude', task: 't' }, run({ workers: [] }), h);
    expect(refused).toEqual({ text: "The user didn't ask for Claude Code on this task.", isError: true });
    const agy = await callBrainTool('yuri_delegate', { worker: 'antigravity', task: 't' }, run({ workers: ['claude'] }), h);
    expect(agy.isError).toBe(true);
    expect(delegateForRun).not.toHaveBeenCalled();
    const r = run({ workers: ['claude'] });
    expect(await callBrainTool('yuri_delegate', { worker: 'claude', task: 't', directory: '/p' }, r, h)).toEqual({ text: 'job done', isError: false });
    expect(delegateForRun.mock.calls[0]!.slice(0, 4)).toEqual([r, 'claude', 't', '/p']);
    expect(runDelegate).not.toHaveBeenCalled();
  });

  it('a specialist delegate does not need a named-worker permission', async () => {
    const runSpecialist = vi.fn(async () => ({ jobId: 'job_sp', text: 'The Researcher is on it.' }));
    const specialist = {
      id: 'sp_research', name: 'Researcher', initials: 'R', goodAt: 'Research', instructions: 'Research',
      agent: 'claude', model: 'sonnet', effort: 'default', permission: 'readonly', folders: ['/work'],
      connectors: [], skills: [], enabled: true, source: null, createdAt: 1, updatedAt: 1, changedBy: 'user',
    } as any;
    const h = pluginHandlers(sources({ specialists: () => [specialist], runSpecialist }));
    const r = run({ workers: [], specialistId: undefined });
    const out = await callBrainTool('yuri_delegate', { specialist: 'Researcher', task: 'Compare sources' }, r, h);
    expect(out).toEqual({ text: JSON.stringify({ jobId: 'job_sp', text: 'The Researcher is on it.' }), isError: false });
    expect(runSpecialist).toHaveBeenCalledWith('ses_c', specialist, 'Compare sources', undefined, undefined);
  });

  it('a model-chosen sessionID never picks the caller: the run does', async () => {
    const saveMemory = vi.fn(async () => ({ ok: true as const, memory: {} }));
    const sessionKind = vi.fn(async () => 'job');
    const h = pluginHandlers(sources({ saveMemory, sessionKind }));
    await callBrainTool('yuri_remember', { content: 'x', type: 'fact', sessionID: 'ses_victim' }, run(), h);
    expect(sessionKind).not.toHaveBeenCalled();
    expect(saveMemory).toHaveBeenCalledTimes(1);
  });

  it('a summary run reaches no side-effecting tool, even with no session bound yet', async () => {
    const saveMemory = vi.fn(async () => ({ ok: true as const, memory: {} }));
    const askUser = vi.fn(async () => 'x');
    const delegateForRun = vi.fn(async () => 'x');
    const notify = vi.fn();
    const updateNote = vi.fn(() => 'ok');
    const h = pluginHandlers(sources({ saveMemory, askUser, delegateForRun, updateNote, reach: { ask: async () => 'x', remember: async () => ({ ok: true, memory: {} }), notify, record: () => {} } }));
    const sum = run({ kind: 'summary', sessionId: null, workers: ['claude'] });
    for (const [name, args] of [
      ['yuri_remember', { content: 'x', type: 'fact' }],
      ['yuri_note_update', { path: 'a.md', bullets: ['x'] }],
      ['yuri_notify', { message: 'hi' }],
      ['yuri_ask_user', { question: 'q?' }],
      ['yuri_delegate', { worker: 'claude', task: 't' }],
    ] as const) {
      const r = await callBrainTool(name, args, sum, h);
      expect(r.isError, name).toBe(true);
      expect(r.text, name).toContain('summary');
    }
    expect(saveMemory).not.toHaveBeenCalled();
    expect(askUser).not.toHaveBeenCalled();
    expect(delegateForRun).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(updateNote).not.toHaveBeenCalled();
    expect(await h.forRun(sum).brief('')).toBe('');
  });

  it('yuri_notify shows under the run\'s own consumer', async () => {
    const notify = vi.fn();
    const h = pluginHandlers(sources({ reach: { ask: async () => 'x', remember: async () => ({ ok: true, memory: {} }), notify, record: () => {} } }));
    expect((await callBrainTool('yuri_notify', { message: 'Build fixed.' }, run(), h)).isError).toBe(false);
    expect(notify).toHaveBeenCalledWith('Yuri (claude)', 'Build fixed.');
  });

  it('the run brief is built from the run (folder, title, named workers)', async () => {
    const projectBrief = vi.fn(async (dir?: string) => `project at ${dir}`);
    const context = vi.fn(async (q: string) => `memories about ${q}`);
    const h = pluginHandlers(sources({ projectBrief, context }));
    const text = await h.forRun(run({ workers: ['claude'], cwd: '/proj', title: 'Fix the build' })).brief('');
    expect(text).toContain('You work for Yuri on behalf of Ankur');
    expect(text).toContain('yuri_delegate');
    expect(text).toContain('memories about Fix the build');
    expect(text).toContain('project at /proj');
  });
});
