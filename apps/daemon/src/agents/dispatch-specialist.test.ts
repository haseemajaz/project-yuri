import { describe, expect, it, vi } from 'vitest';
import type { Specialist } from '@yuri/shared-types';

const dispatch = vi.fn((agent: string, task: string, cwd?: string, opts?: unknown) => ({ id: 'job_spec', agent, task, cwd, opts, logFile: '/tmp/job.log' }));
vi.mock('../job-manager', () => ({ jobManager: { dispatch: (...args: any[]) => dispatch(...args) } }));
vi.mock('../brain/recall', () => ({ embedText: async () => null, gatherContext: async () => '' }));
vi.mock('../agents/job-record', () => ({ recordDispatchedJob: vi.fn() }));
vi.mock('@yuri/memory-engine', async (orig) => {
  const real: any = await orig();
  return { ...real, persistentMemory: { addMemory: () => ({}) } };
});

const { ToolAgentImpl } = await import('./tool-agent');

const codeReviewer: Specialist = {
  id: 'sp_review', name: 'Code reviewer', initials: 'CR', goodAt: 'Reviews code', instructions: 'Review carefully.',
  agent: 'claude', model: 'sonnet', effort: 'high', permission: 'readonly', folders: ['/work'],
  connectors: [], skills: [], color: 'teal', enabled: true, source: null, createdAt: 1, updatedAt: 1, changedBy: 'user',
};

function toolAgent(list: Specialist[] = [codeReviewer]) {
  const agent = new ToolAgentImpl();
  agent.setSpecialistService({
    enabled: () => list,
    get: (id: string) => list.find((s) => s.id === id) ?? null,
    byName: (name: string) => list.find((s) => s.name.toLowerCase() === name.toLowerCase()) ?? null,
    refusal: async () => null,
  } as any);
  agent.setProjectDirsFn(() => ['/work']);
  return agent;
}

const dispatchTool = (agent: InstanceType<typeof ToolAgentImpl>) => agent.getRegistry().get('dispatch_subagent')!.handler;

describe('dispatch_subagent specialist selection', () => {
  it('unknown specialist name is refused', async () => {
    dispatch.mockClear();
    const result: any = await dispatchTool(toolAgent())({ agent: 'opencode', task: 'review this', specialist: 'ghost' } as any, {} as any);
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(/don't have a specialist called ghost/i) });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('a named specialist in the task wins over args.specialist', async () => {
    dispatch.mockClear();
    const other = { ...codeReviewer, id: 'sp_research', name: 'Researcher', initials: 'R', goodAt: 'Researches topics' };
    const result: any = await dispatchTool(toolAgent([codeReviewer, other]))({
      agent: 'opencode', task: 'Ask the researcher to compare these options', specialist: 'Code reviewer',
    } as any, {} as any);
    expect(result.success).toBe(true);
    expect(dispatch.mock.calls[0]?.[3]).toMatchObject({ specialist: { id: 'sp_research' } });
  });

  it('in a group the explicit specialist owns its part even when the task names another', async () => {
    dispatch.mockClear();
    const other = { ...codeReviewer, id: 'sp_research', name: 'Researcher', initials: 'R', goodAt: 'Researches topics' };
    const result: any = await dispatchTool(toolAgent([codeReviewer, other]))({
      agent: 'opencode', task: 'Review the UI while the researcher checks the sources', specialist: 'Code reviewer', group: 'review pr',
    } as any, {} as any);
    expect(dispatch.mock.calls[0]?.[3]).toMatchObject({ specialist: { id: 'sp_review' } });
    expect(result.result).toContain('in group "review pr"');
  });

  describe('continuing a specialist job', () => {
    const past = { id: 'job_old', agent: 'opencode', brain: 'claude' as const, sessionId: 'ses_old', directory: '/work', status: 'completed', specialistId: 'sp_review' };

    it('resumes it under that specialist, in its own session', async () => {
      dispatch.mockClear();
      const agent = toolAgent(); agent.setPastJobLookup(() => past);
      const result: any = await dispatchTool(agent)({ agent: 'opencode', task: 'finish the review', continueJob: 'job_old' } as any, {} as any);
      expect(result.success).toBe(true);
      expect(dispatch.mock.calls[0]?.[0]).toBe('claude');
      expect(dispatch.mock.calls[0]?.[3]).toMatchObject({ specialist: { id: 'sp_review', profile: 'readonly' }, resume: { sessionId: 'ses_old', fromJob: 'job_old' } });
    });

    it('refuses when the specialist is gone or now runs on another agent', async () => {
      dispatch.mockClear();
      const gone = toolAgent([]); gone.setPastJobLookup(() => past);
      const r1: any = await dispatchTool(gone)({ agent: 'opencode', task: 'go on', continueJob: 'job_old' } as any, {} as any);
      expect(r1).toMatchObject({ success: false, error: expect.stringMatching(/removed/) });
      const moved = toolAgent([{ ...codeReviewer, agent: 'opencode' }]); moved.setPastJobLookup(() => past);
      const r2: any = await dispatchTool(moved)({ agent: 'opencode', task: 'go on', continueJob: 'job_old' } as any, {} as any);
      expect(r2).toMatchObject({ success: false, error: expect.stringMatching(/another agent/) });
      expect(dispatch).not.toHaveBeenCalled();
    });
  });

  it('a cancelled group member counts as back, so the rest of the group is still announced', async () => {
    dispatch.mockClear();
    dispatch.mockImplementationOnce((agent: string, task: string, cwd?: string, opts?: unknown) => ({ id: 'job_cancel', agent, task, cwd, opts, logFile: '/tmp/job.log' }));
    const { jobGroups } = await import('../job-groups');
    await dispatchTool(toolAgent())({ agent: 'opencode', task: 'review the UI', specialist: 'Code reviewer', group: 'pr 9' } as any, {} as any);
    const opts = dispatch.mock.calls[0]?.[3] as any;
    jobGroups.join('pr 9', 'job_other');
    opts.onSettled({ id: 'job_cancel', status: 'cancelled' });
    const combined = jobGroups.finish('job_other', 'backend report');
    expect(combined).toContain('All 2 parts of "pr 9" are back');
    expect(combined).toContain("The Code reviewer's part was cancelled before it finished.");
  });

  it('specialist dispatch passes no model or workers and says Handing that to', async () => {
    dispatch.mockClear();
    const result: any = await dispatchTool(toolAgent())({ agent: 'opencode', task: 'review this', specialist: 'the code reviewer' } as any, {} as any);
    expect(dispatch.mock.calls[0]?.[3]).toMatchObject({ specialist: { id: 'sp_review' } });
    expect(dispatch.mock.calls[0]?.[3]).not.toHaveProperty('model');
    expect(dispatch.mock.calls[0]?.[3]).not.toHaveProperty('workers');
    expect(result.result).toContain('Handing that to the Code reviewer');
  });
});
