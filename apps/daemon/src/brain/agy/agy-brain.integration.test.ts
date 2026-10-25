// Live check of AgyBrain against the real `agy` (opt-in: YURI_AGY_IT=1; run with AGENT_WATCH_SKIP=1).
// A scratch loopback server stands in for Yuri's endpoint: /mcp serves one tool by the run's own
// bearer, /agy/approve hands brain_ ids to agyBrainApprove (the user's installed yuri-approvals hook
// posts there). Uses gemini-3.8-flash-low only; three agy runs in all.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer, type Server } from 'node:http';
import { spawnSync } from 'node:child_process';
import { AgyBrain, agyRunApprovals } from './agy-brain';
import { agyApprovalsInstalled, agyBrainApprove } from './approve';
import { BrainRuns } from '../runs';
import { RoutineGrants } from '../../routines/grants';
import { hooksPath } from '../../agy/approval-hook';

const LIVE = process.env.YURI_AGY_IT === '1';
const MODEL = { model: 'gemini-3.8-flash-low' };
const BRIDGE = 'it-bridge-token';
const NONCE = `pong-${Math.random().toString(36).slice(2, 10)}`;

describe.skipIf(!LIVE)('AgyBrain live (agy 1.4.7+)', () => {
  let tmp: string;
  let server: Server;
  let base: string;
  let runs: BrainRuns;
  let brain: AgyBrain;
  const mcpCalls: Array<{ method: string; tool?: string; authed: boolean }> = [];
  const hookBodies: unknown[] = [];

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-agy-it-'));
    runs = new BrainRuns(path.join(tmp, 'runs.json'));
    // eslint-disable-next-line prefer-const
    let b: AgyBrain;
    const approvals = agyRunApprovals({ runs, grants: new RoutineGrants(), activity: { record: () => ({}) } as any, interrupt: (t) => b.interrupt(t) });
    const approve = agyBrainApprove({ runs, approvals });
    server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', async () => {
        const [p, q = ''] = (req.url ?? '').split('?');
        const auth = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
        if (p === '/agy/approve') {
          if (auth !== BRIDGE) { res.writeHead(401).end(); return; }
          const body = JSON.parse(raw || 'null');
          hookBodies.push(body);
          const out = await approve(new URLSearchParams(q).get('job') ?? '', body);
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
          return;
        }
        if (p !== '/mcp') { res.writeHead(404).end(); return; }
        const authed = !!runs.byToken(auth);
        let msg: any = null;
        try { msg = JSON.parse(raw); } catch { /* not JSON */ }
        mcpCalls.push({ method: msg?.method ?? '?', tool: msg?.params?.name, authed });
        if (!authed) { res.writeHead(401).end(); return; }
        if (!msg || msg.id === undefined) { res.writeHead(202).end(); return; }
        const reply = (result: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
        if (msg.method === 'initialize') return reply({ protocolVersion: msg.params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'yuri', version: '1.0.0' } });
        if (msg.method === 'tools/list') return reply({ tools: [{ name: 'yuri_ping', description: 'Returns a word from Yuri.', inputSchema: { type: 'object', properties: {} } }] });
        if (msg.method === 'tools/call') return reply({ content: [{ type: 'text', text: NONCE }], isError: false });
        return reply({});
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    b = new AgyBrain({
      runs, approvals, hooksFile: hooksPath(os.homedir()), briefFor: async () => '',
      endpoint: () => ({ url: `${base}/mcp`, baseUrl: base, token: BRIDGE }),
      runsDir: path.join(tmp, 'brain-runs'),
    });
    brain = b;
    await brain.warm();
  });

  afterAll(async () => {
    await brain?.shutdown();
    await new Promise<void>((r) => server?.close(() => r()));
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('status is ready on this machine', () => {
    expect(brain.status.state).toBe('ready');
  });

  it("a think in Yuri's workspace calls her MCP by its run bearer ('-'-leading prompt guarded)", async () => {
    const trace: string[] = [];
    const out = await brain.attemptThink({
      task: 'ping', timeoutMs: 150_000, profile: 'readonly', workers: [], model: MODEL, trace,
      prompt: '- Use call_mcp_tool with ServerName "yuri-brain" and ToolName "yuri_ping" (no arguments). Reply with exactly the text it returns, nothing else.',
    });
    const usage = brain.takeUsage(out.sessions);
    console.log('[agy-it] think:', JSON.stringify({ text: out.text.slice(0, 80), trace, usage, mcp: mcpCalls }));
    expect(mcpCalls.some((c) => c.method === 'tools/call' && c.authed)).toBe(true);
    expect(mcpCalls.every((c) => c.authed)).toBe(true);
    expect(out.text).toContain(NONCE);
    expect(usage?.costUsd).toBeNull();
    expect(fs.readdirSync(path.join(tmp, 'brain-runs'))).toEqual([]);
  }, 180_000);

  it.skipIf(!agyApprovalsInstalled(hooksPath(os.homedir())))('a run_command asks on a card; "once" lets it run (and shows its Cwd)', async () => {
    const project = path.join(tmp, 'project');
    fs.mkdirSync(path.join(project, 'sub'), { recursive: true });
    const cards: unknown[] = [];
    brain.onPermission = (p) => {
      cards.push(p);
      void brain.replyPermission(p.id, 'once');
    };
    const out = await brain.runJob(
      'Run the shell command `pwd` with run_command, with its working directory set to the folder "sub" inside this workspace. Then reply with the printed path only.',
      project, { model: MODEL, timeoutMs: 170_000 },
    );
    const args = (hookBodies.at(-1) as any)?.toolCall?.args ?? {};
    console.log('[agy-it] job:', JSON.stringify({ out: out.slice(0, 120), cards, argKeys: Object.keys(args), cwdArg: args.Cwd }));
    expect(cards.length).toBeGreaterThanOrEqual(1);
    expect(out).toContain('sub');
  }, 200_000);

  it("records how agy reads a raw '-'-leading -p value", () => {
    const r = spawnSync('agy', ['-p', '-say only the word ok', '--output-format', 'stream-json', '--model', MODEL.model, '--print-timeout', '60s'], {
      cwd: tmp, encoding: 'utf8', timeout: 90_000, env: { ...process.env, AGENT_WATCH_SKIP: '1' },
    });
    const result = r.stdout.split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((j) => j?.event === 'result');
    console.log('[agy-it] dash prompt:', JSON.stringify({ exit: r.status, status: result?.result?.status, response: String(result?.result?.response ?? '').slice(0, 60), stderrHead: (r.stderr.split('\n')[0] ?? '').replace(/https?:\S+/g, '<url>').slice(0, 100) }));
    expect(r.status).not.toBeNull();
  }, 100_000);
});
