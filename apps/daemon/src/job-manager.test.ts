import { describe, it, expect, vi, beforeEach, afterAll, onTestFinished } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

// Keep jobs/workspace writes out of the real ~/.yuri.
const home = vi.hoisted(() => `${process.env.TMPDIR || '/tmp'}/yuri-jobmgr-test-${process.pid}`);
vi.mock('os', async (orig) => {
  const actual: any = await orig();
  const patched = { ...actual, homedir: () => home };
  return { ...patched, default: patched };
});
vi.mock('./brain/opencode-brain', () => ({ opencodeBrain: { runJob: vi.fn(), takeUsage: vi.fn(() => null), reopenUsage: vi.fn() } }));
// Never spawn a real agy (or any CLI): the "not installed" path is all that is exercised
// here, and a spawn that slips through fails loudly instead of running the user's agent.
vi.mock('child_process', async (orig) => {
  const actual: any = await orig();
  const spawn = vi.fn(() => { throw new Error('tests must not spawn a real process'); });
  return { ...actual, spawn, default: { ...actual, spawn } };
});
vi.mock('./connectors/consumers', async (orig) => {
  const actual: any = await orig();
  return { ...actual, currentAgentMcp: vi.fn(() => null) };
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
import { brain as router } from './brain/brain-router';
import type { Brain } from './brain/brain';
import type { BrainId } from './brain/brain-choice';
import { RoutineGrants } from './routines/grants';
import { routineJobOptions } from './routines/runner';
import { JobManager, jobDeclined, routineJobOutcome } from './job-manager';
import { agyBlockedMessage } from './job-progress';
import { composeAgentPrompt } from './projects/agent-brief';

const runJob = opencodeBrain.runJob as unknown as ReturnType<typeof vi.fn>;
const reopenUsage = (opencodeBrain as any).reopenUsage as ReturnType<typeof vi.fn>;
const takeUsage = (opencodeBrain as any).takeUsage as ReturnType<typeof vi.fn>;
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

  it('dispatch with a specialist goes through the router even for agent claude', async () => {
    const run = { id: 'sp_1', name: 'Code reviewer', agent: 'claude', model: 'sonnet', effort: 'high', instructions: 'Review.', profile: 'readonly', folders: ['/tmp'], connectors: [], skills: [] } as const;
    const routed = vi.spyOn(router, 'runJob').mockImplementation(async (_task, _cwd, opts) => {
      opts?.onSession?.('claude_session');
      return 'done';
    });
    onTestFinished(() => routed.mockRestore());
    const onSpend = vi.fn();
    jm.onSpend = onSpend;
    const job = jm.dispatch('claude', 'Review this', '/tmp', { specialist: run } as any);
    expect(routed).toHaveBeenCalledWith(expect.any(String), '/tmp', expect.objectContaining({ specialist: run, jobId: job.id }));
    await flush();
    expect(job.viaBrain).toBe(true);
    expect(job.specialistId).toBe('sp_1');
    expect(job.specialistName).toBe(run.name);
    expect(onSpend).toHaveBeenCalledWith(expect.objectContaining({ specialistId: 'sp_1' }));
  });

  it("a routine pinned to a brain goes through the router with that brain and model, and still runs as plan", () => {
    const routed = vi.spyOn(router, 'runJob').mockImplementation(() => new Promise(() => {}));
    onTestFinished(() => routed.mockRestore());
    const grants = new RoutineGrants();
    const opts = routineJobOptions(
      { label: 'Routine · Brief', prompt: 'P', allowChanges: false, timeoutMs: 600_000, routineRunId: 'run_1', agent: 'claude', model: 'opus' },
      grants, () => {},
    );
    const job = jm.dispatch('opencode', 'Routine · Brief', undefined, opts);
    expect(job.viaBrain).toBe(true);
    expect(routed).toHaveBeenCalledWith('P', workspace, expect.objectContaining({
      pinBrain: 'claude', pinModel: 'opus', agent: 'plan', profile: 'readonly', routineRunId: 'run_1',
    }));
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

  it('reports spend when a job settles: label is the task first line, source follows origin', async () => {
    const usage = { costUsd: 0.2, tokensIn: 5, tokensOut: 1, tokensCache: 0 };
    takeUsage.mockReturnValue(usage);
    runJob.mockImplementation((_p: string, _c: string, o: any) => { o.onSession('ses_9'); return Promise.resolve('ok'); });
    const onSpend = vi.fn();
    jm.onSpend = onSpend;
    const job = jm.dispatch('opencode', 'Tidy notes\nmore detail', undefined, { prompt: 'P', brief: 'PROJECT CONTEXT' });
    await flush();
    expect(takeUsage).toHaveBeenCalledWith(['ses_9']);
    expect(onSpend).toHaveBeenCalledTimes(1);
    expect(onSpend).toHaveBeenCalledWith(expect.objectContaining({ source: 'job', agent: 'opencode', refId: job.id, label: 'Tidy notes', usage }));
    takeUsage.mockReturnValue(null);
  });

  it('reopens the usage tally for a resumed session before the run starts', async () => {
    const order: string[] = [];
    reopenUsage.mockImplementation(() => { order.push('reopen'); });
    runJob.mockImplementation((_p: string, _c: string, o: any) => { order.push('run'); o.onSession('ses_old'); return Promise.resolve('ok'); });
    takeUsage.mockReturnValue({ costUsd: 1, tokensIn: 1, tokensOut: 1, tokensCache: 0 });
    const onSpend = vi.fn();
    jm.onSpend = onSpend;
    jm.dispatch('opencode', 'again', undefined, { prompt: 'P', resume: { sessionId: 'ses_old', fromJob: 'job_x' } } as any);
    await flush();
    expect(reopenUsage).toHaveBeenCalledWith('ses_old');
    expect(order).toEqual(['reopen', 'run']);
    expect(takeUsage).toHaveBeenCalledWith(['ses_old']);
    expect(onSpend.mock.calls[0][0].usage).not.toBeNull();
    takeUsage.mockReturnValue(null);
  });

  it('reports spend for a failed routine run too', async () => {
    runJob.mockImplementation((_p: string, _c: string, o: any) => { o.onSession('ses_r'); return Promise.reject(new Error('boom')); });
    const onSpend = vi.fn();
    jm.onSpend = onSpend;
    jm.dispatch('opencode', 'R', undefined, { prompt: 'P', origin: 'routine', onSettled: vi.fn() });
    await flush();
    expect(onSpend).toHaveBeenCalledTimes(1);
    expect(onSpend.mock.calls[0][0]).toMatchObject({ source: 'routine', usage: null });
  });

  it('records nothing for an opencode job cancelled before it had a session', async () => {
    runJob.mockImplementation((_p: string, _c: string, o: any) => new Promise((_, rej) => {
      o.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }));
    const onSpend = vi.fn();
    jm.onSpend = onSpend;
    const job = jm.dispatch('opencode', 'never ran', undefined, { prompt: 'P' });
    jm.cancel(job.id);
    await flush();
    expect(job.status).toBe('cancelled');
    expect(onSpend).not.toHaveBeenCalled();
  });

  it('passes onSession through to runJob', () => {
    runJob.mockReturnValue(new Promise(() => {}));
    const onSession = vi.fn();
    runJob.mockImplementation((_p: string, _c: string, o: any) => { o.onSession('ses_1'); return new Promise(() => {}); });
    const job = jm.dispatch('opencode', 'R', undefined, { prompt: 'P', origin: 'routine', onSession });
    expect(onSession).toHaveBeenCalledWith('ses_1');
    expect(job.sessionId).toBe('ses_1');
  });

  it('passes the profile, workers and its own id to runJob', () => {
    runJob.mockReturnValue(new Promise(() => {}));
    const job = jm.dispatch('opencode', 'R', undefined, { prompt: 'P', opencodeAgent: 'plan', profile: 'routine-allow', workers: ['claude'] });
    expect(runJob).toHaveBeenCalledWith('P', workspace, expect.objectContaining({ agent: 'plan', profile: 'routine-allow', workers: ['claude'], jobId: job.id }));
  });

  it("passes a routine run's id to runJob", () => {
    runJob.mockReturnValue(new Promise(() => {}));
    jm.dispatch('opencode', 'R', undefined, { prompt: 'P', origin: 'routine', profile: 'readonly', routineRunId: 'run_7' });
    expect(runJob).toHaveBeenCalledWith('P', workspace, expect.objectContaining({ profile: 'readonly', routineRunId: 'run_7' }));
  });

  it('a job declined by the user ends as cancelled, not failed', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    runJob.mockRejectedValue(Object.assign(new Error('You declined, so I stopped.'), { name: 'JobDeclined' }));
    const onSettled = vi.fn();
    const outputs: string[] = [];
    jm.onOutput = (_id, text) => { outputs.push(text); };
    const job = jm.dispatch('opencode', 'edit it', undefined, { onSettled });
    await flush();
    expect(job.status).toBe('cancelled');
    expect(job.error).toBe('You declined, so I stopped.');
    expect(outputs.at(-1)).toBe('■ You declined, so I stopped.');
    expect(onComplete).toHaveBeenCalledWith(job, 'You declined, so I stopped.');
    expect(onSettled).toHaveBeenCalledWith(job, 'You declined, so I stopped.');
    log.mockRestore();
  });

  it('a declined routine run settles without the generic announcement', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    runJob.mockRejectedValue(Object.assign(new Error('You declined, so I stopped.'), { name: 'JobDeclined' }));
    const onSettled = vi.fn();
    const job = jm.dispatch('opencode', 'R', undefined, { prompt: 'P', origin: 'routine', onSettled });
    await flush();
    expect(job.status).toBe('cancelled');
    expect(onSettled).toHaveBeenCalledWith(job, 'You declined, so I stopped.');
    expect(onComplete).not.toHaveBeenCalled();
    // The routine bridge (server.ts startRoutineJob) resolves it as an ordinary result.
    expect(jobDeclined(job)).toBe(true);
    expect(routineJobOutcome(job, onSettled.mock.calls[0][1])).toEqual({ ok: true, text: 'You declined, so I stopped.' });
    log.mockRestore();
  });

  it('routineJobOutcome: completed resolves, declined resolves with its text, the rest reject', () => {
    expect(routineJobOutcome({ status: 'completed' }, 'done')).toEqual({ ok: true, text: 'done' });
    expect(routineJobOutcome({ status: 'cancelled', error: 'You declined, so I stopped.' }, '')).toEqual({ ok: true, text: 'You declined, so I stopped.' });
    expect(routineJobOutcome({ status: 'cancelled' }, '')).toEqual({ ok: false, error: 'cancelled' });
    expect(routineJobOutcome({ status: 'cancelled', error: 'Cancelled (or timed out).' }, '')).toEqual({ ok: false, error: 'Cancelled (or timed out).' });
    expect(routineJobOutcome({ status: 'failed', error: 'timed out after 10 min' }, '')).toEqual({ ok: false, error: 'timed out after 10 min' });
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

describe('JobManager dispatchAndWait', () => {
  const mkChild = async () => {
    const { EventEmitter } = await import('events');
    const c: any = new EventEmitter();
    c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = undefined; c.unref = () => {};
    return c;
  };
  const line = (o: unknown) => Buffer.from(JSON.stringify(o) + '\n');

  it('dispatchAndWait resolves with the final text', async () => {
    const cp = await import('child_process');
    const c = await mkChild();
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const onComplete = vi.fn();
    jm.onComplete = onComplete;
    const p = jm.dispatchAndWait('claude', 'tidy the repo', { parentSessionId: 'ses_9' });
    c.stdout.emit('data', line({ type: 'result', subtype: 'success', result: 'Tidied 3 files.' }));
    c.emit('close', 0, null);
    const r = await p;
    expect(r).toEqual({ ok: true, text: 'Tidied 3 files.', jobId: expect.stringMatching(/^job_/) });
    // The same job voice dispatch makes: listed, logged, announced.
    const job = jm.list().find((j) => j.id === r.jobId)!;
    expect(job.status).toBe('completed');
    expect(fs.readFileSync(job.logFile, 'utf8')).toContain('delegated from opencode session ses_9');
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('hands the started job to onDispatched once, before it settles', async () => {
    const cp = await import('child_process');
    const c = await mkChild();
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const onDispatched = vi.fn();
    const p = jm.dispatchAndWait('claude', 'tidy', { parentSessionId: 's', onDispatched });
    expect(onDispatched).toHaveBeenCalledTimes(1);
    expect(onDispatched.mock.calls[0][0]).toMatchObject({ agent: 'claude', task: 'tidy', status: 'running' });
    c.emit('close', 0, null);
    const r = await p;
    expect(onDispatched.mock.calls[0][0].id).toBe(r.jobId);
  });

  it('resolves not-ok when the job fails, and when the worker is missing', async () => {
    const cp = await import('child_process');
    const c = await mkChild();
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const p = jm.dispatchAndWait('claude', 'x', { parentSessionId: 's' });
    c.emit('close', 2, null);
    const r = await p;
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/failed/);

    const sp = await import('./system-path');
    (sp.findExecutable as any).mockReturnValue(null);
    const missing = await jm.dispatchAndWait('antigravity', 'x', { parentSessionId: 's' });
    expect(missing).toEqual({ ok: false, text: "agy isn't installed (or not on PATH).", jobId: '' });
  });

  it('gives up waiting at the cap with a still-running text, leaving the job running', async () => {
    const cp = await import('child_process');
    const c = await mkChild();
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const r = await jm.dispatchAndWait('claude', 'slow', { parentSessionId: 's', waitMs: 10 });
    expect(r).toMatchObject({ ok: true, running: true });
    expect(r.text).toMatch(/still running/);
    expect(r.text).toContain(r.jobId);
    expect(jm.list().find((j) => j.id === r.jobId)?.status).toBe('running');
  });

  it('a capped wait is a running outcome, not an error, and names the real cap', async () => {
    const cp = await import('child_process');
    const c = await mkChild();
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    vi.useFakeTimers();
    const p = jm.dispatchAndWait('claude', 'slow', { parentSessionId: 's', waitMs: 570_000 });
    vi.advanceTimersByTime(570_000);
    vi.useRealTimers();
    const r = await p;
    expect(r).toMatchObject({ ok: true, running: true });
    expect(r.text).toContain('9 min 30 s');
  });

  it('aborting the caller cancels the delegated job', async () => {
    const cp = await import('child_process');
    const c = await mkChild();
    c.pid = 999999998;
    (cp.spawn as any).mockReturnValueOnce(c);
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const jm = new JobManager();
    const ac = new AbortController();
    const p = jm.dispatchAndWait('claude', 'x', { parentSessionId: 's', signal: ac.signal });
    ac.abort();
    const r = await p;
    kill.mockRestore();
    expect(r.ok).toBe(false);
    expect(jm.list().find((j) => j.id === r.jobId)?.status).toBe('cancelled');
  });

  it('a synchronous spawn throw leaves no settler behind', async () => {
    const jm = new JobManager();
    const r = await jm.dispatchAndWait('claude', 'x', { parentSessionId: 's' });
    expect(r.ok).toBe(false);
    expect((jm as any).settlers.size).toBe(0);
  });

  it('a Claude Code job without the yuri MCP gets no permission-prompt tool', async () => {
    const cp = await import('child_process');
    const c = await mkChild();
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const p = jm.dispatchAndWait('claude', 'x', { parentSessionId: 's' });
    const args = (cp.spawn as any).mock.calls.at(-1)[1] as string[];
    expect(args).not.toContain('--permission-prompt-tool');
    expect(args).not.toContain('--mcp-config');
    c.emit('close', 0, null);
    await p;
  });

  it('a delegated Claude Code job keeps its --mcp-config', async () => {
    const cp = await import('child_process');
    const consumers = await import('./connectors/consumers');
    (consumers.currentAgentMcp as any).mockReturnValueOnce({ endpoint: { baseUrl: 'http://x', token: 't' }, claudeConfig: '/tmp/yuri-mcp-1/claude.json' });
    const c = await mkChild();
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const p = jm.dispatchAndWait('claude', 'use the inbox', { parentSessionId: 's' });
    const args = (cp.spawn as any).mock.calls.at(-1)[1] as string[];
    expect(args).toContain('--mcp-config');
    expect(args[args.indexOf('--mcp-config') + 1]).toBe('/tmp/yuri-mcp-1/claude.json');
    expect(args).toContain('--allowedTools');
    expect(args[args.indexOf('--permission-prompt-tool') + 1]).toBe('mcp__yuri__approval_prompt');
    // host is Claude Code's default (2.1.259+); passing it would fail every job on an older CLI.
    expect(args).not.toContain('--permission-prompts');
    // Its id rides the env, so the approval card can name the job (X-Yuri-Job in the shared config).
    const env = (cp.spawn as any).mock.calls.at(-1)[2].env as Record<string, string>;
    expect(env.YURI_JOB_ID).toMatch(/^job_/);
    c.emit('close', 0, null);
    await p;
  });
});

describe('JobManager CLI job spend', () => {
  const mkChild = async () => {
    const { EventEmitter } = await import('events');
    const c: any = new EventEmitter();
    c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = undefined; c.unref = () => {};
    return c;
  };
  const line = (o: unknown) => Buffer.from(JSON.stringify(o) + '\n');
  const result = { type: 'result', subtype: 'success', result: 'done', total_cost_usd: 0.38, usage: { input_tokens: 100, output_tokens: 50 } };

  it('a Claude job reports its result usage once on close, labelled by the task first line', async () => {
    const cp = await import('child_process');
    const c = await mkChild();
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const onSpend = vi.fn();
    jm.onSpend = onSpend;
    const job = jm.dispatch('claude', 'Tidy the repo\nmore detail', undefined, { brief: 'PROJECT CONTEXT' });
    c.stdout.emit('data', line(result));
    c.emit('close', 0, null);
    c.emit('close', 0, null);
    expect(onSpend).toHaveBeenCalledTimes(1);
    expect(onSpend).toHaveBeenCalledWith(expect.objectContaining({
      source: 'job', agent: 'claude', refId: job.id, label: 'Tidy the repo',
      usage: { costUsd: 0.38, tokensIn: 100, tokensOut: 50, tokensCache: 0 },
    }));
  });

  it('a delegated job records source delegated', async () => {
    const cp = await import('child_process');
    const c = await mkChild();
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const onSpend = vi.fn();
    jm.onSpend = onSpend;
    const p = jm.dispatchAndWait('claude', 'tidy', { parentSessionId: 'ses_9' });
    c.stdout.emit('data', line(result));
    c.emit('close', 0, null);
    await p;
    expect(onSpend).toHaveBeenCalledTimes(1);
    expect(onSpend.mock.calls[0][0].source).toBe('delegated');
  });

  it('a CLI that failed to spawn records nothing', async () => {
    const cp = await import('child_process');
    const c = await mkChild();
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const onSpend = vi.fn();
    jm.onSpend = onSpend;
    const job = jm.dispatch('claude', 'x');
    c.emit('error', Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }));
    c.emit('close', -2, null);
    expect(job.status).toBe('failed');
    expect(onSpend).not.toHaveBeenCalled();
  });

  it('a failed Claude job still records its tokens', async () => {
    const cp = await import('child_process');
    const c = await mkChild();
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const onSpend = vi.fn();
    jm.onSpend = onSpend;
    const job = jm.dispatch('claude', 'x');
    c.stdout.emit('data', line({ ...result, is_error: true }));
    c.emit('close', 1, null);
    expect(job.status).toBe('failed');
    expect(onSpend).toHaveBeenCalledTimes(1);
    expect(onSpend.mock.calls[0][0].usage.costUsd).toBe(0.38);
  });

  it('a cancelled job (already settled before close) is reported once', async () => {
    const cp = await import('child_process');
    const c = await mkChild();
    c.pid = 999999999;
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const onSpend = vi.fn();
    jm.onSpend = onSpend;
    const job = jm.dispatch('claude', 'x');
    c.stdout.emit('data', line(result));
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    jm.cancel(job.id);
    kill.mockRestore();
    c.emit('close', null, 'SIGTERM');
    expect(onSpend).toHaveBeenCalledTimes(1);
  });

  it('a Claude job with no result event records usage null', async () => {
    const cp = await import('child_process');
    const c = await mkChild();
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const onSpend = vi.fn();
    jm.onSpend = onSpend;
    jm.dispatch('claude', 'x');
    c.emit('close', 1, null);
    expect(onSpend).toHaveBeenCalledWith(expect.objectContaining({ usage: null }));
  });

  it('an agy job records the tokens of its result event, with an unknown cost', async () => {
    const cp = await import('child_process');
    const sp = await import('./system-path');
    (sp.findExecutable as any).mockReturnValue('/bin/agy');
    const c = await mkChild();
    (cp.spawn as any).mockReturnValueOnce(c);
    const jm = new JobManager();
    const onSpend = vi.fn();
    jm.onSpend = onSpend;
    jm.dispatch('antigravity', 'x');
    c.stdout.emit('data', line({ event: 'result', result: { status: 'SUCCESS', response: 'ok\n', usage: { input_tokens: 10880, output_tokens: 1, thinking_tokens: 0, cache_read_tokens: 0 } } }));
    c.emit('close', 0, null);
    expect(onSpend).toHaveBeenCalledTimes(1);
    expect(onSpend.mock.calls[0][0]).toEqual(expect.objectContaining({
      agent: 'antigravity', usage: { costUsd: null, tokensIn: 10880, tokensOut: 1, tokensCache: 0 },
    }));
    (sp.findExecutable as any).mockReturnValue(null);
  });
});

describe('JobManager: her own jobs follow the chosen brain', () => {
  /** A CLI brain as the router sees it; `runJob` is the test's to drive. */
  function fakeBrain(id: BrainId, usage: { costUsd: number | null; tokensIn: number; tokensOut: number; tokensCache: number }) {
    const sessions = new Set<string>();
    const b = {
      id,
      capabilities: { toolFreeRuns: id === 'claude', approvals: id === 'claude' ? 'cards' : 'shell-only', yuriTools: id === 'claude', chooseSessionId: id === 'claude', reportsCost: id === 'claude', persistsAlways: id === 'claude', enforcedReadonly: id === 'claude', auditedEdits: id === 'claude' },
      status: { state: 'ready', binary: id, agent: id },
      setOnStatusChange: () => {}, warm: async () => {}, shutdown: async () => {},
      attemptThink: vi.fn(), summarise: vi.fn(),
      runJob: vi.fn(),
      takeUsage: vi.fn((ids: string[]) => (ids.some((x) => sessions.has(x)) ? usage : null)),
      reopenUsage: vi.fn(),
      onSpend: null, onPermission: null, onPermissionResolved: null, onForm: null, onFormResolved: null,
      listPermissions: () => [], replyPermission: async () => ({ ok: false }),
      ownsPermission: () => false, ownsForm: () => false, ownsSession: (sid: string) => sessions.has(sid),
      listForms: () => [], replyForm: async () => false,
      sessionInfo: async () => null, sessionKind: async () => undefined, sessionWorkers: async () => [],
      digestSession: async () => null, openInTerminalCommand: async () => null, listModels: async () => null,
    };
    return { b: b as unknown as Brain & { runJob: ReturnType<typeof vi.fn> }, sessions };
  }
  const claude = fakeBrain('claude', { costUsd: 0.12, tokensIn: 40, tokensOut: 9, tokensCache: 0 });
  const agy = fakeBrain('agy', { costUsd: null, tokensIn: 300, tokensOut: 20, tokensCache: 0 });
  router.register(claude.b);
  router.register(agy.b);
  const use = (agent: BrainId) => router.configure({ choices: [{ agent, tiers: { deep: { model: agent === 'claude' ? 'sonnet' : 'gemini-3.8-flash-high' } } }], smartTiers: false });

  beforeEach(() => {
    runJob.mockReset();
    claude.b.runJob.mockReset();
    agy.b.runJob.mockReset();
  });
  afterAll(() => router.configure({ choices: [], smartTiers: false }));

  it('brain=claude: a job with no named worker runs ClaudeBrain.runJob; job.agent and spend agent are claude', async () => {
    use('claude');
    claude.b.runJob.mockImplementation((_t: string, _c: string, o: any) => {
      claude.sessions.add('c-1'); o.onSession('c-1'); o.onProgress('▸ started\n→ Read /w/a.ts'); return Promise.resolve('done');
    });
    const jm = new JobManager();
    const onSpend = vi.fn();
    const outputs: string[] = [];
    jm.onSpend = onSpend;
    jm.onOutput = (_id, text) => outputs.push(text);
    const job = jm.dispatch('opencode', 'Tidy the repo', undefined, { prompt: 'P' });
    expect(claude.b.runJob).toHaveBeenCalledWith('P', workspace, expect.objectContaining({ jobId: job.id, model: { model: 'sonnet' } }));
    expect(runJob).not.toHaveBeenCalled();
    expect(job.agent).toBe('claude');
    await flush();
    expect(job.status).toBe('completed');
    expect(job.sessionId).toBe('c-1');
    expect(outputs).toContain('▸ started\n→ Read /w/a.ts');
    expect(onSpend).toHaveBeenCalledTimes(1);
    expect(onSpend).toHaveBeenCalledWith(expect.objectContaining({ source: 'brain-job', agent: 'claude', refId: job.id, usage: { costUsd: 0.12, tokensIn: 40, tokensOut: 9, tokensCache: 0 } }));
  });

  it('brain=agy: job.agent is agy and its spend has tokens with a null cost', async () => {
    use('agy');
    agy.b.runJob.mockImplementation((_t: string, _c: string, o: any) => { agy.sessions.add('a-1'); o.onSession('a-1'); return Promise.resolve('ok'); });
    const jm = new JobManager();
    const onSpend = vi.fn();
    jm.onSpend = onSpend;
    const job = jm.dispatch('opencode', 'Look into it', undefined, { prompt: 'P' });
    await flush();
    expect(job.agent).toBe('agy');
    expect(onSpend).toHaveBeenCalledWith(expect.objectContaining({ source: 'brain-job', agent: 'agy', usage: { costUsd: null, tokensIn: 300, tokensOut: 20, tokensCache: 0 } }));
  });

  it('a failed brain job names its brain, not opencode', async () => {
    use('claude');
    claude.b.runJob.mockImplementation((_t: string, _c: string, o: any) => { o.onSession('c-2'); return Promise.reject(new Error('usage limit')); });
    const jm = new JobManager();
    const onComplete = vi.fn();
    jm.onComplete = onComplete;
    const job = jm.dispatch('opencode', 'X', undefined, { prompt: 'P' });
    await flush();
    expect(job.status).toBe('failed');
    expect(onComplete).toHaveBeenCalledWith(job, 'The Claude Code job failed: usage limit');
  });

  it('a named worker still runs the plain worker job, never the brain', () => {
    use('claude');
    const jm = new JobManager();
    // The worker path spawns the CLI (mocked to throw): the brain is not involved.
    expect(() => jm.dispatch('claude', 'Use Claude Code to fix it')).toThrow('tests must not spawn a real process');
    expect(claude.b.runJob).not.toHaveBeenCalled();
  });

  it('a routine run in allow mode never runs on agy (R39: its edits would miss the audit record)', async () => {
    use('agy');
    runJob.mockImplementation(() => Promise.resolve('done'));
    const grants = new RoutineGrants();
    const grant = grants.issue({ runId: 'rr_0', routineName: 'Tidy', expiresAt: Date.now() + 60_000 });
    const jm = new JobManager();
    const req = { label: 'Routine · Tidy', prompt: 'P', allowChanges: true, timeoutMs: 600_000, routineRunId: 'rr_0', grant };
    jm.dispatch('opencode', req.label, undefined, routineJobOptions(req, grants, () => {}));
    expect(agy.b.runJob).not.toHaveBeenCalled();
    await flush();
  });

  it("a routine run in allow mode binds its grant to the brain's session when the brain reports it after spawn", async () => {
    // A stand-in for a brain whose session id comes from its stream (as agy's does) but whose edits are audited.
    const caps = agy.b.capabilities as { auditedEdits: boolean };
    caps.auditedEdits = true;
    onTestFinished(() => { caps.auditedEdits = false; });
    use('agy');
    let report!: (sid: string) => void;
    agy.b.runJob.mockImplementation((_t: string, _c: string, o: any) => new Promise((res) => {
      report = (sid) => { agy.sessions.add(sid); o.onSession(sid); res('done'); };
    }));
    const grants = new RoutineGrants();
    const grant = grants.issue({ runId: 'rr_1', routineName: 'Tidy', expiresAt: Date.now() + 60_000 });
    const jm = new JobManager();
    const req = { label: 'Routine · Tidy', prompt: 'P', allowChanges: true, timeoutMs: 600_000, routineRunId: 'rr_1', grant };
    jm.dispatch('opencode', req.label, undefined, routineJobOptions(req, grants, () => {}));
    expect(agy.b.runJob).toHaveBeenCalledWith('P', workspace, expect.objectContaining({ profile: 'routine-allow', routineRunId: 'rr_1' }));
    expect(grants.forSession('conv-9')).toBeNull();
    report('conv-9'); // agy's conversation id, captured from its stream after the spawn
    expect(grants.forSession('conv-9')?.runId).toBe('rr_1');
    await flush();
  });
});
