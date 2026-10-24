import { describe, expect, it, vi } from 'vitest';
import { BAD_REPLY, daemonClient, UNREACHABLE } from './client.js';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('daemonClient', () => {
  it('POSTs to <endpoint>/plugin/<method> with the bearer token', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => json(200, { value: 'hi' }));
    const c = daemonClient({ endpoint: 'http://127.0.0.1:4198/', token: 'pt', fetch: fetch as any });
    await expect(c.call('notes.search', { query: 'x' })).resolves.toEqual({ ok: true, value: 'hi' });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('http://127.0.0.1:4198/plugin/notes.search');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer pt');
    expect(new Headers(init.headers).get('content-type')).toBe('application/json');
    expect(JSON.parse(String(init.body))).toEqual({ query: 'x' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("returns the daemon's error text", async () => {
    const c = daemonClient({ endpoint: 'http://e', token: 't', fetch: (async () => json(401, { error: 'unauthorized' })) as any });
    await expect(c.call('recall', { query: 'q' })).resolves.toEqual({ ok: false, error: 'unauthorized' });
  });

  it('never throws: network failure, bad JSON and a missing value are errors', async () => {
    const down = daemonClient({ endpoint: 'http://e', token: 't', fetch: (async () => { throw new TypeError('fetch failed'); }) as any });
    await expect(down.call('recall', {})).resolves.toEqual({ ok: false, error: UNREACHABLE });
    // It answered, just not in JSON: not "unreachable" (that would send the user chasing a down daemon).
    const garbled = daemonClient({ endpoint: 'http://e', token: 't', fetch: (async () => new Response('<html>', { status: 200 })) as any });
    await expect(garbled.call('recall', {})).resolves.toEqual({ ok: false, error: BAD_REPLY });
    expect(BAD_REPLY).not.toBe(UNREACHABLE);
    const empty = daemonClient({ endpoint: 'http://e', token: 't', fetch: (async () => json(500, {})) as any });
    expect((await empty.call('recall', {})).ok).toBe(false);
  });

  it('times out after 5 s (longer only for ask and delegate)', async () => {
    // AbortSignal.timeout runs on a real timer fake timers cannot advance, so record the
    // requested ms and hand back a short real timeout.
    const real = AbortSignal.timeout.bind(AbortSignal);
    const asked: number[] = [];
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => { asked.push(ms); return real(5); });
    try {
      const hang = vi.fn((_u: string, init: RequestInit) => new Promise<Response>((_r, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
      }));
      const c = daemonClient({ endpoint: 'http://e', token: 't', fetch: hang as any });
      await expect(c.call('recall', {})).resolves.toEqual({ ok: false, error: UNREACHABLE });
      await c.call('grant.check', {});
      await c.call('ask', {});
      await c.call('delegate', {});
      expect(asked[0]).toBe(5_000);
      expect(asked[1]).toBe(5_000);
      expect(asked[2]).toBeGreaterThan(5 * 60_000);
      expect(asked[3]).toBeGreaterThan(10 * 60_000);
    } finally {
      spy.mockRestore();
    }
  });

  it("honours the caller's abort signal", async () => {
    const ac = new AbortController();
    const hang = vi.fn((_u: string, init: RequestInit) => new Promise<Response>((_r, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
    }));
    const c = daemonClient({ endpoint: 'http://e', token: 't', fetch: hang as any });
    const p = c.call('recall', {}, ac.signal);
    ac.abort();
    await expect(p).resolves.toEqual({ ok: false, error: UNREACHABLE });
  });
});
