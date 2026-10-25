import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agyHookChanged, createCliBrains, type CliBrainsDeps } from './cli-brains';
import { BrainRuns, type BrainRun } from './runs';
import type { PermissionRequest } from './permissions';
import type { YuriForm } from './forms';

let tmp: string;
beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-cli-brains-')); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

function make(o: Partial<CliBrainsDeps> = {}) {
  const claudeRun = vi.fn(() => { throw new Error('tests must not spawn claude'); });
  const agyRun = vi.fn(() => { throw new Error('tests must not spawn agy'); });
  const deps: CliBrainsDeps = {
    runsFile: path.join(tmp, 'brain-runs.json'),
    runFilesDir: path.join(tmp, 'brain-runs'),
    claudeSettingsFile: path.join(tmp, 'claude-brain', 'settings.json'),
    agyHooksFile: path.join(tmp, 'hooks.json'),
    thinkDir: path.join(tmp, 'ws'),
    grants: { forRun: () => null },
    activity: { record: vi.fn() as never },
    endpoint: () => ({ url: 'http://127.0.0.1:1/mcp', token: 'shared', baseUrl: 'http://127.0.0.1:1' }),
    briefFor: async () => '',
    claude: { run: claudeRun as never, exec: async () => ({ code: 0, stdout: '2.1.310 (Claude Code)' }) },
    agy: { run: agyRun as never, exec: async () => ({ code: 0, stdout: 'agy 1.4.7' }), nodePath: process.execPath },
    ...o,
  };
  return { cli: createCliBrains(deps), claudeRun, agyRun };
}

const job = (runs: BrainRuns, agent: 'claude' | 'agy', sessionId: string | null = null): BrainRun =>
  runs.start({ agent, sessionId, kind: 'job', cwd: tmp, title: 't', workers: [] });

describe('createCliBrains', () => {
  it('restart sweep: runs left running are interrupted, their bearers dead, and leftover run dirs removed', () => {
    const file = path.join(tmp, 'brain-runs.json');
    const before = new BrainRuns(file);
    const left = job(before, 'claude', 'c-old');
    const dir = path.join(tmp, 'brain-runs');
    for (const d of ['run-abc', 'agy-def', 'keep-me']) fs.mkdirSync(path.join(dir, d), { recursive: true });
    fs.writeFileSync(path.join(dir, 'run-abc', 'mcp.json'), '{"Authorization":"Bearer dead"}');

    const { cli } = make();
    const swept = cli.sweep();
    expect(swept.map((r) => r.id)).toEqual([left.id]);
    expect(cli.runs.byId(left.id)?.state).toBe('interrupted');
    expect(cli.runs.byToken(left.token)).toBeUndefined();
    expect(fs.readdirSync(dir)).toEqual(['keep-me']);
    // The session still belongs to Claude (its folder and title survive), but nothing waits on it.
    expect(cli.claude.ownsSession('c-old')).toBe(true);
    expect(cli.claude.listPermissions()).toEqual([]);
    expect(cli.claude.listForms()).toEqual([]);
  });

  it('each brain asks its own questions: cq_c_ for Claude, cq_a_ for agy, owned by that brain only', () => {
    const { cli } = make();
    const forms: Array<[string, YuriForm]> = [];
    cli.claude.onForm = (f) => forms.push(['claude', f]);
    cli.agy.onForm = (f) => forms.push(['agy', f]);
    void cli.askUser(job(cli.runs, 'claude', 'c-1'), 'Which?', ['a', 'b']);
    void cli.askUser(job(cli.runs, 'agy', 'a-1'), 'Name?', undefined);
    expect(forms.map(([who]) => who)).toEqual(['claude', 'agy']);
    const [[, cf], [, af]] = forms;
    expect(cf.id).toMatch(/^cq_c_/);
    expect(af.id).toMatch(/^cq_a_/);
    expect(cli.claude.ownsForm(`yuri-form-${cf.id}`)).toBe(true);
    expect(cli.claude.ownsForm(`yuri-form-${af.id}`)).toBe(false);
    expect(cli.agy.ownsForm(`yuri-form-${af.id}`)).toBe(true);
    expect(cli.agy.ownsForm(`yuri-form-${cf.id}`)).toBe(false);
  });

  it("a reply the server already mapped to field names lands (agent_question_reply → answersFromQuestionReply)", async () => {
    const { cli } = make();
    let form!: YuriForm;
    cli.claude.onForm = (f) => { form = f; };
    const answer = cli.askUser(job(cli.runs, 'claude', 'c-2'), 'Which colour?', ['green', 'blue']);
    expect(await cli.claude.replyForm(`yuri-form-${form.id}`, { answer: 'blue' })).toBe(true);
    expect(await answer).toBe('blue');
  });

  it('an ended run asks nothing: no card is shown', async () => {
    const { cli } = make();
    const shown = vi.fn();
    cli.claude.onForm = shown;
    const r = job(cli.runs, 'claude', 'c-3');
    cli.runs.end(r.token, 'done');
    expect(await cli.askUser(r, 'Still there?', undefined)).toMatch(/ended/);
    expect(shown).not.toHaveBeenCalled();
  });

  it("approval_prompt: a Claude run's goes to Claude's cards (cperm_); an agy run has none", async () => {
    const { cli } = make();
    const cards: PermissionRequest[] = [];
    cli.claude.onPermission = (p) => cards.push(p);
    const r = job(cli.runs, 'claude', 'c-4');
    const pending = cli.approveTool(r, 'Write', { file_path: path.join(tmp, 'a.txt'), content: 'x' }, new AbortController().signal);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.id).toMatch(/^cperm_/);
    await cli.claude.replyPermission(cards[0]!.id, 'once');
    expect(await pending).toEqual({ allow: true });
    const a = await cli.approveTool(job(cli.runs, 'agy', 'a-4'), 'Write', {}, new AbortController().signal);
    expect(a.allow).toBe(false);
  });

  it("/agy/approve for brain_<run id>: an agy card (aperm_), withdrawn when the bridge hangs up", async () => {
    const { cli } = make();
    const cards: PermissionRequest[] = [];
    const resolved: Array<[string, string]> = [];
    cli.agy.onPermission = (p) => cards.push(p);
    cli.agy.onPermissionResolved = (id, reply) => resolved.push([id, reply]);
    const r = job(cli.runs, 'agy', 'a-5');
    const ac = new AbortController();
    const body = { toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } } };
    const pending = cli.agyApprove(`brain_${r.id}`, body, ac.signal);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ kind: 'bash', target: 'npm test' });
    expect(cards[0]!.id).toMatch(/^aperm_/);
    ac.abort();
    expect(await pending).toMatchObject({ decision: 'deny' });
    expect(resolved).toEqual([[cards[0]!.id, 'expired']]);
    // An unknown or Claude run id is denied without a card.
    expect(await cli.agyApprove(`brain_${job(cli.runs, 'claude').id}`, body)).toMatchObject({ decision: 'deny' });
    expect(cards).toHaveLength(1);
  });

  it('agy hook installed: only a chosen agy re-checks its status; otherwise the capability updates with no exec or status change', async () => {
    const exec = vi.fn(async () => ({ code: 0, stdout: 'agy 1.4.7' }));
    const { cli } = make({ agy: { run: vi.fn() as never, exec, nodePath: process.execPath } });
    const statuses = vi.fn();
    cli.agy.setOnStatusChange(statuses);
    expect(cli.agy.capabilities.approvals).toBe('none');
    fs.writeFileSync(path.join(tmp, 'hooks.json'), JSON.stringify({
      'yuri-approvals': { enabled: true, PreToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: '/x/bridge' }] }] },
    }));
    await agyHookChanged(cli, false);
    expect(cli.agy.capabilities.approvals).toBe('shell-only');
    expect(exec).not.toHaveBeenCalled();
    expect(statuses).not.toHaveBeenCalled();
    await agyHookChanged(cli, true);
    expect(exec).toHaveBeenCalledWith('agy', ['--version']);
  });

  it('shutdown gate: a Claude run still in setup when shutdown begins never spawns', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const { cli, claudeRun } = make({ briefFor: async () => { await held; return 'brief'; } });
    const p = cli.claude.runJob('Do it', tmp, { model: { model: 'sonnet' } });
    await new Promise((r) => setTimeout(r, 20));
    await cli.claude.shutdown();
    release();
    await expect(p).rejects.toThrow('shutting down');
    expect(claudeRun).not.toHaveBeenCalled();
    expect(fs.readdirSync(path.join(tmp, 'brain-runs'))).toEqual([]);
  });

  it('shutdown gate: an agy run still in setup when shutdown begins never spawns', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const { cli, agyRun } = make({ briefFor: async () => { await held; return ''; } });
    const p = cli.agy.runJob('Do it', tmp, { model: { model: 'gemini-3.8-flash-high' } });
    await new Promise((r) => setTimeout(r, 20));
    await cli.agy.shutdown();
    release();
    await expect(p).rejects.toThrow('shutting down');
    expect(agyRun).not.toHaveBeenCalled();
    expect([...cli.runs.sweepInterrupted()]).toEqual([]); // the run was ended, not left running
  });
});
