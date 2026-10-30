import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { formatToolHits, handleRpc, startConnectorEndpoint, takeSession, type ConnectorEndpoint } from './endpoint';
import type { CallOrigin, Consumer, HubTool } from './hub';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BrainRuns, type BrainRun } from '../brain/runs';
import { BRAIN_TOOLS } from './brain-tools';
import { pluginHandlers } from './plugin-routes';
import { RoutineGrants } from '../routines/grants';

const tool: HubTool = {
  name: 'github__list_issues', connectorId: 'github', tool: 'list_issues', description: 'List issues',
  inputSchema: { type: 'object', properties: { repo: { type: 'string' } } }, mode: 'free',
};
const writeTool: HubTool = { ...tool, name: 'github__create_issue', tool: 'create_issue', description: 'Create', mode: 'ask' };

function makeHub() {
  const calls: Array<{ name: string; args: Record<string, unknown>; who: Consumer; grant?: string }> = [];
  const origins: Array<CallOrigin | undefined> = [];
  return {
    calls,
    origins,
    tools: () => [tool, writeTool],
    searchTools: (q: string) => (q === 'issue' ? [tool] : []),
    callTool: async (name: string, args: Record<string, unknown>, who: Consumer, grant?: string, origin?: CallOrigin) => {
      calls.push({ name, args, who, ...(grant !== undefined ? { grant } : {}) });
      origins.push(origin);
      return name === 'github__list_issues' ? { ok: true, text: 'two issues' } : { ok: false, text: `Unknown tool "${name}".` };
    },
  };
}

let ep: ConnectorEndpoint | null = null;
afterEach(async () => { await ep?.close(); ep = null; });

async function rpc(body: unknown, headers: Record<string, string> = {}, token?: string) {
  const res = await fetch(ep!.url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token ?? ep!.token}`, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

describe('connector endpoint', () => {
  it('rejects a wrong bearer with 401', async () => {
    ep = await startConnectorEndpoint(makeHub());
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, {}, 'nope')).status).toBe(401);
    const res = await fetch(ep.url, { method: 'POST', body: '{}' });
    expect(res.status).toBe(401);
  });

  it('initialize → tools/list includes hub tools and both meta-tools', async () => {
    ep = await startConnectorEndpoint(makeHub());
    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    expect(init.json.result.protocolVersion).toBe('2025-03-26');
    expect(init.json.result.capabilities.tools).toBeDefined();
    expect(init.json.result.serverInfo.name).toBe('yuri');
    const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    const names = list.json.result.tools.map((t: { name: string }) => t.name);
    expect(names).toEqual(['github__list_issues', 'github__create_issue', 'find_connected_tools', 'use_connected_tool']);
    expect(list.json.result.tools[0].annotations.readOnlyHint).toBe(true);
    expect(list.json.result.tools[1].annotations.readOnlyHint).toBe(false);
  });

  it('tools/call passes the consumer header through as who', async () => {
    const hub = makeHub();
    ep = await startConnectorEndpoint(hub);
    const r = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'github__list_issues', arguments: { repo: 'a' } } }, { 'x-yuri-consumer': 'Claude Code' });
    expect(r.json.result).toEqual({ content: [{ type: 'text', text: 'two issues' }], isError: false });
    await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'use_connected_tool', arguments: { tool: 'github__list_issues', arguments: {} } } }, { 'x-yuri-consumer': 'bogus' });
    expect(hub.calls.map((c) => c.who)).toEqual(['Claude Code', 'Claude Code']);
  });

  it("only the brain token is `opencode`; the shared bearer's header claim never borrows a routine grant", async () => {
    const hub = makeHub();
    const grants = { forSession: (s: string) => (s === 'ses_run' ? { token: 'rg_live' } as never : null) };
    ep = await startConnectorEndpoint(hub, undefined, { grants, brainToken: 'tok-brain' });
    const call = (id: number) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'github__create_issue', arguments: { title: 'A' }, _meta: { 'ai.opencode/sessionID': 'ses_run' } } });
    const use = (id: number) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'use_connected_tool', arguments: { tool: 'github__create_issue', arguments: {}, yuri_session: 'ses_run' } } });
    // A Claude Code job (or anything else holding the shared bearer) claiming to be opencode.
    await rpc(call(1), { 'x-yuri-consumer': 'opencode' });
    await rpc(use(2), { 'x-yuri-consumer': 'opencode' });
    await rpc(call(3));
    // Yuri's own opencode server.
    await rpc(call(4), {}, 'tok-brain');
    await rpc(use(5), { 'x-yuri-consumer': 'Claude Code' }, 'tok-brain');
    expect(hub.calls.map((c) => [c.who, c.grant])).toEqual([
      ['Claude Code', undefined], ['Claude Code', undefined], ['Claude Code', undefined],
      ['opencode', 'rg_live'], ['opencode', 'rg_live'],
    ]);
  });

  it("refuses every tool call from one of her summary sessions (brain token, session from _meta or the stamp)", async () => {
    const hub = makeHub();
    const kinds: Record<string, string> = { ses_sum: 'summary', ses_job: 'job' };
    const sessionKind = async (s: string) => kinds[s];
    ep = await startConnectorEndpoint(hub, undefined, { brainToken: 'tok-brain', sessionKind });
    const meta = (sid: string) => ({ 'ai.opencode/sessionID': sid });
    const calls = [
      { name: 'github__create_issue', arguments: { title: 'A' }, _meta: meta('ses_sum') },
      { name: 'use_connected_tool', arguments: { tool: 'github__create_issue', arguments: {} }, _meta: meta('ses_sum') },
      { name: 'use_connected_tool', arguments: { tool: 'github__create_issue', arguments: {}, yuri_session: 'ses_sum' } },
      { name: 'find_connected_tools', arguments: { query: 'issue', yuri_session: 'ses_sum' } },
    ];
    for (const [i, params] of calls.entries()) {
      const r = await rpc({ jsonrpc: '2.0', id: i + 1, method: 'tools/call', params }, {}, 'tok-brain');
      expect(r.json.result.isError).toBe(true);
      expect(r.json.result.content[0].text).toContain('summary');
    }
    expect(hub.calls).toEqual([]);
    // Another of her sessions, and a call with no session, go through as before.
    await rpc({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'github__list_issues', arguments: {}, _meta: meta('ses_job') } }, {}, 'tok-brain');
    await rpc({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'github__list_issues', arguments: {} } }, {}, 'tok-brain');
    expect(hub.calls.map((c) => c.name)).toEqual(['github__list_issues', 'github__list_issues']);
  });

  it('handleRpc checks the session kind for the opencode consumer only', async () => {
    const hub = makeHub();
    const sessionKind = vi.fn(async () => 'summary');
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'github__list_issues', arguments: {}, _meta: { 'ai.opencode/sessionID': 'ses_sum' } } };
    const mine = await handleRpc(call, hub, 'opencode', undefined, undefined, undefined, undefined, sessionKind) as any;
    expect(mine.result.isError).toBe(true);
    // The user's own agent's sessions are never hers: not looked up, not refused.
    const theirs = await handleRpc(call, hub, 'OpenCode (yours)', undefined, undefined, undefined, undefined, sessionKind) as any;
    expect(theirs.result.isError).toBe(false);
    expect(sessionKind).toHaveBeenCalledTimes(1);
  });

  it('tools/call of an unknown tool returns isError true', async () => {
    ep = await startConnectorEndpoint(makeHub());
    const r = await rpc({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'nope__x', arguments: {} } });
    expect(r.json.result.isError).toBe(true);
  });

  it('find_connected_tools returns formatted hits', async () => {
    ep = await startConnectorEndpoint(makeHub());
    const r = await rpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'find_connected_tools', arguments: { query: 'issue' } } });
    expect(r.json.result.content[0].text).toContain('github__list_issues — List issues [free]');
  });

  it('GET returns 405', async () => {
    ep = await startConnectorEndpoint(makeHub());
    const res = await fetch(ep.url, { headers: { authorization: `Bearer ${ep.token}` } });
    expect(res.status).toBe(405);
  });

  it('binds 127.0.0.1 only', async () => {
    ep = await startConnectorEndpoint(makeHub());
    expect(new URL(ep.url).hostname).toBe('127.0.0.1');
    expect(ep.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
  });

  it('answers malformed JSON with -32700, unknown methods with -32601, oversized bodies with 413', async () => {
    ep = await startConnectorEndpoint(makeHub());
    expect((await rpc('{not json')).json.error.code).toBe(-32700);
    expect((await rpc({ jsonrpc: '2.0', id: 9, method: 'wat' })).json.error.code).toBe(-32601);
    const big = await rpc(JSON.stringify({ pad: 'x'.repeat(1_100_000) }));
    expect(big.status).toBe(413);
  });

  it('notifications get 202 with no body', async () => {
    ep = await startConnectorEndpoint(makeHub());
    const res = await fetch(ep.url, { method: 'POST', headers: { authorization: `Bearer ${ep.token}` }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
    expect(res.status).toBe(202);
  });

  it('handleRpc returns null for notifications; formatToolHits is plain text', async () => {
    expect(await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, makeHub(), 'Yuri')).toBeNull();
    expect(formatToolHits([writeTool])).toContain('[asks first]');
    expect(formatToolHits([])).toMatch(/no/i);
  });

  it('strips a stray yuri_grant from direct and use_connected_tool calls and never honours it', async () => {
    const hub = makeHub();
    await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'github__create_issue', arguments: { title: 'A', yuri_grant: 'rg_x' } } }, hub, 'opencode');
    await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'use_connected_tool', arguments: { tool: 'github__create_issue', yuri_grant: 'rg_outer', arguments: { title: 'B', yuri_grant: 'rg_x' } } } }, hub, 'Claude Code');
    await handleRpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'github__create_issue', arguments: { title: 'C', yuri_grant: 42 } } }, hub, 'opencode');
    expect(hub.calls).toEqual([
      { name: 'github__create_issue', args: { title: 'A' }, who: 'opencode' },
      { name: 'github__create_issue', args: { title: 'B' }, who: 'Claude Code' },
      { name: 'github__create_issue', args: { title: 'C' }, who: 'opencode' },
    ]);
    expect(hub.calls.some((c) => 'grant' in c)).toBe(false);
  });

  it('takeSession: _meta first, then the yuri_session stamp; both grant args stripped', () => {
    expect(takeSession({ a: 1, yuri_session: 'ses_s', yuri_grant: 'g' })).toEqual({ args: { a: 1 }, sessionId: 'ses_s' });
    expect(takeSession({ yuri_session: 'ses_s' }, { 'ai.opencode/sessionID': 'ses_m' })).toEqual({ args: {}, sessionId: 'ses_m' });
    expect(takeSession({ a: 1, yuri_session: 7 })).toEqual({ args: { a: 1 } });
  });

  it('passes the calling session (opencode only) and the job hint on for the approval card', async () => {
    const hub = makeHub();
    const call = (name: string) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { title: 'A', ...(name === 'use_connected_tool' ? { tool: 'github__create_issue', arguments: { title: 'A' } } : {}) }, _meta: { 'ai.opencode/sessionID': 'ses_b' } } });
    await handleRpc(call('github__create_issue'), hub, 'opencode');
    await handleRpc(call('use_connected_tool'), hub, 'opencode');
    await handleRpc(call('github__create_issue'), hub, 'Claude Code', undefined, undefined, undefined, { jobHint: 'job_abc' });
    // The user's own agent's session is not one of Yuri's: no session, so its card stays alone.
    await handleRpc(call('github__create_issue'), hub, 'OpenCode (yours)');
    expect(hub.origins).toEqual([{ sessionId: 'ses_b' }, { sessionId: 'ses_b' }, { jobHint: 'job_abc' }, {}]);
  });

  it('resolves a grant from the session only for the opencode consumer', async () => {
    const hub = makeHub();
    const grants = { forSession: (s: string) => (s === 'ses_run' ? { token: 'rg_live' } as never : null) };
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'github__create_issue', arguments: { title: 'A' }, _meta: { 'ai.opencode/sessionID': 'ses_run' } } };
    await handleRpc(call, hub, 'opencode', undefined, undefined, grants);
    await handleRpc(call, hub, 'Claude Code', undefined, undefined, grants);
    expect(hub.calls.map((c) => c.grant)).toEqual(['rg_live', undefined]);
  });
});

describe('agent tokens and the stable port', () => {
  const agents = { agentForToken: (t: string) => (t === 'tok-claude' ? 'claude' as const : t === 'tok-oc' ? 'opencode' as const : null) };

  it('an agent token fixes the consumer; X-Yuri-Consumer is ignored', async () => {
    const hub = makeHub();
    ep = await startConnectorEndpoint(hub, undefined, { agentTokens: agents });
    await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'github__list_issues', arguments: {} } }, { 'x-yuri-consumer': 'Yuri' }, 'tok-claude');
    await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'github__list_issues', arguments: {} } }, { 'x-yuri-consumer': 'Claude Code (yours)' }, 'tok-oc');
    expect(hub.calls.map((c) => c.who)).toEqual(['Claude Code (yours)', 'OpenCode (yours)']);
  });

  it('the shared bearer can never produce a (yours) consumer', async () => {
    const hub = makeHub();
    ep = await startConnectorEndpoint(hub, undefined, { agentTokens: agents });
    for (const h of ['Claude Code (yours)', 'OpenCode (yours)']) {
      await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'github__list_issues', arguments: {} } }, { 'x-yuri-consumer': h });
    }
    expect(hub.calls.map((c) => c.who)).toEqual(['Claude Code', 'Claude Code']);
  });

  it('an unknown or revoked token is 401, with or without a token store', async () => {
    ep = await startConnectorEndpoint(makeHub(), undefined, { agentTokens: agents });
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, {}, 'tok-revoked')).status).toBe(401);
    await ep.close();
    ep = await startConnectorEndpoint(makeHub());
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, {}, 'tok-claude')).status).toBe(401);
  });

  it('/agy/approve stays shared-bearer only', async () => {
    ep = await startConnectorEndpoint(makeHub(), async () => ({ decision: 'allow' }) as never, { agentTokens: agents });
    const post = (token: string) => fetch(`${ep!.baseUrl}/agy/approve?job=j1`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{}' });
    expect((await post('tok-claude')).status).toBe(401);
    expect((await post(ep.token)).status).toBe(200);
  });

  it('/agy/approve hands the handler a signal that aborts when the bridge hangs up', async () => {
    let seen: AbortSignal | undefined;
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    ep = await startConnectorEndpoint(makeHub(), async (_job, _body, signal) => {
      seen = signal;
      await held;
      return {};
    });
    const ac = new AbortController();
    const req = fetch(`${ep.baseUrl}/agy/approve?job=brain_x`, { method: 'POST', headers: { authorization: `Bearer ${ep.token}` }, body: '{}', signal: ac.signal }).catch(() => null);
    for (let i = 0; i < 50 && !seen; i++) await new Promise((r) => setTimeout(r, 10));
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen!.aborted).toBe(false);
    ac.abort();
    for (let i = 0; i < 50 && !seen!.aborted; i++) await new Promise((r) => setTimeout(r, 10));
    expect(seen!.aborted).toBe(true);
    release();
    await req;
  });

  it('binds the requested port and reports no fallback', async () => {
    const probe = await startConnectorEndpoint(makeHub());
    const port = Number(new URL(probe.baseUrl).port);
    await probe.close();
    ep = await startConnectorEndpoint(makeHub(), undefined, { port });
    expect(Number(new URL(ep.baseUrl).port)).toBe(port);
    expect(ep.fallback).toBeFalsy();
  });

  it('a busy port falls back to a free one and says so', async () => {
    const first = await startConnectorEndpoint(makeHub());
    const port = Number(new URL(first.baseUrl).port);
    try {
      ep = await startConnectorEndpoint(makeHub(), undefined, { port });
      expect(Number(new URL(ep.baseUrl).port)).not.toBe(port);
      expect(ep.fallback).toBe(true);
      expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' })).status).toBe(200);
    } finally { await first.close(); }
  });
});


describe('reach tools over the endpoint', () => {
  const reach = () => ({
    ask: async () => 'blue',
    remember: async () => ({ ok: true as const, memory: {} }),
    notify: () => {},
    record: () => {},
  });
  const names = (r: any) => r.result.tools.map((t: any) => t.name);

  it('lists and calls them only for a "(yours)" consumer', async () => {
    const hub = makeHub();
    const yours = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, hub, 'Claude Code (yours)', reach()) as any;
    expect(names(yours)).toEqual(expect.arrayContaining(['yuri_notify', 'yuri_ask_user', 'yuri_remember']));
    const shared = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, hub, 'opencode', reach()) as any;
    expect(names(shared)).not.toContain('yuri_ask_user');
    const none = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, hub, 'Claude Code (yours)') as any;
    expect(names(none)).not.toContain('yuri_ask_user');

    const call = { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'yuri_ask_user', arguments: { question: 'q?' } } };
    const ok = await handleRpc(call, hub, 'OpenCode (yours)', reach()) as any;
    expect(JSON.parse(ok.result.content[0].text)).toEqual({ answer: 'blue' });
    const denied = await handleRpc(call, hub, 'opencode', reach()) as any;
    expect(denied.result.isError).toBe(true);
    expect(hub.calls).toEqual([]); // never fell through to the hub
  });

  it('over HTTP an agent token reaches them and the shared bearer does not', async () => {
    ep = await startConnectorEndpoint(makeHub(), undefined, {
      agentTokens: { agentForToken: (t) => (t === 'agent-tok' ? 'claude' : null) },
      reach: reach(),
    });
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'yuri_notify', arguments: { message: 'hi' } } };
    const a = await rpc(body, {}, 'agent-tok');
    expect(JSON.parse(a.json.result.content[0].text)).toEqual({ ok: true });
    const b = await rpc(body);
    expect(b.json.result.isError).toBe(true);
  });

  it('aborts a pending ask when the agent hangs up', async () => {
    let sig: AbortSignal | undefined;
    const r = { ...reach(), ask: (_a: string, _q: string, signal?: AbortSignal) => { sig = signal; return new Promise<string | null>(() => {}); } };
    ep = await startConnectorEndpoint(makeHub(), undefined, { agentTokens: { agentForToken: (t) => (t === 'agent-tok' ? 'claude' : null) }, reach: r });
    const ac = new AbortController();
    const body = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'yuri_ask_user', arguments: { question: 'q?' } } };
    const req = fetch(ep.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer agent-tok' }, body: JSON.stringify(body), signal: ac.signal }).catch(() => null);
    await new Promise((ok) => setTimeout(ok, 100));
    ac.abort();
    await req;
    await new Promise((ok) => setTimeout(ok, 100));
    expect(sig?.aborted).toBe(true);
  });
});

describe('approval_prompt (Claude Code --permission-prompt-tool)', () => {
  const names = (r: any) => r.result.tools.map((t: any) => t.name);
  const prompt = (args: Record<string, unknown>) => ({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'approval_prompt', arguments: args, _meta: { 'claudecode/toolUseId': 'toolu_1' } } });
  const writeArgs = { tool_name: 'Write', input: { file_path: '/w/x.txt', content: 'hi\n' }, tool_use_id: 'toolu_1' };
  const answer = (r: any) => JSON.parse(r.result.content[0].text);

  it("is listed only for Yuri's own Claude Code jobs, and only when approvals are wired", async () => {
    const hub = makeHub();
    const claudeApprove = async () => ({ allow: true });
    expect(names(await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, hub, 'Claude Code', undefined, undefined, undefined, { claudeApprove }))).toContain('approval_prompt');
    for (const who of ['opencode', 'Yuri', 'Claude Code (yours)', 'OpenCode (yours)'] as Consumer[]) {
      expect(names(await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, hub, who, undefined, undefined, undefined, { claudeApprove })), who).not.toContain('approval_prompt');
    }
    expect(names(await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, hub, 'Claude Code'))).not.toContain('approval_prompt');
  });

  it('allow answers behavior allow with the original input as updatedInput', async () => {
    const seen: unknown[] = [];
    const claudeApprove = async (r: unknown) => { seen.push(r); return { allow: true }; };
    const r = await handleRpc(prompt(writeArgs), makeHub(), 'Claude Code', undefined, undefined, undefined, { claudeApprove, jobHint: 'job_abc' }) as any;
    expect(r.result.isError).toBe(false);
    expect(answer(r)).toEqual({ behavior: 'allow', updatedInput: { file_path: '/w/x.txt', content: 'hi\n' } });
    expect(seen).toEqual([{ toolName: 'Write', input: { file_path: '/w/x.txt', content: 'hi\n' }, jobHint: 'job_abc' }]);
  });

  it('deny and timeout answer behavior deny with the message; a failure denies too', async () => {
    const deny = await handleRpc(prompt(writeArgs), makeHub(), 'Claude Code', undefined, undefined, undefined, { claudeApprove: async () => ({ allow: false, message: 'The user declined.' }) }) as any;
    expect(answer(deny)).toEqual({ behavior: 'deny', message: 'The user declined.' });
    const timeout = await handleRpc(prompt(writeArgs), makeHub(), 'Claude Code', undefined, undefined, undefined, { claudeApprove: async () => ({ allow: false, message: 'No answer on screen in time.' }) }) as any;
    expect(answer(timeout)).toEqual({ behavior: 'deny', message: 'No answer on screen in time.' });
    const bare = await handleRpc(prompt(writeArgs), makeHub(), 'Claude Code', undefined, undefined, undefined, { claudeApprove: async () => ({ allow: false }) }) as any;
    expect(answer(bare)).toEqual({ behavior: 'deny', message: 'The user declined.' });
    const boom = await handleRpc(prompt(writeArgs), makeHub(), 'Claude Code', undefined, undefined, undefined, { claudeApprove: async () => { throw new Error('x'); } }) as any;
    expect(answer(boom).behavior).toBe('deny');
    const noTool = await handleRpc(prompt({ input: {} }), makeHub(), 'Claude Code', undefined, undefined, undefined, { claudeApprove: async () => ({ allow: true }) }) as any;
    expect(answer(noTool).behavior).toBe('deny');
  });

  it('a missing or non-object input is denied without asking (never allowed as {})', async () => {
    let asked = 0;
    const claudeApprove = async () => { asked++; return { allow: true }; };
    for (const input of [undefined, 'rm -rf /', ['a'], null]) {
      const r = await handleRpc(prompt({ tool_name: 'Bash', input }), makeHub(), 'Claude Code', undefined, undefined, undefined, { claudeApprove }) as any;
      expect(answer(r).behavior, String(input)).toBe('deny');
    }
    expect(asked).toBe(0);
  });

  it("hands the request's abort signal to the approver, so a killed job can withdraw its card", async () => {
    const ac = new AbortController();
    let got: AbortSignal | undefined;
    const claudeApprove = (r: { signal?: AbortSignal }) => new Promise<{ allow: boolean; message?: string }>((resolve) => {
      got = r.signal;
      r.signal?.addEventListener('abort', () => resolve({ allow: false, message: 'Withdrawn.' }));
    });
    const p = handleRpc(prompt(writeArgs), makeHub(), 'Claude Code', undefined, ac.signal, undefined, { claudeApprove });
    await Promise.resolve();
    expect(got).toBe(ac.signal);
    ac.abort();
    expect(answer(await p)).toEqual({ behavior: 'deny', message: 'Withdrawn.' });
  });

  it('is refused for every other consumer and never reaches the hub or the approver', async () => {
    const hub = makeHub();
    let asked = 0;
    const claudeApprove = async () => { asked++; return { allow: true }; };
    for (const who of ['opencode', 'Yuri', 'Claude Code (yours)', 'OpenCode (yours)'] as Consumer[]) {
      const r = await handleRpc(prompt(writeArgs), hub, who, undefined, undefined, undefined, { claudeApprove }) as any;
      expect(r.result.isError, who).toBe(true);
    }
    expect(asked).toBe(0);
    expect(hub.calls).toEqual([]);
  });

  it('over HTTP: the shared bearer gets it with its X-Yuri-Job hint; Yuri, the brain and agent tokens do not', async () => {
    const seen: any[] = [];
    ep = await startConnectorEndpoint(makeHub(), undefined, {
      claudeApprove: async (r) => { seen.push(r); return { allow: false, message: 'The user declined.' }; },
      brainToken: 'brain-tok',
      agentTokens: { agentForToken: (t) => (t === 'agent-tok' ? 'claude' : null) },
    });
    const ok = await rpc(prompt(writeArgs), { 'x-yuri-consumer': 'Claude Code', 'x-yuri-job': 'job_123' });
    expect(answer(ok.json)).toEqual({ behavior: 'deny', message: 'The user declined.' });
    expect(seen).toEqual([{ toolName: 'Write', input: writeArgs.input, jobHint: 'job_123', signal: expect.any(AbortSignal) }]);
    expect((await rpc(prompt(writeArgs), { 'x-yuri-consumer': 'Yuri' })).json.result.isError).toBe(true);
    expect((await rpc(prompt(writeArgs), {}, 'brain-tok')).json.result.isError).toBe(true);
    expect((await rpc(prompt(writeArgs), { 'x-yuri-job': 'job_9' }, 'agent-tok')).json.result.isError).toBe(true);
    expect(seen).toHaveLength(1);
  });
});

describe('CLI-brain runs (consumer "Yuri (<agent>)", identified only by the run token)', () => {
  const names = (r: any) => r.result.tools.map((t: any) => t.name);
  const call = (name: string, args: Record<string, unknown>, meta?: Record<string, unknown>) =>
    ({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args, ...(meta ? { _meta: meta } : {}) } });

  function setup(o: { approve?: (run: BrainRun, toolName: string, input: unknown, signal: AbortSignal) => Promise<{ allow: boolean; message?: string }>; grants?: RoutineGrants; specialistConnectors?: (callerSession: string | undefined, run: BrainRun | undefined) => Promise<string[] | null> } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-ep-runs-'));
    const runs = new BrainRuns(path.join(dir, 'runs.json'));
    const hub = makeHub();
    const saveMemory = vi.fn(async () => ({ ok: true as const, memory: {} }));
    const handlers = pluginHandlers({
      context: async (q) => `about ${q}`, sessionInfo: async () => null, projectBrief: async () => undefined, userName: () => 'Ankur',
      saveMemory, person: () => 'nobody', searchNotes: async () => '', readNote: () => '', updateNote: () => '',
      reach: { ask: async () => 'x', remember: async () => ({ ok: true, memory: {} }), notify: () => {}, record: () => {} },
      sessionWorkers: async () => [], sessionKind: async () => undefined, runDelegate: async () => '',
      grants: o.grants ?? new RoutineGrants(), record: () => {},
    });
    return {
      dir, runs, hub, saveMemory, handlers, specialistConnectors: o.specialistConnectors,
      start: () => startConnectorEndpoint(hub, undefined, {
        brainRun: (t) => runs.byToken(t), brainTools: handlers, grants: o.grants,
        ...(o.specialistConnectors ? { specialistConnectors: o.specialistConnectors } : {}),
        ...(o.approve ? { approveBrainTool: o.approve } : {}),
        claudeApprove: async () => ({ allow: true }),
      }),
      cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
    };
  }

  it('a live run token is consumer "Yuri (<agent>)" with hub + meta + approval_prompt + Yuri\'s tools; an ended one is 401', async () => {
    const s = setup({ approve: async () => ({ allow: true }) });
    ep = await s.start();
    const claude = s.runs.start({ agent: 'claude', sessionId: 'ses_c', kind: 'job', cwd: '/w', title: 't', workers: [] });
    const agy = s.runs.start({ agent: 'agy', sessionId: null, kind: 'think', cwd: '/w', title: 't', workers: [] });
    const list = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, {}, claude.token);
    expect(names(list.json)).toEqual([
      'github__list_issues', 'github__create_issue', 'find_connected_tools', 'use_connected_tool', 'approval_prompt',
      ...BRAIN_TOOLS.map((t) => t.name),
    ]);
    await rpc(call('github__list_issues', {}), {}, claude.token);
    await rpc(call('github__list_issues', {}), {}, agy.token);
    expect(s.hub.calls.map((c) => c.who)).toEqual(['Yuri (claude)', 'Yuri (agy)']);
    // Yuri's own tools answer for the run.
    const recall = await rpc(call('yuri_recall', { query: 'tea' }), {}, claude.token);
    expect(recall.json.result).toEqual({ content: [{ type: 'text', text: 'about tea' }], isError: false });
    await rpc(call('yuri_remember', { content: 'likes tea', type: 'preference' }), {}, agy.token);
    expect(s.saveMemory).toHaveBeenCalledWith('likes tea (via Antigravity)', 'Antigravity: likes tea', 'preference');
    s.runs.end(claude.token, 'done');
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, {}, claude.token)).status).toBe(401);
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, {}, agy.token)).status).toBe(200);
    s.cleanup();
  });

  it('X-Yuri-Consumer "Yuri (claude)" with the shared bearer is still "Claude Code", and sees no Yuri tools', async () => {
    const s = setup();
    ep = await s.start();
    const list = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { 'x-yuri-consumer': 'Yuri (claude)' });
    expect(names(list.json)).not.toContain('yuri_recall');
    await rpc(call('github__list_issues', {}), { 'x-yuri-consumer': 'Yuri (claude)' });
    expect(s.hub.calls.map((c) => c.who)).toEqual(['Claude Code']);
    const r = await rpc(call('yuri_recall', { query: 'x' }), { 'x-yuri-consumer': 'Yuri (agy)' });
    expect(r.json.result.isError).toBe(true);
    s.cleanup();
  });

  it('tools/list from a specialist run hides tools of other connectors', async () => {
    const specialistConnectors = vi.fn(async (_session: string | undefined, run: BrainRun | undefined) =>
      run?.specialistId === 'spec_1' ? ['github'] : null);
    const s = setup({ specialistConnectors });
    const run = s.runs.start({ agent: 'claude', sessionId: 'ses_spec', kind: 'job', cwd: '/w', title: 't', workers: [], specialistId: 'spec_1' });
    const gmail: HubTool = { ...tool, name: 'gmail__search_messages', connectorId: 'gmail', tool: 'search_messages' };
    const hub = { ...s.hub, tools: () => [...s.hub.tools(), gmail] };

    const listed = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, hub, 'Yuri (claude)', undefined, undefined, undefined, undefined, undefined, {
      run,
      specialistConnectors,
    });

    expect((listed as any).result.tools.map((t: any) => t.name)).toContain('github__list_issues');
    expect((listed as any).result.tools.map((t: any) => t.name)).not.toContain('gmail__search_messages');
    expect(specialistConnectors).toHaveBeenCalledWith('ses_spec', run);
    s.cleanup();
  });

  it('tools/call to a hidden connector is refused with the spec text', async () => {
    const s = setup({ specialistConnectors: async () => ['github'] });
    const run = s.runs.start({ agent: 'claude', sessionId: null, kind: 'job', cwd: '/w', title: 't', workers: [], specialistId: 'spec_1' });
    const gmail: HubTool = { ...tool, name: 'gmail__search_messages', connectorId: 'gmail', tool: 'search_messages' };
    const hub = { ...s.hub, tools: () => [...s.hub.tools(), gmail] };

    const result = await handleRpc(call('gmail__search_messages', {}), hub, 'Yuri (claude)', undefined, undefined, undefined, undefined, undefined, {
      run,
      specialistConnectors: async () => [],
    });

    expect((result as any).result).toEqual({
      content: [{ type: 'text', text: "This specialist isn't allowed to use gmail" }],
      isError: true,
    });
    expect(s.hub.calls).toEqual([]);
    s.cleanup();
  });

  it('yuri_* tools stay listed for a specialist run', async () => {
    const s = setup({ specialistConnectors: async () => ['github'] });
    const run = s.runs.start({ agent: 'claude', sessionId: null, kind: 'job', cwd: '/w', title: 't', workers: [], specialistId: 'spec_1' });

    const listed = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, s.hub, 'Yuri (claude)', undefined, undefined, undefined, undefined, undefined, {
      run,
      specialistConnectors: async () => ['github'],
      tools: s.handlers,
    } as any);

    expect((listed as any).result.tools.map((t: any) => t.name)).toContain('yuri_recall');
    expect((listed as any).result.tools.map((t: any) => t.name)).toContain('yuri_delegate');
    s.cleanup();
  });

  it('non-specialist callers keep seeing every hub tool', async () => {
    const s = setup({ specialistConnectors: async (_session, run) => run?.specialistId ? ['github'] : null });
    const run = s.runs.start({ agent: 'claude', sessionId: null, kind: 'job', cwd: '/w', title: 't', workers: [] });

    const listed = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, s.hub, 'Yuri (claude)', undefined, undefined, undefined, undefined, undefined, {
      run,
      specialistConnectors: s.specialistConnectors,
    } as any);

    expect((listed as any).result.tools.map((t: any) => t.name)).toContain('github__create_issue');
    s.cleanup();
  });

  it('a summary run is refused on every tools/call', async () => {
    let asked = 0;
    const s = setup({ approve: async () => { asked++; return { allow: true }; } });
    ep = await s.start();
    const sum = s.runs.start({ agent: 'claude', sessionId: 'ses_s', kind: 'summary', cwd: '/w', title: 'Summarising', workers: ['claude'] });
    for (const [name, args] of [
      ['github__list_issues', {}], ['find_connected_tools', { query: 'issue' }], ['use_connected_tool', { tool: 'github__list_issues', arguments: {} }],
      ['approval_prompt', { tool_name: 'Write', input: { file_path: '/x' } }], ['yuri_recall', { query: 'x' }],
      ['yuri_remember', { content: 'x', type: 'fact' }], ['yuri_delegate', { worker: 'claude', task: 't' }],
    ] as const) {
      const r = await rpc(call(name, args), {}, sum.token);
      expect(r.json.result.isError, name).toBe(true);
      expect(r.json.result.content[0].text, name).toContain('summary session');
    }
    expect(s.hub.calls).toEqual([]);
    expect(s.saveMemory).not.toHaveBeenCalled();
    expect(asked).toBe(0);
    s.cleanup();
  });

  it("approval_prompt goes to approveBrainTool with the run, in Claude Code's answer shape", async () => {
    const seen: any[] = [];
    const s = setup({ approve: async (run, toolName, input, signal) => { seen.push({ run: run.id, toolName, input, signal }); return toolName === 'Write' ? { allow: true } : { allow: false, message: 'The user declined.' }; } });
    ep = await s.start();
    const r = s.runs.start({ agent: 'claude', sessionId: 'ses_c', kind: 'job', cwd: '/w', title: 't', workers: [] });
    const ok = await rpc(call('approval_prompt', { tool_name: 'Write', input: { file_path: '/w/a', content: 'x' } }), {}, r.token);
    expect(JSON.parse(ok.json.result.content[0].text)).toEqual({ behavior: 'allow', updatedInput: { file_path: '/w/a', content: 'x' } });
    const no = await rpc(call('approval_prompt', { tool_name: 'Bash', input: { command: 'ls' } }), {}, r.token);
    expect(JSON.parse(no.json.result.content[0].text)).toEqual({ behavior: 'deny', message: 'The user declined.' });
    expect(seen.map((x) => [x.run, x.toolName])).toEqual([[r.id, 'Write'], [r.id, 'Bash']]);
    expect(seen[0].signal).toBeInstanceOf(AbortSignal);
    // agy has no permission-prompt tool: its runs are never offered one, and a call is refused unseen.
    const a = s.runs.start({ agent: 'agy', sessionId: 'ses_a', kind: 'job', cwd: '/w', title: 't', workers: [] });
    expect(names((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, {}, a.token)).json)).not.toContain('approval_prompt');
    expect((await rpc(call('approval_prompt', { tool_name: 'Write', input: { file_path: '/w/a' } }), {}, a.token)).json.result.isError).toBe(true);
    expect(seen).toHaveLength(2);
    // Not wired → the tool does not exist for the run.
    const bare = setup();
    await ep.close();
    ep = await bare.start();
    const r2 = bare.runs.start({ agent: 'claude', sessionId: null, kind: 'job', cwd: '/w', title: 't', workers: [] });
    expect(names((await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, {}, r2.token)).json)).not.toContain('approval_prompt');
    expect((await rpc(call('approval_prompt', { tool_name: 'Write', input: {} }), {}, r2.token)).json.result.isError).toBe(true);
    s.cleanup(); bare.cleanup();
  });

  it("a connector write from a routine run with a live grant is auto-approved by the run's session; yuri_session / yuri_grant are stripped", async () => {
    const grants = new RoutineGrants();
    const tok = grants.issue({ runId: 'run_1', routineName: 'Tidy', expiresAt: Date.now() + 60_000 });
    grants.bindSession(tok, 'ses_r');
    const other = grants.issue({ runId: 'run_2', routineName: 'Other', expiresAt: Date.now() + 60_000 });
    grants.bindSession(other, 'ses_other');
    const s = setup({ grants });
    ep = await s.start();
    const r = s.runs.start({ agent: 'claude', sessionId: null, kind: 'routine', cwd: '/w', title: 't', workers: [], routineRunId: 'run_1' });
    // Before the agent reports its session there is no grant to find.
    await rpc(call('github__create_issue', { title: 'A' }), {}, r.token);
    s.runs.bindSession(r.token, 'ses_r');
    await rpc(call('github__create_issue', { title: 'B', yuri_session: 'ses_other', yuri_grant: 'rg_forged' }), {}, r.token);
    // Neither _meta nor the stamp can borrow another session's grant.
    await rpc(call('use_connected_tool', { tool: 'github__create_issue', yuri_session: 'ses_other', arguments: { title: 'C', yuri_grant: 'rg_x' } }, { 'ai.opencode/sessionID': 'ses_other' }), {}, r.token);
    expect(s.hub.calls).toEqual([
      { name: 'github__create_issue', args: { title: 'A' }, who: 'Yuri (claude)' },
      { name: 'github__create_issue', args: { title: 'B' }, who: 'Yuri (claude)', grant: tok },
      { name: 'github__create_issue', args: { title: 'C' }, who: 'Yuri (claude)', grant: tok },
    ]);
    // The card groups by the run's session.
    expect(s.hub.origins.at(-1)).toEqual({ sessionId: 'ses_r' });
    // A run with no grant behind its session gets none.
    const plain = s.runs.start({ agent: 'agy', sessionId: 'ses_plain', kind: 'job', cwd: '/w', title: 't', workers: [] });
    await rpc(call('github__create_issue', { title: 'D' }, { 'ai.opencode/sessionID': 'ses_r' }), {}, plain.token);
    expect(s.hub.calls.at(-1)).toEqual({ name: 'github__create_issue', args: { title: 'D' }, who: 'Yuri (agy)' });
    s.cleanup();
  });

  it('without brainRun wired, a run token is just an unknown bearer', async () => {
    const s = setup();
    ep = await startConnectorEndpoint(s.hub);
    const r = s.runs.start({ agent: 'claude', sessionId: null, kind: 'job', cwd: '/w', title: 't', workers: [] });
    expect((await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' }, {}, r.token)).status).toBe(401);
    s.cleanup();
  });
});

describe('CLI-brain run grants are bound to the routine run', () => {
  const call = (title: string) => ({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'github__create_issue', arguments: { title } } });
  it('only a routine run whose routineRunId is the grant\'s run gets it', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-ep-grant-'));
    const runs = new BrainRuns(path.join(dir, 'runs.json'));
    const grants = new RoutineGrants();
    const tok = grants.issue({ runId: 'run_1', routineName: 'Tidy', expiresAt: Date.now() + 60_000 });
    grants.bindSession(tok, 'ses_1');
    const hub = makeHub();
    ep = await startConnectorEndpoint(hub, undefined, { brainRun: (t) => runs.byToken(t), grants });
    // A job (not a routine run) whose session happens to hold a grant.
    const job = runs.start({ agent: 'claude', sessionId: 'ses_1', kind: 'job', cwd: '/w', title: 't', workers: [] });
    await rpc(call('job'), {}, job.token);
    runs.end(job.token, 'done');
    // A routine run for a different routine run id.
    const wrong = runs.start({ agent: 'claude', sessionId: 'ses_1', kind: 'routine', cwd: '/w', title: 't', workers: [], routineRunId: 'run_2' });
    await rpc(call('wrong'), {}, wrong.token);
    runs.end(wrong.token, 'done');
    // A routine run without a routineRunId.
    const none = runs.start({ agent: 'claude', sessionId: 'ses_1', kind: 'routine', cwd: '/w', title: 't', workers: [] });
    await rpc(call('none'), {}, none.token);
    runs.end(none.token, 'done');
    const right = runs.start({ agent: 'claude', sessionId: 'ses_1', kind: 'routine', cwd: '/w', title: 't', workers: [], routineRunId: 'run_1' });
    await rpc(call('right'), {}, right.token);
    expect(hub.calls.map((c) => [c.args.title, c.grant])).toEqual([['job', undefined], ['wrong', undefined], ['none', undefined], ['right', tok]]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
