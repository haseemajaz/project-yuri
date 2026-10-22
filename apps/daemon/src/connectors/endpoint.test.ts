import { afterEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { formatToolHits, handleRpc, startConnectorEndpoint, type ConnectorEndpoint } from './endpoint';
import type { Consumer, HubTool } from './hub';

const tool: HubTool = {
  name: 'github__list_issues', connectorId: 'github', tool: 'list_issues', description: 'List issues',
  inputSchema: { type: 'object', properties: { repo: { type: 'string' } } }, mode: 'free',
};
const writeTool: HubTool = { ...tool, name: 'github__create_issue', tool: 'create_issue', description: 'Create', mode: 'ask' };

function makeHub() {
  const calls: Array<{ name: string; args: Record<string, unknown>; who: Consumer; grant?: string }> = [];
  return {
    calls,
    tools: () => [tool, writeTool],
    searchTools: (q: string) => (q === 'issue' ? [tool] : []),
    callTool: async (name: string, args: Record<string, unknown>, who: Consumer, grant?: string) => {
      calls.push({ name, args, who, ...(grant !== undefined ? { grant } : {}) });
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
    expect(hub.calls.map((c) => c.who)).toEqual(['Claude Code', 'opencode']);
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

  it('strips yuri_grant from a direct tool call and passes it to callTool', async () => {
    const hub = makeHub();
    await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'github__create_issue', arguments: { title: 'A', yuri_grant: 'rg_x' } } }, hub, 'opencode');
    expect(hub.calls).toEqual([{ name: 'github__create_issue', args: { title: 'A' }, who: 'opencode', grant: 'rg_x' }]);
  });

  it('strips yuri_grant from use_connected_tool arguments and passes it to callTool', async () => {
    const hub = makeHub();
    await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'use_connected_tool', arguments: { tool: 'github__create_issue', arguments: { title: 'B', yuri_grant: 'rg_x' } } } }, hub, 'opencode');
    expect(hub.calls).toEqual([{ name: 'github__create_issue', args: { title: 'B' }, who: 'opencode', grant: 'rg_x' }]);
  });

  it('takes yuri_grant from use_connected_tool outer arguments too, never forwarding it', async () => {
    const hub = makeHub();
    await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'use_connected_tool', arguments: { tool: 'github__create_issue', yuri_grant: 'rg_outer', arguments: { title: 'C' } } } }, hub, 'Claude Code');
    expect(hub.calls).toEqual([{ name: 'github__create_issue', args: { title: 'C' }, who: 'Claude Code', grant: 'rg_outer' }]);
  });

  it('a call without yuri_grant passes no grant; a non-string one is dropped, not forwarded', async () => {
    const hub = makeHub();
    await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'github__create_issue', arguments: { title: 'A' } } }, hub, 'opencode');
    await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'github__create_issue', arguments: { title: 'A', yuri_grant: 42 } } }, hub, 'opencode');
    expect(hub.calls).toEqual([
      { name: 'github__create_issue', args: { title: 'A' }, who: 'opencode' },
      { name: 'github__create_issue', args: { title: 'A' }, who: 'opencode' },
    ]);
    expect('grant' in hub.calls[0]!).toBe(false);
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
    expect(hub.calls.map((c) => c.who)).toEqual(['opencode', 'opencode']);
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
