// The `workers` parameter of dispatch_subagent and think: which of the user's CLI agents the
// opencode session may hand work to, tagged in its metadata through DispatchOpts / ConsultOptions.
import { describe, it, expect, vi } from 'vitest';

const dispatch = vi.fn((agent: string, _task: string, cwd?: string, _opts?: unknown) => ({ id: 'job1', agent, cwd, logFile: '/x.log' }));
const consult = vi.fn(async (_task: string, _context?: string, _opts?: unknown) => 'an answer');
vi.mock('../job-manager', () => ({ jobManager: { dispatch: (...a: [string, string, string?, unknown?]) => dispatch(...a) } }));
vi.mock('../brain/brain-router', () => ({ brain: { consult: (...a: [string, string?, unknown?]) => consult(...a) } }));
vi.mock('../brain/recall', () => ({ embedText: async () => null, gatherContext: async () => '' }));
vi.mock('@yuri/memory-engine', async (orig) => {
  const real: any = await orig();
  return { ...real, persistentMemory: { addMemory: () => ({}) } };
});

const { ToolAgentImpl } = await import('./tool-agent');

const agent = new ToolAgentImpl();
const run = (name: string, args: Record<string, unknown>) => agent.getRegistry().get(name)!.handler(args as any, {} as any);

describe('workers parameter', () => {
  it('is declared on dispatch_subagent and think as an optional array of claude / antigravity / codex', () => {
    for (const name of ['dispatch_subagent', 'think']) {
      const p = agent.getRegistry().get(name)!.parameters.workers;
      expect(p).toMatchObject({ type: 'array', required: false, items: { type: 'string', enum: ['claude', 'antigravity', 'codex'] } });
      expect(p.description).toContain('Only when the user named Claude Code or agy or codex for this task');
    }
  });

  it('dispatch_subagent passes workers through to metadata', async () => {
    dispatch.mockClear();
    const r: any = await run('dispatch_subagent', { agent: 'opencode', task: 'refactor the parser', workers: ['claude', 'bogus', 'claude'] });
    expect(r.success).toBe(true);
    expect(dispatch.mock.calls[0][3]).toMatchObject({ workers: ['claude'] });
  });

  it('dispatch_subagent sends no workers when none were named', async () => {
    dispatch.mockClear();
    await run('dispatch_subagent', { agent: 'opencode', task: 'refactor the parser' });
    expect((dispatch.mock.calls[0][3] as { workers?: unknown }).workers).toBeUndefined();
  });

  it('think runs read-only and passes workers to consult', async () => {
    consult.mockClear();
    const r: any = await run('think', { task: 'Compare the three pricing plans in detail and recommend one', workers: ['antigravity'] });
    expect(r.success).toBe(true);
    expect(consult.mock.calls[0][2]).toEqual({ profile: 'readonly', workers: ['antigravity'] });
  });

  it('think without workers still names the readonly profile', async () => {
    consult.mockClear();
    await run('think', { task: 'Compare the three pricing plans in detail and recommend one' });
    expect(consult.mock.calls[0][2]).toEqual({ profile: 'readonly' });
  });

  it('think adds the workers its task names, even when the workers param was left out', async () => {
    consult.mockClear();
    await run('think', { task: 'Think about the layout of ~/x and use Claude Code (claude subagent) to add a short todo.md there' });
    expect(consult.mock.calls[0][2]).toEqual({ profile: 'readonly', workers: ['claude'] });
    consult.mockClear();
    await run('think', { task: 'Plan the refactor and have agy build it', workers: ['claude'] });
    expect(consult.mock.calls[0][2]).toEqual({ profile: 'readonly', workers: ['claude', 'antigravity'] });
  });

  it('think does not read a model name as a worker', async () => {
    consult.mockClear();
    await run('think', { task: 'Compare the claude sonnet model with gemini for summarising long reports' });
    expect(consult.mock.calls[0][2]).toEqual({ profile: 'readonly' });
  });

  it('dispatch_subagent adds the workers its task names', async () => {
    dispatch.mockClear();
    await run('dispatch_subagent', { agent: 'opencode', task: 'refactor the parser, and let Claude Code write the tests' });
    expect(dispatch.mock.calls[0][3]).toMatchObject({ workers: ['claude'] });
  });
});

describe('continueJob parameter', () => {
  it('says it is how to answer a question a finished job asked', () => {
    const p = agent.getRegistry().get('dispatch_subagent')!.parameters.continueJob;
    expect(p.description).toContain('answer a question a finished job asked');
  });
});
