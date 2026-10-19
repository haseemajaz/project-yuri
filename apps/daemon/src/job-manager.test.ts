import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as path from 'path';

// Keep jobs/workspace writes out of the real ~/.yuri.
const home = vi.hoisted(() => `${process.env.TMPDIR || '/tmp'}/yuri-jobmgr-test-${process.pid}`);
vi.mock('os', async (orig) => {
  const actual: any = await orig();
  const patched = { ...actual, homedir: () => home };
  return { ...patched, default: patched };
});
vi.mock('./brain/opencode-brain', () => ({ opencodeBrain: { runJob: vi.fn() } }));
vi.mock('./tools/git-tools', () => ({
  gitStatusEntries: vi.fn().mockResolvedValue([]),
  changedSince: vi.fn().mockReturnValue([]),
}));

import { opencodeBrain } from './brain/opencode-brain';
import { JobManager } from './job-manager';
import { composeAgentPrompt } from './projects/agent-brief';

const runJob = opencodeBrain.runJob as unknown as ReturnType<typeof vi.fn>;
const workspace = path.join(home, '.yuri', 'workspace');
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('JobManager routine jobs', () => {
  let jm: JobManager;
  let onComplete: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    runJob.mockReset();
    jm = new JobManager();
    onComplete = vi.fn();
    jm.onComplete = onComplete;
  });

  it('routine job runs as plan with a 10-min timeout', () => {
    runJob.mockReturnValue(new Promise(() => {}));
    const onSettled = vi.fn();
    const job = jm.dispatch('opencode', 'Routine · Brief', undefined, {
      prompt: 'P', opencodeAgent: 'plan', timeoutMs: 600_000, origin: 'routine', onSettled,
    });
    expect(runJob).toHaveBeenCalledWith('P', workspace, expect.objectContaining({ agent: 'plan', timeoutMs: 600_000 }));
    expect(job.origin).toBe('routine');
    expect(job.task).toBe('Routine · Brief');
  });

  it('routine job reports full text via onSettled and not onComplete', async () => {
    const text = 'x'.repeat(2000);
    runJob.mockResolvedValue(text);
    const onSettled = vi.fn();
    const job = jm.dispatch('opencode', 'R', undefined, { prompt: 'P', origin: 'routine', onSettled });
    await flush();
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0][1]).toHaveLength(2000);
    expect(onComplete).not.toHaveBeenCalled();
    expect(job.status).toBe('completed');
  });

  it('failed routine job settles with error', async () => {
    runJob.mockRejectedValue(new Error('timed out after 10 min'));
    const onSettled = vi.fn();
    const job = jm.dispatch('opencode', 'R', undefined, { prompt: 'P', origin: 'routine', onSettled });
    await flush();
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith(job, '');
    expect(job.status).toBe('failed');
    expect(job.error).toContain('timed out');
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('cancel settles a routine job', async () => {
    runJob.mockImplementation((_p: string, _c: string, o: any) => new Promise((_, rej) => {
      o.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }));
    const onSettled = vi.fn();
    const job = jm.dispatch('opencode', 'R', undefined, { prompt: 'P', origin: 'routine', onSettled });
    expect(jm.cancel(job.id)).toBe(true);
    await flush();
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled.mock.calls[0][0].status).toBe('cancelled');
    expect(onSettled.mock.calls[0][1]).toBe('');
  });

  it('passes onSession through to runJob', () => {
    runJob.mockReturnValue(new Promise(() => {}));
    const onSession = vi.fn();
    runJob.mockImplementation((_p: string, _c: string, o: any) => { o.onSession('ses_1'); return new Promise(() => {}); });
    const job = jm.dispatch('opencode', 'R', undefined, { prompt: 'P', origin: 'routine', onSession });
    expect(onSession).toHaveBeenCalledWith('ses_1');
    expect(job.sessionId).toBe('ses_1');
  });

  it('ordinary jobs are unchanged', async () => {
    runJob.mockResolvedValue('done');
    jm.dispatch('opencode', 'do a thing');
    expect(runJob).toHaveBeenCalledWith(composeAgentPrompt('do a thing'), workspace, expect.not.objectContaining({ agent: expect.anything() }));
    await flush();
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});
