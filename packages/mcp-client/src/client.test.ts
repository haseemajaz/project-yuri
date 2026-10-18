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
