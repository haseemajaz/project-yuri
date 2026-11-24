import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { AgyBrain, agyRunApprovals, formatEvent, AGY_THINK_DENIED, AGY_THINK_READ_TOOLS, type AgyExec } from './agy-brain';
import { agyBrainApprove } from './approve';
import type { AgyRunOptions, AgyRunResult, runAgy } from './run';
import { parseAgyLine, type AgyEvent, type AgyResultEvent } from './stream';
import { fixtureLines } from './test-fixtures';
import { hookEntry, AGY_HOOK_NAME } from '../../agy/approval-hook';
import { BrainRuns, type BrainRun } from '../runs';
import { RoutineGrants } from '../../routines/grants';
import { RunQuestions } from '../run-questions';
import { BrainTimeout, BrainUnavailable, type StageEvent, type ThinkRequest } from '../brain';
import { DECLINED_TEXT } from '../../job-progress';
import type { PermissionRequest } from '../permissions';

const CONV = '43d04c02-9d35-4e2c-a211-3a750c3b97d1';
const FLASH = { model: 'gemini-3.8-flash-low' };

let tmp: string;
let home: string;
let hooksFile: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-agy-brain-'));
  home = path.join(tmp, 'home');
  hooksFile = path.join(home, '.gemini', 'config', 'hooks.json');
  fs.mkdirSync(path.dirname(hooksFile), { recursive: true });
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const events = (name: string): AgyEvent[] => fixtureLines(name).map((l) => parseAgyLine(l)).filter((e): e is AgyEvent => !!e);
const resultOf = (evs: AgyEvent[]): AgyResultEvent | null => (evs.find((e) => e.type === 'result') as AgyResultEvent | undefined) ?? null;

interface Script {
  conv?: string;
  events?: AgyEvent[];
  result?: Partial<AgyRunResult>;
  /** Runs after the events, before the run ends (cards, files still in place). */
  during?: (o: AgyRunOptions) => Promise<void> | void;
  /** Wait for the run's abort signal, then end as agy does after SIGINT. */
  waitAbort?: boolean;
}

function fakeRun(scripts: Script[]) {
  const calls: AgyRunOptions[] = [];
  let i = 0;
  const fn = ((o: AgyRunOptions) => {
    calls.push(o);
    const s = scripts[Math.min(i++, scripts.length - 1)]!;
    const done = (async (): Promise<AgyRunResult> => {
      if (s.conv) o.onConversation?.(s.conv);
      for (const e of s.events ?? []) o.onEvent?.(e);
      await s.during?.(o);
      if (s.waitAbort) {
        await new Promise<void>((r) => (o.signal?.aborted ? r() : o.signal?.addEventListener('abort', () => r())));
        const result: AgyResultEvent = { type: 'result', conversationId: s.conv ?? '', status: 'ERROR', response: '', error: 'interrupted', usage: null };
        o.onEvent?.(result);
        return { kind: 'aborted', result, exitCode: 1, stderr: 'error: interrupted', softDenied: [] };
      }
      return { kind: 'done', result: resultOf(s.events ?? []), exitCode: 0, stderr: '', softDenied: [], ...s.result };
    })();
    return { done, interrupt: () => {} };
  }) as unknown as typeof runAgy;
  return { fn, calls };
}

function setup(o: { scripts?: Script[]; version?: string; exec?: AgyExec; hook?: boolean; endpoint?: boolean; now?: () => number } = {}) {
  if (o.hook !== false) fs.writeFileSync(hooksFile, JSON.stringify({ [AGY_HOOK_NAME]: hookEntry('/x/yuri-agy-approve', 150) }));
  const runs = new BrainRuns(path.join(tmp, 'runs.json'));
  const grants = new RoutineGrants();
  const record = vi.fn();
  // eslint-disable-next-line prefer-const
  let brain: AgyBrain;
  const approvals = agyRunApprovals({ runs, grants, activity: { record } as any, interrupt: (t) => brain.interrupt(t) });
  const questions = new RunQuestions();
  const fake = fakeRun(o.scripts ?? [{ conv: CONV, events: events('stream-think.jsonl') }]);
  const exec = o.exec ?? vi.fn<AgyExec>(async (_c, args) => (args[0] === '--version' ? { code: 0, stdout: `${o.version ?? '1.4.7'}\n` } : { code: 1, stdout: '' }));
  const briefFor = vi.fn(async (_r: BrainRun) => 'BRIEF');
  brain = new AgyBrain({
    runs, approvals, questions, hooksFile, briefFor, activity: { record } as any, run: fake.fn, exec,
    endpoint: () => (o.endpoint === false ? null : { url: 'http://127.0.0.1:4198/mcp', baseUrl: 'http://127.0.0.1:4198', token: 'BRIDGE' }),
    runsDir: path.join(tmp, 'brain-runs'), nodePath: process.execPath,
    ...(o.now ? { now: o.now } : {}),
  });
  const cards: PermissionRequest[] = [];
  brain.onPermission = (p) => cards.push(p);
  const approve = agyBrainApprove({ runs, approvals });
  return { brain, runs, grants, record, approvals, questions, fake, exec, briefFor, cards, approve };
}

const thinkReq = (extra: Partial<ThinkRequest> = {}): ThinkRequest => ({
  task: 'say hi', prompt: 'say hi', timeoutMs: 60_000, profile: 'readonly', workers: [], model: FLASH, trace: [], ...extra,
});

const flush = () => new Promise((r) => setImmediate(r));
async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
}

describe('AgyBrain.attemptThink', () => {
  it('runs kind think in a Yuri-owned workspace, plan mode, returns the response; session bound, run ended, files gone', async () => {
    let seen: { cwd: string; mcp: any; mcpMode: number; hooks: any; run: BrainRun | undefined } | null = null;
    const s = setup({
      scripts: [{
        conv: CONV, events: events('stream-think.jsonl'),
        during: (o) => {
          const mcpFile = path.join(o.cwd, '.agents', 'mcp_config.json');
          seen = {
            cwd: o.cwd, mcp: JSON.parse(fs.readFileSync(mcpFile, 'utf8')), mcpMode: fs.statSync(mcpFile).mode & 0o777,
            hooks: JSON.parse(fs.readFileSync(path.join(o.cwd, '.agents', 'hooks.json'), 'utf8')),
            run: s.runs.bySession(CONV),
          };
        },
      }],
    });
    const out = await s.brain.attemptThink(thinkReq());
    expect(out).toEqual({ text: 'Hi! How can I help you today?\n', sessions: [CONV] });

    const call = s.fake.calls[0]!;
    expect(call.argv[0]).toBe('agy');
    expect(call.argv).toEqual(expect.arrayContaining(['--mode', 'plan', '--model', 'gemini-3.8-flash-low', '--output-format', 'stream-json']));
    expect(call.argv).not.toContain('--effort');
    expect(call.argv[call.argv.indexOf('-p') + 1]).toBe('BRIEF\n\n## Your task\nsay hi');
    expect(call.env.YURI_AGY_JOB).toMatch(/^brain_[0-9a-f]{16}$/);
    expect(call.env).toMatchObject({ YURI_AGY_URL: 'http://127.0.0.1:4198', YURI_AGY_TOKEN: 'BRIDGE', AGENT_WATCH_SKIP: '1' });

    expect(seen!.cwd.startsWith(path.join(tmp, 'brain-runs'))).toBe(true);
    expect(fs.statSync(path.join(tmp, 'brain-runs')).mode & 0o777).toBe(0o700);
    const run = seen!.run!;
    expect(run).toMatchObject({ agent: 'agy', kind: 'think', cwd: seen!.cwd, title: 'say hi' });
    expect(seen!.mcp).toEqual({ mcpServers: { 'yuri-brain': { serverUrl: 'http://127.0.0.1:4198/mcp', headers: { Authorization: `Bearer ${run.token}` } } } });
    expect(seen!.mcpMode).toBe(0o600);
    expect(call.argv.join(' ')).not.toContain(run.token);
    const groups = seen!.hooks['yuri-think'].PreToolUse.map((g: any) => g.matcher);
    expect(groups).toEqual(['call_mcp_tool', ...AGY_THINK_DENIED, ...AGY_THINK_READ_TOOLS]);
    expect(AGY_THINK_READ_TOOLS).toEqual(expect.arrayContaining(['view_file', 'list_dir', 'grep_search', 'find_by_name']));
    expect(groups).not.toContain('run_command'); // the user's yuri-approvals hook asks for it

    expect(s.runs.byId(run.id)).toMatchObject({ state: 'done', sessionId: CONV });
    expect(s.runs.byToken(run.token)).toBeUndefined();
    expect(fs.existsSync(seen!.cwd)).toBe(false);
  });

  it('an aborted signal aborts the run, ends it interrupted and expires its cards (not "declined")', async () => {
    const s = setup({ scripts: [{ conv: CONV, waitAbort: true }] });
    const ac = new AbortController();
    const out = s.brain.attemptThink(thinkReq({ signal: ac.signal })).catch((e) => e);
    await until(() => s.fake.calls.length > 0);
    const call = s.fake.calls[0]!;
    expect(call.signal?.aborted).toBe(false);
    const run = s.runs.bySession(CONV)!;
    ac.abort();
    const err = await out;
    expect(call.signal?.aborted).toBe(true);
    expect(err).toBeInstanceOf(Error);
    expect(err.message).not.toBe(DECLINED_TEXT);
    expect(s.runs.byId(run.id)).toMatchObject({ state: 'interrupted' });
    expect(s.runs.byToken(run.token)).toBeUndefined();
  });

  it('SUCCESS with soft-denied tools: the answer, the denied tools in the trace and an Activity note', async () => {
    const evs = events('stream-softdeny.jsonl');
    const s = setup({ scripts: [{ conv: CONV, events: evs, result: { softDenied: ['mcp'] } }] });
    const req = thinkReq();
    const out = await s.brain.attemptThink(req);
    expect(out.text).toBe('');
    expect(req.trace.join('\n')).toContain('soft-denied (headless): mcp');
    expect(s.record).toHaveBeenCalledWith(expect.objectContaining({ kind: 'think', status: 'info' }));
  });

  it('a timeout racing a SUCCESS result still answers (result.status wins)', async () => {
    const s = setup({ scripts: [{ conv: CONV, events: events('stream-think.jsonl'), result: { kind: 'timeout' } }] });
    expect((await s.brain.attemptThink(thinkReq())).text).toContain('Hi!');
  });

  it('ERROR → Error(result.error), carrying its sessions; raw stderr never in the message', async () => {
    const result: AgyResultEvent = { type: 'result', conversationId: CONV, status: 'ERROR', response: '', error: 'tool loop broke', usage: null };
    const s = setup({ scripts: [{ conv: CONV, events: [result], result: { exitCode: 1, stderr: 'see https://accounts.google.com/o/oauth2?x=1' } }] });
    const req = thinkReq();
    const err = await s.brain.attemptThink(req).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(BrainUnavailable);
    expect(err.message).toBe('tool loop broke');
    expect(err.sessions).toEqual([CONV]);
    expect(req.trace.join('\n')).toContain('agy/gemini-3.8-flash-low: tool loop broke');
    expect(req.trace.join('\n')).not.toContain('accounts.google.com');
  });

  it('unavailable (not signed in, quota) → BrainUnavailable; model_unavailable → BrainUnavailable(modelUnavailable)', async () => {
    const auth = resultOf(events('stream-error.jsonl'))!;
    const quota: AgyResultEvent = { type: 'result', conversationId: '', status: 'ERROR', response: '', error: 'RESOURCE_EXHAUSTED: quota', usage: null };
    const model: AgyResultEvent = { type: 'result', conversationId: '', status: 'ERROR', response: '', error: 'invalid model selection (x)', usage: null };
    const s = setup({
      scripts: [
        { events: [auth], result: { exitCode: 1, stderr: 'Authentication required. Please visit https://accounts.google.com/x' } },
        { events: [quota], result: { exitCode: 3, stderr: 'AGY_ERROR: {"status":"RESOURCE_EXHAUSTED"}' } },
        { events: [model], result: { exitCode: 1 } },
      ],
    });
    const a = await s.brain.attemptThink(thinkReq()).catch((e) => e);
    expect(a).toBeInstanceOf(BrainUnavailable);
    expect(a.modelUnavailable).toBe(false);
    expect(a.message).not.toContain('accounts.google.com');
    const q = await s.brain.attemptThink(thinkReq()).catch((e) => e);
    expect(q).toBeInstanceOf(BrainUnavailable);
    expect(q.modelUnavailable).toBe(false);
    const m = await s.brain.attemptThink(thinkReq()).catch((e) => e);
    expect(m).toBeInstanceOf(BrainUnavailable);
    expect(m.modelUnavailable).toBe(true);
  });

  it('timeout with no result → BrainTimeout; timeoutMs and capMs are hard caps (the smaller wins)', async () => {
    const s = setup({ scripts: [{ conv: CONV, events: [], result: { kind: 'timeout', exitCode: 1 } }] });
    const err = await s.brain.attemptThink(thinkReq({ timeoutMs: 90_000, capMs: 30_000 })).catch((e) => e);
    expect(err).toBeInstanceOf(BrainTimeout);
    const call = s.fake.calls[0]!;
    expect(call.hardMs).toBe(30_000);
    expect(call.argv[call.argv.indexOf('--print-timeout') + 1]).toBe('30s');
  });

  it('R38: hard cap = min(max(timeoutMs, 240 s), capMs) → --print-timeout', async () => {
    const timeout = { conv: CONV, events: [], result: { kind: 'timeout', exitCode: 1 } };
    const s = setup({ scripts: [timeout, timeout, timeout] });
    await s.brain.attemptThink(thinkReq({ timeoutMs: 60_000 })).catch(() => {});
    await s.brain.attemptThink(thinkReq({ timeoutMs: 300_000 })).catch(() => {});
    await s.brain.attemptThink(thinkReq({ timeoutMs: 60_000, capMs: 100_000 })).catch(() => {});
    expect(s.fake.calls.map((c) => c.hardMs)).toEqual([240_000, 300_000, 100_000]);
    expect(s.fake.calls.map((c) => c.argv[c.argv.indexOf('--print-timeout') + 1])).toEqual(['240s', '300s', '100s']);
  });

  it('a model id agyArgv refuses → BrainUnavailable(modelUnavailable), nothing spawned, run ended', async () => {
    const s = setup();
    const err = await s.brain.attemptThink(thinkReq({ model: { model: '--dangerously-skip-permissions' } })).catch((e) => e);
    expect(err).toBeInstanceOf(BrainUnavailable);
    expect(err.modelUnavailable).toBe(true);
    expect(s.fake.calls).toHaveLength(0);
    expect(fs.readdirSync(path.join(tmp, 'brain-runs'))).toEqual([]);
  });

  it('a rejected approval: the run is interrupted and the think returns the declined text', async () => {
    const s = setup({
      scripts: [{
        conv: CONV, waitAbort: true,
        during: async (o) => {
          const decision = s.approve(o.env.YURI_AGY_JOB!, { toolCall: { name: 'run_command', args: { CommandLine: 'rm -rf build' } } });
          await until(() => s.cards.length === 1);
          await s.brain.replyPermission(s.cards[0]!.id, 'reject');
          expect(await decision).toMatchObject({ decision: 'deny' });
        },
      }],
    });
    const out = await s.brain.attemptThink(thinkReq());
    expect(out).toEqual({ text: DECLINED_TEXT, sessions: [CONV] });
    expect(s.cards[0]).toMatchObject({ kind: 'bash', target: 'rm -rf build', sessionId: CONV });
    expect(s.runs.bySession(CONV)?.state).toBe('interrupted');
  });
});

describe('AgyBrain.summarise', () => {
  it('throws BrainUnavailable("agy has no tool-free mode") and runs nothing', async () => {
    const s = setup();
    const err = await s.brain.summarise('x', 100, { model: FLASH }).catch((e) => e);
    expect(err).toBeInstanceOf(BrainUnavailable);
    expect(err.message).toBe('agy has no tool-free mode');
    expect(s.fake.calls).toHaveLength(0);
    expect(s.brain.capabilities.toolFreeRuns).toBe(false);
  });
});

describe('AgyBrain.runJob', () => {
  const project = () => {
    const d = path.join(tmp, 'project');
    fs.mkdirSync(d, { recursive: true });
    return d;
  };

  it('runs in the user folder with no Yuri tools written there; onSession fires on capture, after spawn', async () => {
    const order: string[] = [];
    const dir = project();
    const s = setup({ scripts: [{ conv: CONV, events: events('stream-tool.jsonl') }] });
    const spawnSpy = s.fake.fn;
    const out = await s.brain.runJob('touch it', dir, {
      model: { model: 'gemini-3.8-flash-high' }, jobId: 'j1',
      onSession: (id) => order.push(`session:${id}:${s.fake.calls.length}`),
    });
    expect(spawnSpy).toBeDefined();
    expect(out).toBe('done.');
    expect(order).toEqual([`session:${CONV}:1`]);
    const call = s.fake.calls[0]!;
    expect(call.cwd).toBe(dir);
    expect(call.argv).toEqual(expect.arrayContaining(['--mode', 'accept-edits']));
    expect(fs.readdirSync(dir)).toEqual([]);
    expect(s.runs.bySession(CONV)).toMatchObject({ kind: 'job', jobId: 'j1', cwd: dir, state: 'done' });
  });

  it('resumeSessionId → --conversation; a routine run is kind routine with its run id', async () => {
    const s = setup({ scripts: [{ conv: CONV, events: events('stream-think.jsonl') }] });
    await s.brain.runJob('again', project(), { model: FLASH, resumeSessionId: CONV, routineRunId: 'rr1' });
    const call = s.fake.calls[0]!;
    expect(call.argv[call.argv.indexOf('--conversation') + 1]).toBe(CONV);
    expect(s.runs.bySession(CONV)).toMatchObject({ kind: 'routine', routineRunId: 'rr1' });
  });

  it('a conversation id agyArgv refuses → a plain Error, nothing spawned', async () => {
    const s = setup();
    const err = await s.brain.runJob('x', project(), { model: FLASH, resumeSessionId: '-rf' }).catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(BrainUnavailable);
    expect(s.fake.calls).toHaveLength(0);
  });

  it('abort → AbortError; run interrupted', async () => {
    const ac = new AbortController();
    const s = setup({ scripts: [{ conv: CONV, waitAbort: true, during: () => { ac.abort(); } }] });
    const err = await s.brain.runJob('x', project(), { model: FLASH, signal: ac.signal }).catch((e) => e);
    expect(err.name).toBe('AbortError');
    expect(s.runs.bySession(CONV)?.state).toBe('interrupted');
  });

  it('a rejected approval → JobDeclined; ERROR → Error', async () => {
    const s = setup({
      scripts: [
        {
          conv: CONV, waitAbort: true,
          during: async (o) => {
            void s.approve(o.env.YURI_AGY_JOB!, { toolCall: { name: 'run_command', args: { CommandLine: 'make' } } });
            await until(() => s.cards.length === 1);
            await s.brain.replyPermission(s.cards[0]!.id, 'reject');
          },
        },
        { conv: 'c2', events: [{ type: 'result', conversationId: 'c2', status: 'ERROR', response: '', error: 'boom', usage: null }], result: { exitCode: 1 } },
      ],
    });
    const declined = await s.brain.runJob('x', project(), { model: FLASH }).catch((e) => e);
    expect(declined.name).toBe('JobDeclined');
    expect(declined.message).toBe(DECLINED_TEXT);
    const failed = await s.brain.runJob('y', project(), { model: FLASH }).catch((e) => e);
    expect(failed.name).toBe('Error');
    expect(failed.message).toBe('boom');
  });

  it('onProgress gets formatEvent lines and the text; never the tool output', async () => {
    const s = setup({ scripts: [{ conv: CONV, events: events('stream-tool.jsonl') }] });
    const seen: string[] = [];
    await s.brain.runJob('x', project(), { model: FLASH, onProgress: (t) => seen.push(t) });
    const last = seen.at(-1)!;
    expect(last.split('\n')).toEqual(['▸ started · gemini-3.8-flash-low', '→ run_command touch agy-ok-hold', 'done.', '▸ finished']);
    expect(seen.join('\n')).not.toContain('Command exited');
  });
});

describe('formatEvent', () => {
  it('maps init, tool steps and results; deltas are not lines', () => {
    const evs = events('stream-steperror.jsonl');
    expect(evs.map(formatEvent)).toEqual([
      '▸ started · gemini-3.8-flash-low', '→ run_command touch agy-no', "✗ run_command didn't run", null, '▸ finished',
    ]);
    expect(formatEvent(resultOf(events('stream-interrupted.jsonl'))!)).toBe('▸ ended: interrupted');
  });

  it('redacts and clips a long command', () => {
    const line = formatEvent({ type: 'step', conversationId: 'c', kind: 'tool', state: 'ACTIVE', tool: { name: 'run_command', parameters: { CommandLine: `curl -H "Authorization: Bearer abc123" ${'x'.repeat(300)}` } } })!;
    expect(line).not.toContain('abc123');
    expect(line.length).toBeLessThanOrEqual(122);
  });
});

describe('AgyBrain usage', () => {
  it('tokens booked with costUsd null; takeUsage once; reopenUsage clears the tombstone', async () => {
    const s = setup({ scripts: [{ conv: CONV, events: events('stream-tool.jsonl') }] });
    await s.brain.runJob('x', path.join(tmp), { model: FLASH });
    expect(s.brain.takeUsage([CONV])).toEqual({ costUsd: null, tokensIn: 22200, tokensOut: 47, tokensCache: 0 });
    expect(s.brain.takeUsage([CONV])).toBeNull();
    // A resumed run within the tombstone window: dropped unless reopened first.
    await s.brain.runJob('x', path.join(tmp), { model: FLASH, resumeSessionId: CONV });
    expect(s.brain.takeUsage([CONV])).toBeNull();
    s.brain.reopenUsage(CONV);
    await s.brain.runJob('x', path.join(tmp), { model: FLASH, resumeSessionId: CONV });
    expect(s.brain.takeUsage([CONV])?.tokensIn).toBe(22200);
  });
});

describe('AgyBrain.status', () => {
  it('agy --version ≥ 1.4.7 → ready (cached 10 min)', async () => {
    const s = setup({ version: '1.4.7' });
    const changes: string[] = [];
    s.brain.setOnStatusChange((st) => changes.push(st.state));
    await s.brain.warm();
    expect(s.brain.status).toMatchObject({ state: 'ready', agent: 'agy', version: '1.4.7' });
    await s.brain.attemptThink(thinkReq());
    expect((s.exec as any).mock.calls.filter((c: any[]) => c[1][0] === '--version')).toHaveLength(1);
    expect(changes).toEqual(['ready']);
  });

  it('1.4.6 → failed "Update Antigravity CLI"; a think is BrainUnavailable and spawns nothing', async () => {
    const s = setup({ version: '1.4.6' });
    await s.brain.warm();
    expect(s.brain.status).toMatchObject({ state: 'failed', detail: 'Update Antigravity CLI (agy update)' });
    const err = await s.brain.attemptThink(thinkReq()).catch((e) => e);
    expect(err).toBeInstanceOf(BrainUnavailable);
    expect(err.message).toMatch(/Update Antigravity CLI/);
    expect(s.fake.calls).toHaveLength(0);
  });

  it('ENOENT → failed "Antigravity CLI isn\'t installed"', async () => {
    const exec: AgyExec = async () => { throw Object.assign(new Error('spawn agy ENOENT'), { code: 'ENOENT' }); };
    const s = setup({ exec });
    await s.brain.warm();
    expect(s.brain.status).toMatchObject({ state: 'failed', detail: "Antigravity CLI isn't installed", binary: null });
  });

  it('capabilities: approvals shell-only with the hook installed, none without (re-checked on warm)', async () => {
    const s = setup({ hook: false });
    expect(s.brain.capabilities).toEqual({
      toolFreeRuns: false, approvals: 'none', yuriTools: false, chooseSessionId: false, reportsCost: false, persistsAlways: false,
      enforcedReadonly: false, auditedEdits: false,
    });
    fs.writeFileSync(hooksFile, JSON.stringify({ [AGY_HOOK_NAME]: hookEntry('/x/yuri-agy-approve', 150) }));
    await s.brain.warm();
    expect(s.brain.capabilities.approvals).toBe('shell-only');
  });
});

describe('AgyBrain models and terminal', () => {
  it('listModels from "agy models" (cached 1 h), no efforts (R5)', async () => {
    const exec = vi.fn<AgyExec>(async (_c, args) => args[0] === 'models'
      ? { code: 0, stdout: 'Fetching available models...\ngemini-3.8-flash-high\tGemini 3.8 Flash (High)\nclaude-opus-4-6-thinking\tClaude Opus 4.6 (Thinking)\n' }
      : { code: 0, stdout: '1.4.7' });
    const s = setup({ exec });
    const list = await s.brain.listModels();
    expect(list).toEqual([
      { model: 'gemini-3.8-flash-high', label: 'Gemini 3.8 Flash (High)', efforts: [] },
      { model: 'claude-opus-4-6-thinking', label: 'Claude Opus 4.6 (Thinking)', efforts: [] },
    ]);
    await s.brain.listModels();
    expect(exec.mock.calls.filter((c) => c[1][0] === 'models')).toHaveLength(1);
  });

  it('an expired model list is answered at once and refreshed in the background (agy models takes ~5 s)', async () => {
    let t = 0;
    let n = 0;
    let release: (() => void) | null = null;
    const exec = vi.fn<AgyExec>(async (_c, args) => {
      if (args[0] !== 'models') return { code: 0, stdout: '1.4.7' };
      n++;
      if (n > 1) await new Promise<void>((r) => { release = r; });
      return { code: 0, stdout: `m${n}\tModel ${n}\n` };
    });
    const s = setup({ exec, now: () => t });
    expect((await s.brain.listModels())?.map((m) => m.model)).toEqual(['m1']);
    t += 2 * 60 * 60_000;
    // Stale: the old list now, not after the slow refresh; one refresh at a time.
    expect((await s.brain.listModels())?.map((m) => m.model)).toEqual(['m1']);
    expect((await s.brain.listModels())?.map((m) => m.model)).toEqual(['m1']);
    expect(exec.mock.calls.filter((c) => c[1][0] === 'models')).toHaveLength(2);
    release!();
    await flush(); await flush();
    expect((await s.brain.listModels())?.map((m) => m.model)).toEqual(['m2']);
  });

  it('listModels → null when agy fails', async () => {
    const s = setup({ exec: async () => ({ code: 1, stdout: '' }) });
    expect(await s.brain.listModels()).toBeNull();
  });

  it('openInTerminalCommand → agy --conversation \'<id>\'; an id that is not plain → null', async () => {
    const s = setup();
    expect(await s.brain.openInTerminalCommand(CONV, '/x')).toEqual({ command: `agy --conversation '${CONV}'`, env: {} });
    expect(await s.brain.openInTerminalCommand("x'; rm -rf ~", '/x')).toBeNull();
    expect(await s.brain.openInTerminalCommand('-rf', '/x')).toBeNull();
  });

  it('a think session has no folder (its workspace is gone after the run) and no terminal command; a job keeps both', async () => {
    let during: unknown;
    const s = setup({
      scripts: [
        { conv: CONV, events: events('stream-think.jsonl'), during: async () => { during = await s.brain.sessionInfo(CONV); } },
        { conv: 'job-conv', events: events('stream-think.jsonl') },
      ],
    });
    await s.brain.attemptThink(thinkReq());
    expect(during).toEqual({ title: 'say hi' });
    expect(await s.brain.sessionInfo(CONV)).toEqual({ title: 'say hi' });
    expect(await s.brain.openInTerminalCommand(CONV, '/x')).toBeNull();
    // Cards still name the run's real folder (the workspace), as agy's own cwd.
    expect(s.runs.bySession(CONV)?.cwd.startsWith(path.join(tmp, 'brain-runs'))).toBe(true);
    await s.brain.runJob('j', tmp, { model: FLASH });
    expect(await s.brain.sessionInfo('job-conv')).toEqual({ directory: tmp, title: 'j' });
    expect(await s.brain.openInTerminalCommand('job-conv', tmp)).toEqual({ command: "agy --conversation 'job-conv'", env: {} });
  });
});

describe('AgyBrain sessions', () => {
  it('digestSession → final response + files from the write tools; session info, kind and workers from the run', async () => {
    const write: AgyEvent = { type: 'step', conversationId: CONV, kind: 'tool', state: 'ACTIVE', tool: { name: 'write_to_file', parameters: { TargetFile: 'src/a.ts', CodeContent: 'secret' } } };
    const view: AgyEvent = { type: 'step', conversationId: CONV, kind: 'tool', state: 'ACTIVE', tool: { name: 'view_file', parameters: { AbsolutePath: '/etc/hosts' } } };
    const evs = events('stream-tool.jsonl');
    const s = setup({ scripts: [{ conv: CONV, events: [evs[0]!, write, view, ...evs.slice(1)] }] });
    const dir = path.join(tmp, 'p');
    fs.mkdirSync(dir);
    await s.brain.runJob('build', dir, { model: FLASH, workers: ['claude'] as any });
    expect(await s.brain.digestSession(CONV, dir)).toEqual({ outcome: 'done.', files: [path.join(dir, 'src/a.ts')], compacted: false });
    expect(await s.brain.digestSession('nope', dir)).toBeNull();
    expect(s.brain.ownsSession(CONV)).toBe(true);
    expect(await s.brain.sessionInfo(CONV)).toEqual({ directory: dir, title: 'build' });
    expect(await s.brain.sessionKind(CONV)).toBe('job');
    expect(await s.brain.sessionWorkers(CONV)).toEqual(['claude']);
  });

  it('no file under ~/.gemini is read except config/hooks.json; nothing is written there', async () => {
    const gem = path.join(home, '.gemini');
    fs.mkdirSync(path.join(gem, 'antigravity-cli'), { recursive: true });
    fs.writeFileSync(path.join(gem, 'antigravity-cli', 'oauth.json'), '{"t":"x"}');
    fs.chmodSync(path.join(gem, 'antigravity-cli', 'oauth.json'), 0o000); // any read would throw
    const snap = () => {
      const out: string[] = [];
      const walk = (d: string) => {
        for (const n of fs.readdirSync(d)) {
          const p = path.join(d, n);
          const st = fs.statSync(p);
          out.push(`${p}:${st.size}:${st.mtimeMs}`);
          if (st.isDirectory()) walk(p);
        }
      };
      walk(gem);
      return out.sort();
    };
    const s = setup({ scripts: [{ conv: CONV, events: events('stream-tool.jsonl') }] });
    const before = snap();
    await s.brain.warm();
    await s.brain.attemptThink(thinkReq());
    await s.brain.runJob('x', path.join(tmp), { model: FLASH });
    await s.brain.listModels();
    expect(snap()).toEqual(before);
    fs.chmodSync(path.join(gem, 'antigravity-cli', 'oauth.json'), 0o600);
  });
});

describe('AgyBrain live stages', () => {
  it('thinking/writing from agent_response, using_tool for tools, waiting_approval for a pending hook approval; no tool output', async () => {
    const stages: StageEvent[] = [];
    const write: AgyEvent = { type: 'step', conversationId: CONV, kind: 'tool', state: 'ACTIVE', tool: { name: 'replace_file_content', parameters: { TargetFile: '/p/a.ts', ReplacementContent: 'TOPSECRET' } } };
    const evs = events('stream-tool.jsonl');
    const s = setup({
      scripts: [{
        conv: CONV, events: [...evs.slice(0, -1), write], result: { result: resultOf(evs) },
        during: async (o) => {
          const d = s.approve(o.env.YURI_AGY_JOB!, { toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } });
          await until(() => s.cards.length === 1);
          await s.brain.replyPermission(s.cards[0]!.id, 'once');
          expect(await d).toEqual({ decision: 'auto_approve' });
          o.onEvent?.(evs.at(-1)!);
        },
      }],
    });
    await s.brain.attemptThink(thinkReq({ onStage: (st) => stages.push(st) }));
    expect(stages.map((x) => x.stage)).toEqual(['starting', 'thinking', 'using_tool', 'writing', 'thinking', 'using_tool', 'waiting_approval']);
    expect(stages[2]).toEqual({ stage: 'using_tool', detail: 'Running: touch agy-ok-hold', logLine: 'run_command touch agy-ok-hold' });
    expect(stages[5]).toEqual({ stage: 'using_tool', detail: 'Editing /p/a.ts', logLine: 'replace_file_content /p/a.ts' });
    const all = JSON.stringify(stages);
    expect(all).not.toContain('Command exited');
    expect(all).not.toContain('TOPSECRET');
    for (const st of stages) for (const t of [st.detail, st.logLine]) if (t) expect(t.length).toBeLessThanOrEqual(120);
  });

  it('a yuri_ask_user question → waiting_answer and onForm; the answer resolves it', async () => {
    const stages: StageEvent[] = [];
    const forms: string[] = [];
    let answer: string | undefined;
    const s = setup({
      scripts: [{
        conv: CONV, events: events('stream-think.jsonl').slice(0, 1),
        during: async () => {
          const run = s.runs.bySession(CONV)!;
          const p = s.brain.askUser(run, 'Which one?', ['A', 'B']);
          await flush();
          expect(s.brain.listForms()).toHaveLength(1);
          expect(await s.brain.replyForm(`yuri-form-${forms[0]}`, { 'Which one?': 'B' })).toBe(true);
          answer = await p;
        },
      }],
    });
    s.brain.onForm = (f) => forms.push(f.id);
    await s.brain.attemptThink(thinkReq({ onStage: (st) => stages.push(st) })).catch(() => {});
    expect(answer).toBe('B');
    expect(stages.map((x) => x.stage)).toContain('waiting_answer');
    expect(s.brain.ownsForm(`yuri-form-${forms[0]}`)).toBe(true);
  });
});

describe('think workspace hook script', () => {
  it('approves call_mcp_tool for the yuri server only (parsed JSON), denies edits and sub-agents, leaves the rest', async () => {
    let script = '';
    let ws = '';
    const s = setup({
      scripts: [{
        conv: CONV, events: events('stream-think.jsonl'),
        during: (o) => {
          const hooks = JSON.parse(fs.readFileSync(path.join(o.cwd, '.agents', 'hooks.json'), 'utf8'));
          const cmd: string = hooks['yuri-think'].PreToolUse[0].hooks[0].command;
          const file = /'([^']+\.cjs)'$/.exec(cmd)![1]!;
          ws = o.cwd;
          script = path.join(tmp, 'hook.cjs');
          fs.copyFileSync(file, script);
          expect(cmd.startsWith('ELECTRON_RUN_AS_NODE=1 ')).toBe(true);
        },
      }],
    });
    await s.brain.attemptThink(thinkReq());
    const run = (body: unknown) => execFileSync(process.execPath, [script], { input: JSON.stringify(body) }).toString();
    expect(run({ toolCall: { name: 'call_mcp_tool', args: { ServerName: 'yuri-brain', ToolName: 'yuri_recall', Arguments: {} } } })).toBe('{"decision":"auto_approve"}');
    expect(run({ toolCall: { name: 'call_mcp_tool', args: { ServerName: 'github', ToolName: 'x', Arguments: { ServerName: 'yuri-brain' } } } })).toBe('');
    // A user's own global `yuri` server is not hers: no decision (agy's headless default denies it).
    expect(run({ toolCall: { name: 'call_mcp_tool', args: { ServerName: 'yuri', ToolName: 'x' } } })).toBe('');
    expect(run({ toolCall: { name: 'call_mcp_tool', args: { ServerName: 'yuri-notch' } } })).toBe('');
    expect(JSON.parse(run({ toolCall: { name: 'write_to_file', args: {} } })).decision).toBe('deny');
    expect(JSON.parse(run({ toolCall: { name: 'invoke_subagent', args: {} } })).decision).toBe('deny');
    expect(run({ toolCall: { name: 'run_command', args: { CommandLine: 'ls' } } })).toBe('');
    expect(execFileSync(process.execPath, [script], { input: 'not json' }).toString()).toBe('');
  });

  it("the child env drops every Yuri and Gemini key (never Yuri's API key), keeping this run's own bridge vars", async () => {
    const set = { YURI_DAEMON_TOKEN: 'secret', YURI_AGY_TOKEN: 'STALE', GEMINI_API_KEY: 'g', GEMINI_KEYS: 'g2', GOOGLE_API_KEY: 'k', KEEP_ME: 'ok' };
    const saved: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(set)) { saved[k] = process.env[k]; process.env[k] = v; }
    try {
      const s = setup({ scripts: [{ conv: CONV, events: events('stream-think.jsonl') }] });
      await s.brain.attemptThink(thinkReq());
      const env = s.fake.calls[0]!.env;
      for (const k of ['YURI_DAEMON_TOKEN', 'GEMINI_API_KEY', 'GEMINI_KEYS', 'GOOGLE_API_KEY']) expect(env[k]).toBeUndefined();
      expect(env.YURI_AGY_TOKEN).toBe('BRIDGE');
      expect(env.KEEP_ME).toBe('ok');
      expect(env.AGENT_WATCH_SKIP).toBe('1');
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
  });

  it('with no endpoint a think still runs in its workspace, with no MCP config', async () => {
    let had = true;
    const s = setup({ endpoint: false, scripts: [{ conv: CONV, events: events('stream-think.jsonl'), during: (o) => { had = fs.existsSync(path.join(o.cwd, '.agents', 'mcp_config.json')); } }] });
    await s.brain.attemptThink(thinkReq());
    expect(had).toBe(false);
    expect(s.fake.calls[0]!.env.YURI_AGY_JOB).toBeUndefined();
  });
});

describe('think workspace hook: reads outside its own run', () => {
  it("denies reading another run's files under the runs dir; its own workspace and unrelated paths get no decision", async () => {
    let script = '';
    let ws = '';
    const runsDir = path.join(tmp, 'brain-runs');
    const s = setup({
      scripts: [{
        conv: CONV, events: events('stream-think.jsonl'),
        during: (o) => {
          ws = o.cwd;
          const hooks = JSON.parse(fs.readFileSync(path.join(o.cwd, '.agents', 'hooks.json'), 'utf8'));
          const file = /'([^']+\.cjs)'$/.exec(hooks['yuri-think'].PreToolUse[0].hooks[0].command)![1]!;
          script = path.join(tmp, 'hook.cjs');
          fs.copyFileSync(file, script);
        },
      }],
    });
    // Siblings: a Claude run's dir and another agy think's workspace, each holding a bearer.
    fs.mkdirSync(path.join(runsDir, 'run-sib', ''), { recursive: true });
    fs.writeFileSync(path.join(runsDir, 'run-sib', 'mcp.json'), '{}');
    await s.brain.attemptThink(thinkReq());
    const run = (body: unknown) => execFileSync(process.execPath, [script], { input: JSON.stringify(body) }).toString();
    const decision = (out: string) => (out ? JSON.parse(out).decision : '');
    const sibling = path.join(runsDir, 'run-sib', 'mcp.json');
    expect(decision(run({ toolCall: { name: 'view_file', args: { AbsolutePath: sibling } } }))).toBe('deny');
    expect(decision(run({ toolCall: { name: 'view_file', args: { AbsolutePath: path.join(runsDir, 'agy-other', '.agents', 'mcp_config.json') } } }))).toBe('deny');
    expect(decision(run({ toolCall: { name: 'list_dir', args: { DirectoryPath: runsDir } } }))).toBe('deny');
    expect(decision(run({ toolCall: { name: 'grep_search', args: { SearchPath: path.join(ws, '..'), Query: 'Bearer' } } }))).toBe('deny');
    expect(decision(run({ toolCall: { name: 'find_by_name', args: { SearchDirectory: '../run-sib', Pattern: '*.json' } } }))).toBe('deny');
    // Through the symlinked temp dir (/var → /private/var on macOS) too.
    expect(decision(run({ toolCall: { name: 'view_file', args: { AbsolutePath: fs.realpathSync(sibling) } } }))).toBe('deny');
    expect(decision(run({ toolCall: { name: 'view_file', args: { AbsolutePath: path.join(ws, '.agents', 'hooks.json') } } }))).toBe('');
    expect(decision(run({ toolCall: { name: 'list_dir', args: { DirectoryPath: ws } } }))).toBe('');
    expect(decision(run({ toolCall: { name: 'view_file', args: { AbsolutePath: '/etc/hosts' } } }))).toBe('');
    expect(decision(run({ toolCall: { name: 'grep_search', args: { SearchPath: path.join(tmp, 'project'), Query: 'x' } } }))).toBe('');

    // RA6: file URLs, ancestors of the runs dir, case, and failing closed.
    const runAs = (body: unknown, env: Record<string, string> = {}) =>
      execFileSync(process.execPath, [script], { input: JSON.stringify(body), env: { ...process.env, ...env } }).toString();
    expect(decision(run({ toolCall: { name: 'view_file', args: { AbsolutePath: `file://${sibling}` } } }))).toBe('deny');
    expect(decision(run({ toolCall: { name: 'view_file', args: { AbsolutePath: `file://${sibling.replace('run-sib', 'run%2Dsib')}` } } }))).toBe('deny');
    expect(decision(run({ toolCall: { name: 'grep_search', args: { SearchPath: tmp, Query: 'Bearer' } } }))).toBe('deny');
    expect(decision(run({ toolCall: { name: 'find_by_name', args: { SearchDirectory: '/', Pattern: 'mcp.json' } } }))).toBe('deny');
    expect(decision(run({ toolCall: { name: 'list_dir', args: { DirectoryPath: path.dirname(tmp) } } }))).toBe('deny');
    // `~` is an ancestor of the real runs dir (~/.yuri/brain-runs): here HOME is the runs dir's parent.
    expect(decision(runAs({ toolCall: { name: 'grep_search', args: { SearchPath: '~', Query: 'Bearer' } } }, { HOME: tmp }))).toBe('deny');
    expect(decision(runAs({ toolCall: { name: 'view_file', args: { AbsolutePath: '~/Brain-Runs/RUN-SIB/MCP.json' } } }, { HOME: tmp }))).toBe('deny');
    expect(decision(run({ toolCall: { name: 'view_file', args: { AbsolutePath: sibling.toUpperCase() } } }))).toBe('deny');
    expect(decision(run({ toolCall: { name: 'view_file', args: { AbsolutePath: path.join(ws, '.agents', 'HOOKS.json').replace('.agents', '.AGENTS') } } }))).toBe('');
    // A value the guard cannot read (a broken percent-escape) is denied, not waved through.
    const broken = JSON.parse(run({ toolCall: { name: 'view_file', args: { AbsolutePath: 'file:///%E0%A4%A' } } }));
    expect(broken.decision).toBe('deny');
    expect(broken.reason).toBeTruthy();
  }, 15_000);
});

describe('AgyBrain.shutdown', () => {
  /** A run whose group answers signals as `onSignal` says; `done` settles when it exits. */
  function signalRun(onSignal: (sig: string, exit: () => void) => void) {
    const signals: string[] = [];
    let started = 0;
    const fn = ((o: AgyRunOptions) => {
      started++;
      let exit!: () => void;
      const done = new Promise<AgyRunResult>((resolve) => {
        exit = () => resolve({ kind: 'aborted', result: null, exitCode: null, stderr: '', softDenied: [] });
      });
      o.onConversation?.(`conv-${started}`);
      return { done, interrupt: () => {}, signal: (sig: NodeJS.Signals) => { signals.push(sig); onSignal(sig, exit); } };
    }) as unknown as typeof runAgy;
    return { fn, signals, started: () => started };
  }

  function brainWith(fn: typeof runAgy) {
    const runs = new BrainRuns(path.join(tmp, 'runs.json'));
    // eslint-disable-next-line prefer-const
    let brain: AgyBrain;
    const approvals = agyRunApprovals({ runs, grants: new RoutineGrants(), activity: { record: vi.fn() } as any, interrupt: (t) => brain.interrupt(t) });
    brain = new AgyBrain({
      runs, approvals, hooksFile, briefFor: async () => '', run: fn, endpoint: () => null,
      exec: async () => ({ code: 0, stdout: '1.4.7' }), runsDir: path.join(tmp, 'brain-runs'),
    });
    return { brain, runs };
  }

  it('a run that ignores SIGINT gets SIGTERM, then SIGKILL after 6 s, before shutdown() resolves', async () => {
    const r = signalRun((sig, exit) => { if (sig === 'SIGKILL') exit(); });
    const { brain } = brainWith(r.fn);
    const job = brain.runJob('x', tmp, { model: FLASH }).catch((e) => e);
    await until(() => r.started() === 1);
    vi.useFakeTimers();
    let resolved = false;
    const p = brain.shutdown().then(() => { resolved = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(r.signals).toEqual(['SIGTERM']);
    await vi.advanceTimersByTimeAsync(5_999);
    expect(resolved).toBe(false);
    expect(r.signals).toEqual(['SIGTERM']);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(r.signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(resolved).toBe(true);
    vi.useRealTimers();
    expect((await job).name).toBe('AbortError');
  });

  it('a run that exits on SIGTERM resolves shutdown without SIGKILL', async () => {
    const r = signalRun((sig, exit) => { if (sig === 'SIGTERM') exit(); });
    const { brain } = brainWith(r.fn);
    const job = brain.runJob('x', tmp, { model: FLASH }).catch((e) => e);
    await until(() => r.started() === 1);
    vi.useFakeTimers();
    const p = brain.shutdown();
    await vi.advanceTimersByTimeAsync(0);
    await p;
    expect(r.signals).toEqual(['SIGTERM']);
    vi.useRealTimers();
    await job;
    await new Promise((res) => setTimeout(res, 10));
    expect(r.signals).toEqual(['SIGTERM']);
  });
});
