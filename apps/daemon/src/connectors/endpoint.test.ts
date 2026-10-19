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
