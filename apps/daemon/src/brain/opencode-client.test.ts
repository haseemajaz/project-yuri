import { describe, expect, it } from 'vitest';
import { basicAuth, makeBrainClient } from './opencode-client.js';

describe('opencode client', () => {
  it('basicAuth encodes opencode:<password>', () => {
    expect(basicAuth('pw')).toBe('Basic b3BlbmNvZGU6cHc=');
  });

  it('sends Basic opencode:<pw> on every call', async () => {
    const seen: { url: string; auth: string | null }[] = [];
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      seen.push({ url: req.url, auth: req.headers.get('authorization') });
      return new Response(JSON.stringify({ version: '2.1.2' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const client = makeBrainClient('http://127.0.0.1:4196', 'pw', fakeFetch);
    await client.server.info();

    expect(seen).toHaveLength(1);
    expect(new URL(seen[0].url).pathname).toBe('/api/info');
    expect(seen[0].auth).toBe('Basic b3BlbmNvZGU6cHc=');
  });
});
