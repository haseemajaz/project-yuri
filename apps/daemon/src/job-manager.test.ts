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
// Never spawn a real agy (or any CLI): the "not installed" path is all that is exercised
// here, and a spawn that slips through fails loudly instead of running the user's agent.
vi.mock('child_process', async (orig) => {
  const actual: any = await orig();
  const spawn = vi.fn(() => { throw new Error('tests must not spawn a real process'); });
  return { ...actual, spawn, default: { ...actual, spawn } };
});
vi.mock('./system-path', async (orig) => {
  const actual: any = await orig();
  return { ...actual, findExecutable: vi.fn(() => null) };
});
vi.mock('./tools/git-tools', () => ({
  gitStatusEntries: vi.fn().mockResolvedValue([]),
  changedSince: vi.fn().mockReturnValue([]),
}));

import { opencodeBrain } from './brain/opencode-brain';
import { JobManager } from './job-manager';
import { agyBlockedMessage } from './job-progress';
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

describe('JobManager antigravity', () => {
  it('refuses up front when agy is not on PATH, so no job is announced', () => {
    const jm = new JobManager();
    const onComplete = vi.fn();
    jm.onComplete = onComplete;
    expect(() => jm.dispatch('antigravity', 'do a thing')).toThrow("agy isn't installed (or not on PATH).");
    expect(jm.list().length).toBe(0);
    expect(onComplete).not.toHaveBeenCalled();
  });
});

describe('JobManager antigravity end callback', () => {
  it('fires onAgyJobEnd with the job id when the process closes, and on cancel/spawn error', async () => {
    const { EventEmitter } = await import('events');
    const cp = await import('child_process');
    const sp = await import('./system-path');
    (sp.findExecutable as any).mockReturnValue('/bin/agy');
    const mk = () => {
      const c: any = new EventEmitter();
      c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = undefined; c.unref = () => {};
      return c;
    };
    const jm = new JobManager();
    const ended = vi.fn();
    jm.onAgyJobEnd = ended;

    const c1 = mk();
    (cp.spawn as any).mockReturnValueOnce(c1);
    const j1 = jm.dispatch('antigravity', 'a');
    c1.emit('close', 0, null);
    expect(ended).toHaveBeenLastCalledWith(j1.id);

    const c2 = mk();
    (cp.spawn as any).mockReturnValueOnce(c2);
    const j2 = jm.dispatch('antigravity', 'b');
    c2.emit('error', Object.assign(new Error('x'), { code: 'ENOENT' }));
    expect(ended).toHaveBeenLastCalledWith(j2.id);

    const c3 = mk();
    c3.pid = 999999999;
    (cp.spawn as any).mockReturnValueOnce(c3);
    const j3 = jm.dispatch('antigravity', 'c');
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    jm.cancel(j3.id);
    kill.mockRestore();
    expect(ended).toHaveBeenLastCalledWith(j3.id);
  });

  it('fails a run that ended after a denied shell command, naming the hook state', async () => {
    const { EventEmitter } = await import('events');
    const cp = await import('child_process');
    const sp = await import('./system-path');
    (sp.findExecutable as any).mockReturnValue('/bin/agy');
    const c: any = new EventEmitter();
    c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.unref = () => {};
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const j = jm.dispatch('antigravity', 'run ls');
    c.stderr.emit('data', Buffer.from('a tool required the "command" permission\n'));
    c.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: '' } }) + '\n'));
    c.emit('close', 0, null);
    expect(j.status).toBe('failed');
    expect(j.error).toMatch(/Turn on 'Ask me before Antigravity runs commands'/);
  });
});

describe('JobManager antigravity blocked classification limits', () => {
  const run = async (stderr: string, result: object, code: number) => {
    const { EventEmitter } = await import('events');
    const cp = await import('child_process');
    const sp = await import('./system-path');
    (sp.findExecutable as any).mockReturnValue('/bin/agy');
    const c: any = new EventEmitter();
    c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.unref = () => {};
    (cp.spawn as any).mockReturnValueOnce(c);
    const j = new JobManager().dispatch('antigravity', 'x');
    c.stderr.emit('data', Buffer.from(stderr));
    c.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'result', result }) + '\n'));
    c.emit('close', code, null);
    return j;
  };
  const denied = 'a tool required the "command" permission\n';
  it('denied command + real answer containing "no output" stays completed', async () => {
    const j = await run(denied, { status: 'SUCCESS', response: 'The build produced no output on stderr, so it is clean.' }, 0);
    expect(j.status).toBe('completed');
  });
  it('denied command + quota error keeps the quota message', async () => {
    const j = await run(denied + 'RESOURCE_EXHAUSTED 429\n', { status: 'SUCCESS', response: '' }, 1);
    expect(j.status).toBe('failed');
    expect(j.error).toMatch(/out of quota/);
  });
  it('denied command + non-SUCCESS failure keeps its cause', async () => {
    const j = await run(denied, { status: 'ERROR', error: 'boom' }, 0);
    expect(j.error).not.toMatch(/Antigravity needed/);
  });
});

describe('JobManager antigravity real no-output notice', () => {
  it('exit 0 + denied command + the real agy notice fails with the blocked message', async () => {
    const { EventEmitter } = await import('events');
    const cp = await import('child_process');
    const sp = await import('./system-path');
    (sp.findExecutable as any).mockReturnValue('/bin/agy');
    const c: any = new EventEmitter();
    c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.unref = () => {};
    (cp.spawn as any).mockReturnValueOnce(c);
    const j = new JobManager().dispatch('antigravity', 'x');
    const notice = 'jetski: no output produced \u2014 a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json (e.g. command(<target>)). Alternatively, re-run with --dangerously-skip-permissions to auto-approve all tools.';
    c.stderr.emit('data', Buffer.from('a tool required the "command" permission\n'));
    c.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: notice } }) + '\n'));
    c.emit('close', 0, null);
    expect(j.status).toBe('failed');
    expect(j.error).toBe(agyBlockedMessage(false));
  });
});

describe('JobManager antigravity approvals wiring', () => {
  const fakeChild = async () => {
    const { EventEmitter } = await import('events');
    const c: any = new EventEmitter();
    c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.unref = () => {};
    return c;
  };
  const blockedRun = async (userDenied: boolean | null, installHook: boolean) => {
    const cp = await import('child_process');
    const sp = await import('./system-path');
    const hook = await import('./agy/approval-hook');
    (sp.findExecutable as any).mockReturnValue('/bin/agy');
    if (installHook) hook.install(home); else hook.remove(home);
    const c = await fakeChild();
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const unavailable = vi.fn();
    jm.onAgyApprovalsUnavailable = unavailable;
    if (userDenied !== null) jm.agyUserDenied = () => userDenied;
    const j = jm.dispatch('antigravity', 'x');
    const notice = 'jetski: no output produced \u2014 a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied.';
    c.stderr.emit('data', Buffer.from('a tool required the "command" permission\n'));
    c.stdout.emit('data', Buffer.from(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response: notice } }) + '\n'));
    c.emit('close', 0, null);
    return { j, unavailable };
  };

  it('blocked after the user denied a card: the "you denied" wording', async () => {
    const { j } = await blockedRun(true, true);
    expect(j.error).toBe(agyBlockedMessage(true, true));
  });
  it('blocked with no card raised: the "couldn\'t ask" wording', async () => {
    const { j } = await blockedRun(false, true);
    expect(j.error).toBe(agyBlockedMessage(true, false));
  });
  it('reports once per job that approvals are unavailable when the hook is installed but there is no endpoint', async () => {
    const { unavailable } = await blockedRun(false, true);
    expect(unavailable).toHaveBeenCalledTimes(1);
    expect(unavailable).toHaveBeenCalledWith(expect.any(String));
  });
  it('stays quiet when the hook is not installed', async () => {
    const { unavailable } = await blockedRun(false, false);
    expect(unavailable).not.toHaveBeenCalled();
  });
});
