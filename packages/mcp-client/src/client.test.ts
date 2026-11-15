import { afterEach, describe, expect, it, vi } from 'vitest';
import { MCPClient } from './client';

afterEach(() => vi.unstubAllGlobals());

function stubFetch() {
  const seen: Array<Record<string, string>> = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: { headers: Record<string, string>; body: string }) => {
      seen.push(init.headers);
      const { id } = JSON.parse(init.body);
      return new Response(JSON.stringify({ jsonrpc: '2.0', id, result: { content: [] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }),
  );
  return seen;
}

describe('MCPClient.setHeaders', () => {
  it('setHeaders changes the Authorization sent on the next request', async () => {
    const seen = stubFetch();
    const client = new MCPClient({
      name: 't',
      transport: 'http',
      url: 'http://127.0.0.1:1/mcp',
      headers: { Authorization: 'Bearer a' },
    });
    await client.callTool('x', {});
    client.setHeaders({ Authorization: 'Bearer b' });
    await client.callTool('x', {});
    expect(seen[0].Authorization).toBe('Bearer a');
    expect(seen[1].Authorization).toBe('Bearer b');
  });

  it('exposes tool annotations through the MCPTool type', () => {
    const tool: import('./types').MCPTool = {
      name: 'n',
      inputSchema: { type: 'object' },
      annotations: { readOnlyHint: true, destructiveHint: false, title: 'N' },
    };
    expect(tool.annotations?.readOnlyHint).toBe(true);
  });
});

describe('MCPClient start-up waits', () => {
  it('fails at once when a stdio server exits before answering initialize', async () => {
    const client = new MCPClient({
      name: 't', transport: 'stdio', command: process.execPath,
      args: ['-e', 'setTimeout(() => process.exit(3), 50)'], initializeTimeoutMs: 60_000,
    });
    const t0 = Date.now();
    await expect(client.connect()).rejects.toThrow(/exited/);
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it('gives up on initialize after the configured wait', async () => {
    const client = new MCPClient({
      name: 't', transport: 'stdio', command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'], initializeTimeoutMs: 200,
    });
    await expect(client.connect()).rejects.toThrow('MCP request timed out: initialize');
    await client.disconnect();
  });
});
