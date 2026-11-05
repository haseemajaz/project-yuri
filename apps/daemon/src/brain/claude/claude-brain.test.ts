import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClaudeBrain, CLAUDE_CAPABILITIES, formatEvent, type ClaudeBrainDeps } from './claude-brain';
import type { ClaudeRunOptions, ClaudeRunResult, runClaude } from './run';
import type { ClaudeEvent, ClaudeResultEvent } from './stream';
import { BrainRuns, type BrainRun } from '../runs';
import { RunQuestions } from '../run-questions';
import { BrainTimeout, BrainUnavailable, type StageEvent, type ThinkRequest } from '../brain';
import { DECLINED_TEXT } from '../../job-progress';
import type { PermissionRequest } from '../permissions';
import type { TranscriptEntry } from '@yuri/agent-watch/node';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const USAGE = { costUsd: 0.012, tokensIn: 100, tokensOut: 20, tokensCache: 5 };

interface Call {
  o: ClaudeRunOptions;
  /** The run as the registry saw it while the process was running. */
  run: BrainRun | undefined;
  /** Files the run was started with, as they were on disk during the run. */
  files: { mcp?: string; brief?: string; settings?: string };
  interrupted: boolean;
  onInterrupt?: () => void;
  holds: number;
  releases: number;
  signals: string[];
  onSignal?: (sig: string) => void;
  /** Keep the process "alive" after finish (it exits only by exit() or a signal handler). */
  linger?: boolean;
  exit(): void;
  /** runClaude's R32 signal: the final text has waited 5 s for its result. */
  answerReady(text: string): void;
  emit(e: ClaudeEvent): void;
  finish(r?: Partial<ClaudeRunResult>): void;
}

const result = (r: Partial<ClaudeResultEvent> = {}): ClaudeResultEvent => ({
  type: 'result', ok: true, subtype: 'success', text: 'the answer', errors: [], usage: USAGE, sessionId: '', ...r,
});
const assistant = (text: string, toolUses: Array<{ name: string; input: unknown }> = [], parentToolUseId?: string): ClaudeEvent => ({
  type: 'assistant', text, toolUses: toolUses.map((t, i) => ({ id: `tu_${i}`, ...t })), ...(parentToolUseId ? { parentToolUseId } : {}),
});

/** A fake runClaude: each call is handed to `script`, which drives events and finishes the run. */
function fakeRunner(
  lookup: (token: string) => BrainRun | undefined,
  script: (c: Call) => void | Promise<void> = (c) => { c.emit(assistant('the answer')); c.finish({ result: result() }); },
) {
  const calls: Call[] = [];
  const run = ((o: ClaudeRunOptions) => {
    let resolve!: (r: ClaudeRunResult) => void;
    const done = new Promise<ClaudeRunResult>((r) => (resolve = r));
    const arg = (flag: string) => { const i = o.argv.indexOf(flag); return i >= 0 ? o.argv[i + 1] : undefined; };
    const read = (f?: string) => (f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : undefined);
    let settled = false;
    let markExited!: () => void;
    const exited = new Promise<void>((r) => (markExited = r));
    const c: Call = {
      o,
      run: (() => { const r = lookup(o.env.YURI_BRAIN_TOKEN ?? ''); return r ? { ...r } : undefined; })(),
      files: { mcp: read(arg('--mcp-config')), brief: read(arg('--append-system-prompt-file')), settings: read(arg('--settings')) },
      interrupted: false,
      holds: 0,
      releases: 0,
      signals: [],
      exit: () => markExited(),
      answerReady: (text) => o.onAnswerReady?.(text),
      emit: (e) => { if (!settled) o.onEvent?.(e); },
      // As runClaude does: a `result` reaches onEvent, then the run settles.
      finish: (r = {}) => {
        if (settled) return;
        if (r.result) o.onEvent?.(r.result);
        settled = true;
        resolve({ kind: 'done', result: null, exitCode: 0, stderr: '', ...r });
        if (!c.linger) markExited();
      },
    };
    calls.push(c);
    setTimeout(() => void script(c), 0);
    return {
      done,
      exited,
      interrupt() { c.interrupted = true; c.onInterrupt?.(); },
      hold() { c.holds++; },
      release() { c.releases++; },
      signal(sig: NodeJS.Signals) { c.signals.push(sig); c.onSignal?.(sig); },
    };
  }) as unknown as typeof runClaude;
  return { run, calls };
}

let tmp: string[] = [];
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const d of tmp) fs.rmSync(d, { recursive: true, force: true });
  tmp = [];
  vi.useRealTimers();
});

function setup(o: {
  script?: (c: Call) => void | Promise<void>;
  exec?: ClaudeBrainDeps['exec'];
  endpoint?: ClaudeBrainDeps['endpoint'];
  readTranscript?: ClaudeBrainDeps['readTranscript'];
  forRun?: (id: string) => unknown;
  now?: () => number;
  configuredModels?: () => string[];
} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-cbrain-'));
  tmp.push(dir);
  const runs = new BrainRuns(path.join(dir, 'runs.json'));
  const questions = new RunQuestions();
  const activity = { record: vi.fn() };
  const f = fakeRunner((t) => runs.byToken(t), o.script);
  const briefFor = vi.fn(async (r: BrainRun) => `BRIEF for ${r.kind}`);
  const deps: ClaudeBrainDeps = {
    runs,
    approvals: { grants: { forRun: (o.forRun ?? (() => undefined)) as any }, activity },
    questions,
    endpoint: o.endpoint ?? (() => ({ url: 'http://127.0.0.1:4198/mcp' })),
    dirs: { runFiles: path.join(dir, 'brain-runs'), settingsFile: path.join(dir, 'claude-brain', 'settings.json'), think: path.join(dir, 'ws') },
    briefFor,
    run: f.run,
    exec: o.exec ?? (async () => ({ code: 0, stdout: '2.1.310 (Claude Code)\n' })),
    ...(o.readTranscript ? { readTranscript: o.readTranscript } : {}),
    ...(o.now ? { now: o.now } : {}),
    ...(o.configuredModels ? { configuredModels: o.configuredModels } : {}),
  };
  const brain = new ClaudeBrain(deps);
  return { dir, runs, questions, activity, brain, calls: f.calls, briefFor, deps };
}

const think = (over: Partial<ThinkRequest> = {}): ThinkRequest => ({
  task: 'what is 2+2', prompt: 'CONTEXT\n\nwhat is 2+2', timeoutMs: 90_000, profile: 'readonly', workers: [],
  model: { model: 'haiku', effort: 'low' }, trace: [], ...over,
});

describe('judge', () => {
  it('returns usage reported by the result event', async () => {
    const { brain, calls } = setup();
    const result = await brain.judge('JSON only', { timeoutMs: 20_000, model: { model: 'haiku' } });
    expect(result.text).toBe('the answer');
    expect(result.usage).toEqual(USAGE);
    expect(calls[0]!.files.mcp).toBeUndefined();
    expect(calls[0]!.o.argv).toContain('--strict-mcp-config');
  });
});

const argAfter = (argv: string[], flag: string) => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; };

describe('ClaudeBrain basics', () => {
  it('capabilities match the lane constants', () => {
    const { brain } = setup();
    expect(brain.id).toBe('claude');
    expect(CLAUDE_CAPABILITIES).toEqual({ toolFreeRuns: true, approvals: 'cards', yuriTools: true, chooseSessionId: true, reportsCost: true, persistsAlways: true, enforcedReadonly: true, auditedEdits: true });
    expect(brain.capabilities).toBe(CLAUDE_CAPABILITIES);
  });
});

describe('attemptThink', () => {
  it('runs one think: kind think, argv per C2 with the tier model, token only in env; files cleaned and token ended', async () => {
    const s = setup();
    const req = think();
    const out = await s.brain.attemptThink(req);
    expect(out.text).toBe('the answer');
    expect(s.calls).toHaveLength(1);
    const c = s.calls[0]!;
    const argv = c.o.argv;
    expect(argv[0]).toBe('claude');
    expect(argv.slice(1, 2)).toEqual(['-p']);
    expect(argAfter(argv, '--model')).toBe('haiku');
    expect(argAfter(argv, '--effort')).toBe('low');
    const sid = argAfter(argv, '--session-id')!;
    expect(sid).toMatch(UUID_RE);
    expect(out.sessions).toEqual([sid]);
    expect(argAfter(argv, '--settings')).toBe(s.deps.dirs.settingsFile);
    // Claude refuses a --settings file that does not exist: an empty one is made first.
    expect(c.files.settings).toBe('{}\n');
    expect(argv).toContain('--permission-prompt-tool');
    expect(argv.slice(-2)).toEqual(['--', req.prompt]);
    expect(argv).not.toContain('--bare');
    // The run, while it ran: a think, with the session Yuri chose.
    expect(c.run).toMatchObject({ agent: 'claude', kind: 'think', sessionId: sid, state: 'running' });
    // The bearer is only in the env; the MCP config names it, and argv never holds it.
    const token = c.o.env.YURI_BRAIN_TOKEN!;
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(argv.join(' ')).not.toContain(token);
    expect(c.files.mcp).toContain('${YURI_BRAIN_TOKEN}');
    expect(c.files.mcp).not.toContain(token);
    expect(c.files.brief).toBe('BRIEF for think');
    expect(c.o.env.ECC_GATEGUARD).toBe('off');
    expect(c.o.env.YURI_JOB_ID).toBeUndefined();
    // Think caps: hard = max(timeoutMs, 240 s) (R38), idle 35 s.
    expect(c.o.hardMs).toBe(240_000);
    expect(c.o.idleMs).toBe(35_000);
    // Ended: token revoked, run files gone.
    expect(s.runs.byToken(token)).toBeUndefined();
    expect(s.runs.bySession(sid)?.state).toBe('done');
    expect(fs.readdirSync(s.deps.dirs.runFiles)).toEqual([]);
  });

  it('R38: hard cap = min(max(timeoutMs, 240 s), capMs)', async () => {
    const s = setup();
    await s.brain.attemptThink(think({ timeoutMs: 300_000 }));
    await s.brain.attemptThink(think({ timeoutMs: 90_000, capMs: 100_000 }));
    await s.brain.attemptThink(think({ timeoutMs: 90_000, capMs: 500_000 }));
    expect(s.calls.map((c) => c.o.hardMs)).toEqual([300_000, 100_000, 240_000]);
  });

  it('R37: the child env has no YURI_*, GEMINI_* or GOOGLE_API_KEY of the daemon\'s', async () => {
    const saved = { ...process.env };
    Object.assign(process.env, { GOOGLE_API_KEY: 'g-key', GEMINI_API_KEY: 'gm-key', YURI_DAEMON_TOKEN: 'd-tok', KEEP_ME: '1' });
    try {
      const s = setup();
      await s.brain.attemptThink(think());
      const env = s.calls[0]!.o.env;
      expect(env.GOOGLE_API_KEY).toBeUndefined();
      expect(env.GEMINI_API_KEY).toBeUndefined();
      expect(env.YURI_DAEMON_TOKEN).toBeUndefined();
      expect(env.KEEP_ME).toBe('1');
    } finally {
      for (const k of ['GOOGLE_API_KEY', 'GEMINI_API_KEY', 'YURI_DAEMON_TOKEN', 'KEEP_ME']) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  });

  it('capMs below timeoutMs is the hard cap', async () => {
    const s = setup();
    await s.brain.attemptThink(think({ timeoutMs: 90_000, capMs: 20_000 }));
    expect(s.calls[0]!.o.hardMs).toBe(20_000);
  });

  it('a null result after a final top-level text → the text, no usage', async () => {
    const s = setup({
      script: (c) => {
        c.emit(assistant('let me look', [{ name: 'Read', input: { file_path: '/a/b.ts' } }]));
        c.emit({ type: 'tool_result', id: 'tu_0', isError: false });
        c.emit(assistant('sub text', [], 'tu_0'));
        c.emit(assistant('final words'));
        c.finish({ result: null });
      },
    });
    const out = await s.brain.attemptThink(think());
    expect(out.text).toBe('final words');
    expect(s.brain.takeUsage(out.sessions)).toBeNull();
  });

  it('a null result and no final text is a failure, never success', async () => {
    const s = setup({
      script: (c) => {
        c.emit(assistant('let me look', [{ name: 'Read', input: {} }]));
        c.finish({ result: null, exitCode: 1, stderr: '\nError: Settings file not found: /x/settings.json\nat foo' });
      },
    });
    await expect(s.brain.attemptThink(think())).rejects.toThrow('Claude Code ended without an answer (exit 1): Error: Settings file not found: /x/settings.json');
  });

  it('result text is preferred over the streamed text', async () => {
    const s = setup({ script: (c) => { c.emit(assistant('streamed')); c.finish({ result: result({ text: 'from result' }) }); } });
    expect((await s.brain.attemptThink(think())).text).toBe('from result');
  });

  it('usage limit → BrainUnavailable (sessions attached)', async () => {
    const s = setup({ script: (c) => c.finish({ result: result({ ok: false, text: "You've hit your limit · resets 3pm", errors: [], usage: USAGE }) }) });
    const err = await s.brain.attemptThink(think()).catch((e) => e);
    expect(err).toBeInstanceOf(BrainUnavailable);
    expect(err.modelUnavailable).toBe(false);
    expect(err.sessions).toHaveLength(1);
    expect(s.brain.takeUsage(err.sessions)).toEqual(USAGE);
  });

  it('model not available → BrainUnavailable(modelUnavailable)', async () => {
    const s = setup({ script: (c) => c.finish({ result: result({ ok: false, text: null, errors: ['model claude-x is not available'] }) }) });
    const err = await s.brain.attemptThink(think()).catch((e) => e);
    expect(err).toBeInstanceOf(BrainUnavailable);
    expect(err.modelUnavailable).toBe(true);
  });

  it('another failure → a plain Error with its text', async () => {
    const s = setup({ script: (c) => c.finish({ result: result({ ok: false, subtype: 'error_max_turns', text: null, errors: ['max turns'] }) }) });
    const err = await s.brain.attemptThink(think()).catch((e) => e);
    expect(err).not.toBeInstanceOf(BrainUnavailable);
    expect(err.message).toMatch(/max turns/);
  });

  it('timeout and stall → BrainTimeout; killed before result → no usage', async () => {
    for (const kind of ['timeout', 'stalled'] as const) {
      const s = setup({ script: (c) => { c.emit(assistant('hm', [{ name: 'Read', input: {} }])); c.finish({ kind }); } });
      const req = think();
      const err = await s.brain.attemptThink(req).catch((e) => e);
      expect(err).toBeInstanceOf(BrainTimeout);
      expect(s.brain.takeUsage(err.sessions)).toBeNull();
      expect(req.trace.join('\n')).toMatch(kind === 'timeout' ? /timed out/ : /no activity/);
    }
  });

  it('a reject on a card ends the run (interrupt) and answers DECLINED', async () => {
    const cards: PermissionRequest[] = [];
    let s!: ReturnType<typeof setup>;
    s = setup({
      script: async (c) => {
        c.onInterrupt = () => c.finish({ kind: 'aborted', result: result({ ok: false, subtype: 'error_during_execution', text: null }) });
        const run = s.runs.byToken(c.o.env.YURI_BRAIN_TOKEN!)!;
        const answer = s.brain.approvals.ask(run, 'Bash', { command: 'touch x' }, new AbortController().signal);
        await new Promise((r) => setTimeout(r, 0));
        expect(cards).toHaveLength(1);
        expect(cards[0]!.id.startsWith('cperm_')).toBe(true);
        expect(cards[0]!.sessionId).toBe(run.sessionId);
        await s.brain.replyPermission(cards[0]!.id, 'reject');
        expect(await answer).toMatchObject({ allow: false });
      },
    });
    s.brain.onPermission = (p) => cards.push(p);
    const out = await s.brain.attemptThink(think());
    expect(out.text).toBe(DECLINED_TEXT);
    expect(s.calls[0]!.interrupted).toBe(true);
  });

  it('the run end expires its pending cards and questions', async () => {
    const resolved: string[] = [];
    const formsResolved: string[] = [];
    let s!: ReturnType<typeof setup>;
    let answer!: Promise<unknown>;
    let asked!: Promise<string>;
    s = setup({
      script: async (c) => {
        const run = s.runs.byToken(c.o.env.YURI_BRAIN_TOKEN!)!;
        answer = s.brain.approvals.ask(run, 'Write', { file_path: '/a/b.ts', content: 'x' }, new AbortController().signal);
        asked = s.questions.ask(run, 'Which one?', ['a', 'b']);
        await new Promise((r) => setTimeout(r, 0));
        c.emit(assistant('done'));
        c.finish({ result: result() });
      },
    });
    s.brain.onPermissionResolved = (id, r) => resolved.push(`${id}:${r}`);
    s.brain.onFormResolved = (id) => formsResolved.push(id);
    await s.brain.attemptThink(think({ profile: 'default' }));
    expect(await answer).toMatchObject({ allow: false });
    expect(await asked).toBe('No answer from the user.');
    expect(resolved).toHaveLength(1);
    expect(resolved[0]).toMatch(/^cperm_.*:expired$/);
    expect(formsResolved).toHaveLength(1);
    expect(s.brain.listPermissions()).toEqual([]);
    expect(s.brain.listForms()).toEqual([]);
  });

  it('no endpoint → BrainUnavailable without spawning', async () => {
    const s = setup({ endpoint: () => null });
    await expect(s.brain.attemptThink(think())).rejects.toBeInstanceOf(BrainUnavailable);
    expect(s.calls).toHaveLength(0);
  });

  it('an invalid model id → BrainUnavailable(modelUnavailable) without spawning', async () => {
    const s = setup();
    const err = await s.brain.attemptThink(think({ model: { model: '-rf' } })).catch((e) => e);
    expect(err).toBeInstanceOf(BrainUnavailable);
    expect(err.modelUnavailable).toBe(true);
    expect(s.calls).toHaveLength(0);
  });
});

describe('summarise', () => {
  it('summary profile: no MCP, no brief, no token; returns the text', async () => {
    const s = setup({ script: (c) => { c.emit(assistant('  short summary  ')); c.finish({ result: result({ text: '  short summary  ' }) }); } });
    const out = await s.brain.summarise('day 1. day 2.', 400, { model: { model: 'haiku', effort: 'low' } });
    expect(out).toBe('short summary');
    const c = s.calls[0]!;
    expect(c.o.argv).not.toContain('--mcp-config');
    expect(c.o.argv).not.toContain('--append-system-prompt-file');
    expect(c.o.argv).toContain('--strict-mcp-config');
    expect(argAfter(c.o.argv, '--tools')).toBe('');
    expect(c.o.env.YURI_BRAIN_TOKEN).toBeUndefined();
    expect(c.o.argv.at(-1)).toMatch(/at most 400 characters[\s\S]*day 1\. day 2\./);
    expect(s.briefFor).not.toHaveBeenCalled();
    expect(c.o.hardMs).toBe(90_000);
  });

  it('throws on an empty answer', async () => {
    const s = setup({ script: (c) => c.finish({ result: result({ text: '   ' }) }) });
    await expect(s.brain.summarise('x', 100, { model: { model: 'haiku' } })).rejects.toThrow(/empty/);
  });

  it('works without an endpoint', async () => {
    const s = setup({ endpoint: () => null });
    expect(await s.brain.summarise('x', 100, { model: { model: 'haiku' } })).toBe('the answer');
  });
});

describe('runJob', () => {
  it('onSession(uuid) fires before spawn; YURI_JOB_ID set; no idle cap; job profile default', async () => {
    const order: string[] = [];
    let s!: ReturnType<typeof setup>;
    s = setup({ script: (c) => { order.push('spawned'); c.emit(assistant('done it')); c.finish({ result: result({ text: 'done it' }) }); } });
    let sid = '';
    const out = await s.brain.runJob('fix the bug', '/tmp', {
      model: { model: 'sonnet' }, jobId: 'job_7',
      onSession: (id) => { sid = id; order.push(`session:${s.calls.length}`); },
    });
    expect(out).toBe('done it');
    expect(sid).toMatch(UUID_RE);
    expect(order).toEqual(['session:0', 'spawned']);
    const c = s.calls[0]!;
    expect(argAfter(c.o.argv, '--session-id')).toBe(sid);
    expect(c.o.env.YURI_JOB_ID).toBe('job_7');
    expect(c.o.idleMs).toBeUndefined();
    expect(c.o.hardMs).toBe(15 * 60_000);
    expect(c.run).toMatchObject({ kind: 'job', jobId: 'job_7', cwd: '/tmp' });
    // default profile: edits are not denied
    expect(c.o.argv).not.toContain('Edit');
  });

  it('resumeSessionId → --resume with the brief in the prompt, full argv rebuilt', async () => {
    const s = setup();
    const sid = '1df889f1-2133-435d-ab1e-78435287f1cd';
    await s.brain.runJob('carry on', '/tmp', { model: { model: 'sonnet' }, resumeSessionId: sid });
    const argv = s.calls[0]!.o.argv;
    expect(argAfter(argv, '--resume')).toBe(sid);
    expect(argv).not.toContain('--session-id');
    expect(argv).not.toContain('--append-system-prompt-file');
    expect(argv).toContain('--mcp-config');
    expect(argv).toContain('--settings');
    expect(argv.at(-1)).toBe('BRIEF for job\n\n## Your task\ncarry on');
  });

  it('a resume of an invalid id is refused before spawning', async () => {
    const s = setup();
    await expect(s.brain.runJob('x', '/tmp', { model: { model: 'sonnet' }, resumeSessionId: 'nope; rm -rf' })).rejects.toThrow();
    expect(s.calls).toHaveLength(0);
  });

  it('routine → kind routine + routineRunId; plan agent → readonly', async () => {
    const s = setup();
    await s.brain.runJob('check mail', '/tmp', { model: { model: 'sonnet' }, routineRunId: 'rr_1', agent: 'plan' });
    expect(s.calls[0]!.run).toMatchObject({ kind: 'routine', routineRunId: 'rr_1' });
    expect(s.calls[0]!.o.argv).toContain('Edit');
  });

  it('abort → AbortError', async () => {
    const ac = new AbortController();
    const s = setup({ script: (c) => { ac.abort(); c.finish({ kind: 'aborted' }); } });
    const err = await s.brain.runJob('x', '/tmp', { model: { model: 'sonnet' }, signal: ac.signal }).catch((e) => e);
    expect(err.name).toBe('AbortError');
    expect(s.calls[0]!.o.signal).toBe(ac.signal);
  });

  it('reject → JobDeclined', async () => {
    let s!: ReturnType<typeof setup>;
    s = setup({
      script: async (c) => {
        c.onInterrupt = () => c.finish({ kind: 'aborted' });
        const run = s.runs.byToken(c.o.env.YURI_BRAIN_TOKEN!)!;
        void s.brain.approvals.ask(run, 'Bash', { command: 'rm -rf build' }, new AbortController().signal);
        await new Promise((r) => setTimeout(r, 0));
        await s.brain.replyPermission(s.brain.listPermissions()[0]!.id, 'reject');
      },
    });
    const err = await s.brain.runJob('x', '/tmp', { model: { model: 'sonnet' } }).catch((e) => e);
    expect(err.name).toBe('JobDeclined');
    expect(err.message).toBe(DECLINED_TEXT);
  });

  it('a failed result → Error(errors)', async () => {
    const s = setup({ script: (c) => c.finish({ result: result({ ok: false, subtype: 'error_during_execution', text: null, errors: ['tool exploded', 'again'] }) }) });
    await expect(s.brain.runJob('x', '/tmp', { model: { model: 'sonnet' } })).rejects.toThrow('tool exploded; again');
  });

  it('timeout → Error naming the minutes', async () => {
    const s = setup({ script: (c) => c.finish({ kind: 'timeout' }) });
    await expect(s.brain.runJob('x', '/tmp', { model: { model: 'sonnet' }, timeoutMs: 120_000 })).rejects.toThrow(/timed out after 2 min/);
  });

  it('onProgress gets formatEvent lines, never tool output', async () => {
    const seen: string[] = [];
    const s = setup({
      script: (c) => {
        c.emit({ type: 'init', sessionId: 'x', model: 'claude-sonnet', tools: [] });
        c.emit(assistant('Looking.', [{ name: 'Bash', input: { command: 'pnpm test', description: 'x' } }]));
        c.emit({ type: 'tool_result', id: 'tu_0', isError: true });
        c.emit(assistant('All good.'));
        c.finish({ result: result({ text: 'All good.' }) });
      },
    });
    await s.brain.runJob('x', '/tmp', { model: { model: 'sonnet' }, onProgress: (t) => seen.push(t) });
    const last = seen.at(-1)!;
    expect(last).toContain('▸ started · claude-sonnet');
    expect(last).toContain('Looking.');
    expect(last).toContain('→ Bash  pnpm test');
    expect(last).toContain('✗ error');
    expect(last).toContain('■ finished');
  });
});

describe('usage', () => {
  it('takeUsage once; a resumed session needs reopenUsage', async () => {
    const s = setup();
    let sid = '';
    await s.brain.runJob('x', '/tmp', { model: { model: 'sonnet' }, onSession: (id) => (sid = id) });
    expect(s.brain.takeUsage([sid])).toEqual(USAGE);
    expect(s.brain.takeUsage([sid])).toBeNull();
    await s.brain.runJob('more', '/tmp', { model: { model: 'sonnet' }, resumeSessionId: sid });
    expect(s.brain.takeUsage([sid])).toBeNull(); // tombstoned
    s.brain.reopenUsage(sid);
    await s.brain.runJob('more', '/tmp', { model: { model: 'sonnet' }, resumeSessionId: sid });
    expect(s.brain.takeUsage([sid])).toEqual(USAGE);
  });
});

describe('status', () => {
  it('claude --version ok → ready with the version, cached 10 min', async () => {
    let t = 1_000_000;
    const exec = vi.fn(async () => ({ code: 0, stdout: '2.1.310 (Claude Code)\n' }));
    const s = setup({ exec, now: () => t });
    expect(s.brain.status).toMatchObject({ state: 'idle', agent: 'claude' });
    const seen: string[] = [];
    s.brain.setOnStatusChange((st) => seen.push(st.state));
    await s.brain.warm();
    expect(s.brain.status).toEqual({ state: 'ready', binary: 'claude', agent: 'claude', version: '2.1.310' });
    expect(exec).toHaveBeenCalledWith('claude', ['--version']);
    await s.brain.warm();
    expect(exec).toHaveBeenCalledTimes(1);
    t += 10 * 60_000 + 1;
    await s.brain.warm();
    expect(exec).toHaveBeenCalledTimes(2);
    expect(seen).toEqual(['ready']);
  });

  it('recheck() runs --version again even inside the cache window', async () => {
    const exec = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }))
      .mockResolvedValue({ code: 0, stdout: '2.1.310 (Claude Code)\n' });
    const s = setup({ exec });
    await s.brain.warm();
    expect(s.brain.status.state).toBe('failed');
    await s.brain.recheck();
    expect(exec).toHaveBeenCalledTimes(2);
    expect(s.brain.status.state).toBe('ready');
  });

  it('ENOENT → failed "Claude Code isn\'t installed"; a think is refused without spawning', async () => {
    const exec = vi.fn(async () => { throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }); });
    const s = setup({ exec });
    await s.brain.warm();
    expect(s.brain.status).toMatchObject({ state: 'failed', agent: 'claude', detail: "Claude Code isn't installed" });
    await expect(s.brain.attemptThink(think())).rejects.toBeInstanceOf(BrainUnavailable);
    expect(s.calls).toHaveLength(0);
  });

  it('a non-zero --version → failed with a detail', async () => {
    const s = setup({ exec: async () => ({ code: 2, stdout: '' }) });
    await s.brain.warm();
    expect(s.brain.status.state).toBe('failed');
  });

  it('not logged in → failed until the next successful version check', async () => {
    let t = 1_000_000;
    const s = setup({ now: () => t, script: (c) => c.finish({ result: result({ ok: false, subtype: 'success', text: 'Not logged in · Please run /login' }) }) });
    await s.brain.warm();
    await expect(s.brain.attemptThink(think())).rejects.toBeInstanceOf(BrainUnavailable);
    expect(s.brain.status).toMatchObject({ state: 'failed', detail: expect.stringMatching(/signed in/) });
    // Refused at once while latched.
    await expect(s.brain.attemptThink(think())).rejects.toBeInstanceOf(BrainUnavailable);
    expect(s.calls).toHaveLength(1);
    t += 10 * 60_000 + 1;
    await s.brain.warm();
    expect(s.brain.status.state).toBe('ready');
  });
});

describe('sessions, terminal, digest, models', () => {
  it('owns and describes its sessions from the run registry', async () => {
    const s = setup();
    let sid = '';
    await s.brain.runJob('build the thing\nmore', '/work', { model: { model: 'sonnet' }, workers: ['claude'], onSession: (id) => (sid = id) });
    expect(s.brain.ownsSession(sid)).toBe(true);
    expect(s.brain.ownsSession('other')).toBe(false);
    expect(await s.brain.sessionInfo(sid)).toEqual({ directory: '/work', title: 'build the thing' });
    expect(await s.brain.sessionKind(sid)).toBe('job');
    expect(await s.brain.sessionWorkers(sid)).toEqual(['claude']);
    expect(await s.brain.sessionInfo('nope')).toBeNull();
  });

  it('openInTerminalCommand → "claude --resume \'<id>\'"; invalid id → null', async () => {
    const s = setup();
    const id = '1df889f1-2133-435d-ab1e-78435287f1cd';
    expect(await s.brain.openInTerminalCommand(id, '/w')).toEqual({ command: `claude --resume '${id}'`, env: {} });
    expect(await s.brain.openInTerminalCommand("x'; rm -rf ~", '/w')).toBeNull();
  });

  it('digestSession → final reply + Edit/Write paths from the transcript', async () => {
    const entries: TranscriptEntry[] = [
      { role: 'user', text: 'fix it' },
      { role: 'tool', tool: 'Read', text: '/w/a.ts' },
      { role: 'tool', tool: 'Edit', text: '/w/a.ts', diff: { file: '/w/a.ts' } },
      { role: 'tool', tool: 'Write', text: '/w/b.ts', diff: { file: '/w/b.ts' } },
      { role: 'tool', tool: 'MultiEdit', text: '/w/a.ts', diff: { file: '/w/a.ts' } },
      { role: 'assistant', text: 'Fixed both.' },
    ];
    const readTranscript = vi.fn(async () => entries);
    const s = setup({ readTranscript: readTranscript as any });
    expect(await s.brain.digestSession('sid1', '/w')).toEqual({ outcome: 'Fixed both.', files: ['/w/a.ts', '/w/b.ts'], compacted: false });
    expect(readTranscript).toHaveBeenCalledWith('claude', 'sid1', expect.objectContaining({ cwd: '/w' }));
    readTranscript.mockResolvedValueOnce([]);
    expect(await s.brain.digestSession('sid1', '/w')).toBeNull();
  });

  it('listModels → the aliases plus configured models, efforts low…max', async () => {
    const s = setup({ configuredModels: () => ['claude-opus-4-6', 'sonnet'] });
    const list = (await s.brain.listModels())!;
    expect(list.map((m) => m.model)).toEqual(['sonnet', 'opus', 'haiku', 'fable', 'opusplan', 'claude-opus-4-6']);
    for (const m of list) expect(m.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
  });
});

describe('live progress (onStage)', () => {
  it('maps the stream to stages; log lines are short and carry no tool output', async () => {
    const stages: StageEvent[] = [];
    let s!: ReturnType<typeof setup>;
    s = setup({
      script: async (c) => {
        const run = s.runs.byToken(c.o.env.YURI_BRAIN_TOKEN!)!;
        c.emit({ type: 'init', sessionId: run.sessionId!, model: 'haiku', tools: [] });
        c.emit(assistant('Let me look.', [{ name: 'Read', input: { file_path: '/w/src/server.ts' } }]));
        c.emit({ type: 'tool_result', id: 'tu_0', isError: false });
        c.emit(assistant('', [{ name: 'Edit', input: { file_path: '/w/a.ts', old_string: 'SECRET_CONTENT', new_string: 'x' } }]));
        c.emit(assistant('', [{ name: 'Bash', input: { command: `pnpm test --filter x ${'y'.repeat(200)}\nsecond line` } }]));
        void s.brain.approvals.ask(run, 'Bash', { command: 'pnpm test' }, new AbortController().signal);
        await new Promise((r) => setTimeout(r, 0));
        await s.brain.replyPermission(s.brain.listPermissions()[0]!.id, 'once');
        c.emit(assistant('', [{ name: 'mcp__yuri__yuri_ask_user', input: { question: 'which?' } }]));
        c.emit(assistant('', [{ name: 'Bash', input: { command: 'curl -H "Authorization: Bearer abc123" x' } }]));
        c.emit({ type: 'tool_result', id: 'tu_0', isError: false });
        c.emit(assistant('Here it is.'));
        c.finish({ result: result({ text: 'Here it is.' }) });
      },
    });
    await s.brain.attemptThink(think({ onStage: (st) => stages.push(st) }));
    const names = stages.map((x) => x.stage);
    expect(names).toEqual(['thinking', 'using_tool', 'thinking', 'using_tool', 'using_tool', 'waiting_approval', 'waiting_answer', 'using_tool', 'thinking', 'writing']);
    expect(stages[1]).toMatchObject({ detail: 'Reading /w/src/server.ts', logLine: 'Read /w/src/server.ts' });
    expect(stages[3]).toMatchObject({ detail: 'Editing /w/a.ts' });
    expect(stages[4]!.detail!.startsWith('Running: pnpm test --filter x')).toBe(true);
    for (const st of stages) {
      for (const t of [st.detail ?? '', st.logLine ?? '']) {
        expect(t.length).toBeLessThanOrEqual(120);
        expect(t).not.toContain('\n');
        expect(t).not.toContain('SECRET_CONTENT');
        expect(t).not.toContain('abc123');
      }
    }
  });
});

describe('formatEvent', () => {
  it('formats the events a job log shows', () => {
    expect(formatEvent({ type: 'init', sessionId: 's', model: 'sonnet', tools: [] })).toBe('▸ started · sonnet');
    expect(formatEvent(assistant('Hi', [{ name: 'Edit', input: { file_path: '/a.ts', new_string: 'BODY' } }]))).toBe('Hi\n→ Edit  /a.ts');
    expect(formatEvent(assistant('sub-agent musing', [], 'tu_1'))).toBeNull();
    expect(formatEvent(assistant('', [{ name: 'Read', input: { file_path: '/b.ts' } }], 'tu_1'))).toBe('  ↳ → Read  /b.ts');
    expect(formatEvent({ type: 'tool_result', id: 'x', isError: false })).toBeNull();
    expect(formatEvent({ type: 'tool_result', id: 'x', isError: true })).toBe('✗ error');
    expect(formatEvent(result())).toBe('■ finished');
    expect(formatEvent(result({ ok: false, subtype: 'error_during_execution' }))).toBe('■ failed (error_during_execution)');
  });
});

describe('Always', () => {
  it('an exact Always is saved to the settings file; a non-exact one is answered once', async () => {
    const replies: string[] = [];
    let s!: ReturnType<typeof setup>;
    s = setup({
      script: async (c) => {
        const run = s.runs.byToken(c.o.env.YURI_BRAIN_TOKEN!)!;
        const a1 = s.brain.approvals.ask(run, 'Bash', { command: 'git status' }, new AbortController().signal);
        const a2 = s.brain.approvals.ask(run, 'Bash', { command: 'rm *.log' }, new AbortController().signal);
        await new Promise((r) => setTimeout(r, 0));
        const [p1, p2] = s.brain.listPermissions();
        await s.brain.replyPermission(p1!.id, 'always');
        await s.brain.replyPermission(p2!.id, 'always');
        await Promise.all([a1, a2]);
        c.finish({ result: result() });
      },
    });
    s.brain.onPermissionResolved = (_id, r) => replies.push(r);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await s.brain.attemptThink(think({ profile: 'default' }));
    expect(replies).toEqual(['always', 'once']);
    const j = JSON.parse(fs.readFileSync(s.deps.dirs.settingsFile, 'utf8'));
    expect(j.permissions.allow).toEqual(['Bash(git status)']);
    expect(s.activity.record).not.toHaveBeenCalled();
  });

  it('a settings file that cannot be updated → once, and one Activity info', async () => {
    let s!: ReturnType<typeof setup>;
    const replies: string[] = [];
    s = setup({
      script: async (c) => {
        const run = s.runs.byToken(c.o.env.YURI_BRAIN_TOKEN!)!;
        for (const command of ['ls', 'pwd']) {
          const a = s.brain.approvals.ask(run, 'Bash', { command }, new AbortController().signal);
          await new Promise((r) => setTimeout(r, 0));
          await s.brain.replyPermission(s.brain.listPermissions()[0]!.id, 'always');
          await a;
        }
        c.finish({ result: result() });
      },
    });
    // A settings file that is not JSON is never overwritten: every save fails.
    fs.mkdirSync(path.dirname(s.deps.dirs.settingsFile), { recursive: true });
    fs.writeFileSync(s.deps.dirs.settingsFile, '{not json');
    s.brain.onPermissionResolved = (_id, r) => replies.push(r);
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await s.brain.attemptThink(think({ profile: 'default' }));
    errSpy.mockRestore();
    expect(replies).toEqual(['once', 'once']);
    expect(s.activity.record).toHaveBeenCalledTimes(1);
    expect(s.activity.record.mock.calls[0]![0]).toMatchObject({ status: 'info' });
  });
});

describe('R33: waiting on the user holds the idle cap', () => {
  it('a card and a question hold the run while shown and release it when resolved', async () => {
    let s!: ReturnType<typeof setup>;
    const counts: Array<[number, number]> = [];
    s = setup({
      script: async (c) => {
        const run = s.runs.byToken(c.o.env.YURI_BRAIN_TOKEN!)!;
        const a = s.brain.approvals.ask(run, 'Bash', { command: 'make' }, new AbortController().signal);
        await new Promise((r) => setTimeout(r, 0));
        counts.push([c.holds, c.releases]);
        await s.brain.replyPermission(s.brain.listPermissions()[0]!.id, 'once');
        await a;
        counts.push([c.holds, c.releases]);
        const q = s.questions.ask(run, 'Which?', ['a']);
        counts.push([c.holds, c.releases]);
        s.brain.replyForm(s.brain.listForms()[0]!.id, { 'Which?': 'a' });
        await q;
        counts.push([c.holds, c.releases]);
        c.emit(assistant('ok'));
        c.finish({ result: result({ text: 'ok' }) });
      },
    });
    await s.brain.attemptThink(think({ profile: 'default' }));
    expect(counts).toEqual([[1, 0], [1, 1], [2, 1], [2, 2]]);
  });
});

describe('R32: an answer before a late result', () => {
  it('on-time result → booked in the tally once, never through onSpend', async () => {
    const s = setup();
    const spent = vi.fn();
    s.brain.onSpend = spent;
    const out = await s.brain.attemptThink(think());
    expect(s.brain.takeUsage(out.sessions)).toEqual(USAGE);
    expect(spent).not.toHaveBeenCalled();
    expect(s.calls[0]!.o.onAnswerReady).toBeTypeOf('function');
  });

  it('answer ready → the think returns at once (token revoked, cards expired); a late result goes to onSpend only', async () => {
    let s!: ReturnType<typeof setup>;
    let finishLate!: () => void;
    const resolved: string[] = [];
    s = setup({
      script: async (c) => {
        c.linger = true;
        const run = s.runs.byToken(c.o.env.YURI_BRAIN_TOKEN!)!;
        void s.brain.approvals.ask(run, 'Write', { file_path: '/a.ts', content: 'x' }, new AbortController().signal);
        await new Promise((r) => setTimeout(r, 0));
        c.emit(assistant('early words'));
        c.answerReady('early words');
        finishLate = () => c.finish({ result: result({ text: 'early words' }) });
      },
    });
    const spent = vi.fn();
    s.brain.onSpend = spent;
    s.brain.onPermissionResolved = (id, r) => resolved.push(r);
    const out = await s.brain.attemptThink(think({ task: 'what is up\nmore context', model: { model: 'haiku', effort: 'low' } }));
    expect(out.text).toBe('early words');
    const c = s.calls[0]!;
    expect(s.runs.byToken(c.o.env.YURI_BRAIN_TOKEN!)).toBeUndefined();
    expect(resolved).toEqual(['expired']);
    expect(fs.readdirSync(s.deps.dirs.runFiles)).toEqual([]);
    expect(spent).not.toHaveBeenCalled();
    finishLate(); // "120 s" later
    await new Promise((r) => setTimeout(r, 0));
    expect(spent).toHaveBeenCalledTimes(1);
    expect(spent.mock.calls[0]![0]).toEqual({
      source: 'think', agent: 'claude', refId: out.sessions[0], label: 'what is up · claude/haiku (effort low)', usage: USAGE,
    });
    expect(s.brain.takeUsage(out.sessions)).toBeNull();
  });

  it('no result by the end of the wait → nothing booked anywhere', async () => {
    let s!: ReturnType<typeof setup>;
    let end!: () => void;
    s = setup({
      script: (c) => {
        c.emit(assistant('words'));
        c.answerReady('words');
        end = () => c.finish({ result: null });
      },
    });
    const spent = vi.fn();
    s.brain.onSpend = spent;
    const out = await s.brain.attemptThink(think());
    end();
    await new Promise((r) => setTimeout(r, 0));
    expect(spent).not.toHaveBeenCalled();
    expect(s.brain.takeUsage(out.sessions)).toBeNull();
  });

  it('jobs never answer early: they wait for result', async () => {
    const s = setup();
    await s.brain.runJob('x', '/tmp', { model: { model: 'sonnet' } });
    expect(s.calls[0]!.o.onAnswerReady).toBeUndefined();
  });
});

describe('shutdown', () => {
  it('SIGTERMs every process group (lingering ones too), SIGKILLs after 6 s, then resolves', async () => {
    let s!: ReturnType<typeof setup>;
    s = setup({
      script: (c) => {
        if (s.calls.length === 1) {
          // Answered early, still running its hooks.
          c.linger = true;
          c.emit(assistant('answer'));
          c.answerReady('answer');
        }
        // The second: a job that ignores SIGINT and SIGTERM alike.
      },
    });
    await s.brain.attemptThink(think());
    const job = s.brain.runJob('x', '/tmp', { model: { model: 'sonnet' } }).catch((e) => e);
    await new Promise((r) => setTimeout(r, 5));
    expect(s.calls).toHaveLength(2);
    // The lingering think exits on SIGTERM; the job ignores everything until SIGKILL.
    s.calls[0]!.onSignal = (sig) => { if (sig === 'SIGTERM') s.calls[0]!.exit(); };
    s.calls[1]!.onSignal = (sig) => { if (sig === 'SIGKILL') { s.calls[1]!.finish({ kind: 'aborted' }); s.calls[1]!.exit(); } };
    vi.useFakeTimers();
    let done = false;
    const p = s.brain.shutdown().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(s.calls[0]!.signals).toEqual(['SIGTERM']);
    expect(s.calls[1]!.signals).toEqual(['SIGTERM']);
    await vi.advanceTimersByTimeAsync(5999);
    expect(done).toBe(false);
    expect(s.calls[1]!.signals).toEqual(['SIGTERM']);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(s.calls[0]!.signals).toEqual(['SIGTERM']);
    expect(s.calls[1]!.signals).toEqual(['SIGTERM', 'SIGKILL']);
    vi.useRealTimers();
    expect((await job).name).toBe('AbortError');
  });
});

describe('minors', () => {
  it('a --version that times out is retried after 30 s, not latched for 10 min', async () => {
    let t = 1_000_000;
    let fail = true;
    const exec = vi.fn(async () => {
      if (fail) throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT', killed: true });
      return { code: 0, stdout: '2.1.310' };
    });
    const s = setup({ exec, now: () => t });
    await s.brain.warm();
    expect(s.brain.status.state).toBe('failed');
    fail = false;
    t += 29_000;
    await s.brain.warm();
    expect(exec).toHaveBeenCalledTimes(1);
    t += 1_001;
    await s.brain.warm();
    expect(exec).toHaveBeenCalledTimes(2);
    expect(s.brain.status.state).toBe('ready');
  });

  it('refuses to resume a session another run is still running', async () => {
    const s = setup();
    const sid = '1df889f1-2133-435d-ab1e-78435287f1cd';
    s.runs.start({ agent: 'claude', sessionId: sid, kind: 'job', cwd: '/tmp', title: 't', workers: [] });
    await expect(s.brain.runJob('x', '/tmp', { model: { model: 'sonnet' }, resumeSessionId: sid })).rejects.toThrow(/still running/);
    expect(s.calls).toHaveLength(0);
  });

  it("the child env drops GEMINI_* and YURI_* keys except the run's own", async () => {
    const saved = { ...process.env };
    Object.assign(process.env, { GEMINI_API_KEY: 'g', YURI_DAEMON_TOKEN: 'd', YURI_BRAIN_TOKEN: 'stale', YURI_JOB_ID: 'stale', YURI_X: 'x', AGENT_WATCH_SKIP: '1' });
    try {
      const s = setup();
      await s.brain.runJob('x', '/tmp', { model: { model: 'sonnet' }, jobId: 'job_1' });
      const env = s.calls[0]!.o.env;
      expect(Object.keys(env).filter((k) => k.startsWith('GEMINI_') || k.startsWith('YURI_')).sort()).toEqual(['YURI_BRAIN_TOKEN', 'YURI_JOB_ID']);
      expect(env.YURI_JOB_ID).toBe('job_1');
      expect(env.YURI_BRAIN_TOKEN).not.toBe('stale');
      expect(env.AGENT_WATCH_SKIP).toBe('1');
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  });

  it('specialist jobs use a private sandbox settings file without changing Yuri Always settings', async () => {
    const s = setup();
    await s.brain.runJob('baseline', '/proj', { model: { model: 'sonnet' } });
    const before = fs.readFileSync(s.deps.dirs.settingsFile, 'utf8');
    await s.brain.runJob('work', '/proj', { model: { model: 'sonnet' }, specialist: {
      id: 'sp1', name: 'Builder', agent: 'claude', model: 'sonnet', effort: 'default', instructions: '', profile: 'routine-allow', folders: ['/proj'], connectors: [], skills: [],
    } });
    const call = s.calls[1]!;
    const settingsArg = call.o.argv[call.o.argv.indexOf('--settings') + 1]!;
    expect(settingsArg).not.toBe(s.deps.dirs.settingsFile);
    expect(JSON.parse(call.files.settings ?? '{}')).toMatchObject({ sandbox: { enabled: true, filesystem: { allowWrite: expect.arrayContaining(['/proj']) } } });
    expect(fs.readFileSync(s.deps.dirs.settingsFile, 'utf8')).toBe(before);
  });
});

