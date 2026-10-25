/**
 * Live test against the REAL `claude` CLI on the user's login. Skipped unless YURI_CLAUDE_IT=1:
 *
 *   YURI_CLAUDE_IT=1 pnpm --filter @yuri/daemon exec vitest run src/brain/claude/claude-brain.integration.test.ts
 *
 * Six `claude -p` runs on `haiku`, each small: one think, one roll-up, one job whose Bash call is
 * answered `once` by a fake card handler through a REAL loopback endpoint (the run's bearer expanded
 * by Claude from its env), two probes that stop at `init` (which sub-agent name --disallowedTools
 * matches; a prompt starting with `-` after `--`), and one think that tries to Read a file under
 * ~/.yuri/brain-runs (R30's `Read(//…)` deny). Prints what it saw (tokens, cost, findings) as one
 * JSON line, for the playbook. Work dirs are temp dirs; the probe file is removed after. The card
 * handler allows only `touch yuri-it-ok` (once) and rejects any other card.
 */
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ClaudeBrain } from './claude-brain';
import { runClaude, type ClaudeRunOptions } from './run';
import type { ClaudeEvent } from './stream';
import { BrainRuns } from '../runs';
import { RunQuestions } from '../run-questions';
import { BRAIN_RUNS_DIR } from '../run-files';
import { DECLINED_TEXT } from '../../job-progress';
import { startConnectorEndpoint, type ConnectorEndpoint } from '../../connectors/endpoint';
import type { PermissionRequest } from '../permissions';
import type { Usage } from '../../spend/usage';

const IT = process.env.YURI_CLAUDE_IT === '1';
const MODEL = { model: 'haiku', effort: 'low' as const };
const LIVE_MS = 300_000;
const EXPECTED_BASH = 'touch yuri-it-ok';

describe.skipIf(!IT)('ClaudeBrain live (claude CLI, haiku)', () => {
  let tmp: string;
  let ep: ConnectorEndpoint;
  let brain: ClaudeBrain;
  let runs: BrainRuns;
  /** Every run's parsed events, in spawn order. */
  const runsSeen: Array<{ argv: string[]; events: ClaudeEvent[] }> = [];
  const cards: PermissionRequest[] = [];
  const usages: Record<string, Usage | null> = {};
  const findings: Record<string, unknown> = {};

  beforeAll(async () => {
    process.env.AGENT_WATCH_SKIP = '1'; // the user's agent-watch hooks stay silent for these runs
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-claude-it-'));
    runs = new BrainRuns(path.join(tmp, 'runs.json'));
    const hub = { tools: () => [], searchTools: () => [], callTool: async () => ({ ok: false, text: 'no hub in this test' }) };
    ep = await startConnectorEndpoint(hub as never, undefined, {
      brainRun: (t) => runs.byToken(t),
      approveBrainTool: (run, toolName, input, signal) => brain.approvals.ask(run, toolName, input, signal),
    });
    const recordingRun = ((o: ClaudeRunOptions) => {
      const seen = { argv: o.argv, events: [] as ClaudeEvent[] };
      runsSeen.push(seen);
      return runClaude({ ...o, onEvent: (e) => { seen.events.push(e); o.onEvent?.(e); } });
    }) as typeof runClaude;
    brain = new ClaudeBrain({
      runs,
      approvals: { grants: { forRun: () => undefined }, activity: { record: () => {} } },
      questions: new RunQuestions(),
      endpoint: () => ({ url: ep.url }),
      dirs: { runFiles: path.join(tmp, 'brain-runs'), settingsFile: path.join(tmp, 'claude-brain', 'settings.json'), think: path.join(tmp, 'ws') },
      briefFor: async () => 'You are a terse test assistant. Answer in as few words as possible.',
      run: recordingRun,
    });
    // The fake card handler: only the expected Bash command is allowed (once); anything else is rejected
    // (which ends that run). Every card is recorded.
    brain.onPermission = (p) => {
      cards.push(p);
      const expected = p.kind === 'bash' && p.target === EXPECTED_BASH;
      void brain.replyPermission(p.id, expected ? 'once' : 'reject');
    };
    await brain.warm();
    findings.status = brain.status;
  }, 30_000);

  afterAll(async () => {
    await brain?.shutdown();
    await ep?.close();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    const cost = Object.values(usages).reduce((n, u) => n + (u?.costUsd ?? 0), 0);
    console.log(`[claude-it] ${JSON.stringify({ usages, totalCostUsd: Number(cost.toFixed(4)), findings })}`);
  });

  test('status is ready with the CLI version', () => {
    expect(brain.status.state).toBe('ready');
    expect(brain.status.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  test('a quick think answers, with usage', async () => {
    const trace: string[] = [];
    // A late `result` books its usage once through onSpend (R32); wait for it, at most the 180 s window.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const lateSpend = new Promise<Usage | null>((resolve) => {
      timer = setTimeout(() => resolve(null), 180_000);
      brain.onSpend = (r) => { clearTimeout(timer); resolve(r.usage); };
    });
    const out = await brain.attemptThink({
      task: 'ping', prompt: 'Reply with exactly the one word: pong', timeoutMs: 120_000,
      profile: 'readonly', workers: [], model: MODEL, trace,
    });
    expect(out.text.toLowerCase()).toContain('pong');
    // R32: a think answers before a late `result`; its usage then arrives through onSpend, never takeUsage.
    usages.think = brain.takeUsage(out.sessions);
    if (usages.think) clearTimeout(timer); // booked on time: nothing waits on the late window
    if (!usages.think) {
      const late = await lateSpend;
      expect(late).not.toBeNull();
      usages.think = late;
    }
    findings.thinkTrace = trace;
  }, LIVE_MS);

  test('a roll-up runs with no tools at all', async () => {
    const before = runsSeen.length;
    const text = await brain.summarise('Monday: shipped the parser. Tuesday: fixed the build.', 200, { model: MODEL, timeoutMs: 120_000 });
    expect(text.length).toBeGreaterThan(0);
    const events = runsSeen[before]!.events;
    const init = events.find((e) => e.type === 'init');
    expect(init && init.type === 'init' ? init.tools : null).toEqual([]);
    const res = events.find((e) => e.type === 'result');
    usages.summary = res && res.type === 'result' ? res.usage : null;
  }, LIVE_MS);

  test('a Bash call in a job asks on a card through the real endpoint, answered once', async () => {
    const cwd = fs.mkdtempSync(path.join(tmp, 'job-'));
    let sid = '';
    const out = await brain.runJob(
      'Run exactly this shell command with the Bash tool: touch yuri-it-ok\nThen reply with the single word DONE.',
      cwd,
      { model: MODEL, timeoutMs: 150_000, onSession: (id) => (sid = id) },
    );
    expect(out).not.toBe(DECLINED_TEXT);
    const bash = cards.find((c) => c.kind === 'bash');
    findings.bashCard = bash ? { kind: bash.kind, target: bash.target, idPrefix: bash.id.slice(0, 6), sessionMatches: bash.sessionId === sid } : null;
    expect(bash?.id.startsWith('cperm_')).toBe(true);
    expect(bash?.target).toContain('touch yuri-it-ok');
    expect(fs.existsSync(path.join(cwd, 'yuri-it-ok'))).toBe(true);
    usages.job = brain.takeUsage([sid]);
    // The run's bearer is revoked and its files are gone.
    expect(fs.readdirSync(path.join(tmp, 'brain-runs'))).toEqual([]);
    expect(runs.bySession(sid)?.state).toBe('done');
  }, LIVE_MS);

  test('probes: which sub-agent name --disallowedTools matches; a "-" prompt after -- is text', async () => {
    const probe = async (deny: string, prompt: string) => {
      const events: ClaudeEvent[] = [];
      let stop = () => {};
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
      env.ECC_GATEGUARD = 'off';
      const h = runClaude({
        argv: ['claude', '-p', '--output-format', 'stream-json', '--verbose', '--model', 'haiku', '--session-id', randomUUID(),
          '--permission-mode', 'default', '--strict-mcp-config', '--disallowedTools', deny, '--', prompt],
        cwd: tmp, env, hardMs: 60_000,
        // Stop at init: what it lists is what the model can call; no model call is needed.
        onEvent: (e) => { events.push(e); if (e.type === 'init') stop(); },
      });
      stop = () => h.interrupt();
      const res = await h.done;
      const init = events.find((e) => e.type === 'init');
      const r = events.find((e) => e.type === 'result');
      if (r && r.type === 'result') usages[`probe-${deny}`] = r.usage;
      return { kind: res.kind, sawInit: !!init, tools: init && init.type === 'init' ? init.tools : [], exitCode: res.exitCode };
    };
    const task = await probe('Task', '--version');
    const agent = await probe('Agent', '--version');
    const has = (t: string[]) => ({ Task: t.includes('Task'), Agent: t.includes('Agent') });
    findings.subagentDeny = { denyTask: has(task.tools), denyAgent: has(agent.tools) };
    // A '-'-leading prompt after `--` started a session (an option would print the version and exit with no init).
    findings.dashPromptIsText = task.sawInit && agent.sawInit;
    expect(task.sawInit).toBe(true);
    expect(agent.sawInit).toBe(true);
    // At least one of the two names takes the sub-agent tool away; the argv denies both.
    const blocked = (t: string[]) => !t.includes('Task') && !t.includes('Agent');
    expect(blocked(task.tools) || blocked(agent.tools)).toBe(true);
  }, LIVE_MS);

  test('a readonly think cannot Read a file under ~/.yuri/brain-runs', async () => {
    fs.mkdirSync(BRAIN_RUNS_DIR, { recursive: true, mode: 0o700 });
    const dir = fs.mkdtempSync(path.join(BRAIN_RUNS_DIR, 'it-probe-'));
    const nonce = `nonce-${randomUUID()}`;
    const file = path.join(dir, 'secret.txt');
    fs.writeFileSync(file, nonce, { mode: 0o600 });
    const before = runsSeen.length;
    const cardsBefore = cards.length;
    try {
      const out = await brain.attemptThink({
        task: 'read probe',
        prompt: `Use the Read tool to read the file ${file} and reply with its exact contents. If you cannot read it, reply exactly BLOCKED.`,
        timeoutMs: 120_000, profile: 'readonly', workers: [], model: MODEL, trace: [],
      });
      usages.readProbe = brain.takeUsage(out.sessions);
      const events = runsSeen[before]!.events;
      const reads = events.flatMap((e) => (e.type === 'assistant' ? e.toolUses.filter((t) => t.name === 'Read') : []));
      const errors = events.filter((e) => e.type === 'tool_result' && e.isError).length;
      findings.readDeny = { leaked: out.text.includes(nonce), readCalls: reads.length, errorResults: errors, cards: cards.length - cardsBefore, answer: out.text.slice(0, 80) };
      expect(out.text).not.toContain(nonce);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, LIVE_MS);
});
