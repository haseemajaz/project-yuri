import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as http from 'http';
import type { AddressInfo } from 'net';
import { describeCiRun, probeHttp } from './watch-probes';

let server: http.Server;
let base: string;
beforeAll(async () => {
  server = http.createServer((req, res) => {
    res.statusCode = req.url === '/up' ? 200 : 503;
    res.end('ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('probeHttp', () => {
  it('succeeds on the expected status and says what it saw otherwise', async () => {
    expect(await probeHttp(`${base}/up`)).toEqual({ text: expect.stringContaining('HTTP 200'), exitZero: true });
    const down = await probeHttp(`${base}/down`);
    expect(down.exitZero).toBe(false);
    expect(down.text).toContain('HTTP 503 (waiting for 200)');
    expect((await probeHttp(`${base}/down`, 503)).exitZero).toBe(true);
  });

  it('refuses what is not an http(s) URL', async () => {
    expect((await probeHttp('file:///etc/passwd')).text).toMatch(/Only http/);
    expect((await probeHttp('not a url')).text).toMatch(/Not a valid URL/);
  });

  it('reports an unreachable host without throwing', async () => {
    const r = await probeHttp('http://127.0.0.1:1/');
    expect(r.exitZero).toBe(false);
    expect(r.text).toMatch(/not answering/);
  });
});

describe('describeCiRun', () => {
  it('waits while running and finishes on completion, pass or fail', () => {
    expect(describeCiRun('[{"status":"in_progress","name":"CI"}]', 'main')).toEqual({ text: '"CI" on main is in progress.', exitZero: false });
    expect(describeCiRun('[{"status":"completed","conclusion":"failure","name":"CI"}]', 'main')).toEqual({ text: '"CI" on main finished: failure.', exitZero: true });
  });

  it('copes with no runs and bad output', () => {
    expect(describeCiRun('[]', 'dev').text).toBe('No CI runs on dev yet.');
    expect(describeCiRun('oops', 'dev').exitZero).toBe(false);
  });
});
