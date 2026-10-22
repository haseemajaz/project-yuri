// dispatch_subagent resolves a folder from the task when none is given, reached through ToolAgentImpl.
import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const dispatch = vi.fn((agent: string, _task: string, cwd?: string) => ({ id: 'job1', agent, cwd, logFile: '/x.log' }));
vi.mock('../job-manager', () => ({ jobManager: { dispatch: (...a: [string, string, string?]) => dispatch(...a) } }));
vi.mock('../brain/recall', () => ({ embedText: async () => null, gatherContext: async () => '' }));
vi.mock('@yuri/memory-engine', async (orig) => {
  const real: any = await orig();
  return { ...real, persistentMemory: { addMemory: () => ({}) } };
});

const { ToolAgentImpl } = await import('./tool-agent');

async function run(agent: InstanceType<typeof ToolAgentImpl>, args: Record<string, unknown>) {
  return agent.getRegistry().get('dispatch_subagent')!.handler(args as any, {} as any);
}

describe('dispatch_subagent folder', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-cwd-'));
  fs.mkdirSync(path.join(root, 'creamy-heaven'));
  const agent = new ToolAgentImpl();
  agent.setProjectDirsFn(() => [root]);

  it('runs in the project the task names when no folder is given', async () => {
    dispatch.mockClear();
    const r: any = await run(agent, { agent: 'opencode', task: 'Scan the creamy-heaven project' });
    expect(r.success).toBe(true);
    expect(dispatch.mock.calls[0][2]).toBe(path.join(root, 'creamy-heaven'));
  });

  it('keeps no folder (default workspace) for an unknown name', async () => {
    dispatch.mockClear();
    await run(agent, { agent: 'opencode', task: 'analyze nothing-here' });
    expect(dispatch.mock.calls[0][2]).toBeUndefined();
  });

  it('keeps a given folder', async () => {
    dispatch.mockClear();
    await run(agent, { agent: 'opencode', task: 'creamy-heaven', workingDir: root });
    expect(dispatch.mock.calls[0][2]).toBe(root);
  });

  it('drops a nonexistent explicit folder instead of restoring it', async () => {
    dispatch.mockClear();
    await run(agent, { agent: 'opencode', task: 'analyze nothing-here', workingDir: path.join(root, 'does-not-exist') });
    expect(dispatch.mock.calls[0][2]).toBeUndefined();
  });
});
