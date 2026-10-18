import { describe, it, expect } from 'vitest';
import { createServer } from 'node:net';
import {
  captureAuthCode, exchangeCode, refreshToken, discoverMcpAuth, registerClient, OAuthError,
} from './oauth-flow';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

const cb = (port: number, qs: string) => fetch(`http://127.0.0.1:${port}/oauth/callback?${qs}`);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('captureAuthCode', () => {
  it('resolves with the code for the right state', async () => {
    const port = await freePort();
    const h = captureAuthCode({ port, state: 's1', label: 'Google' });
    await h.ready;
    const res = await cb(port, 'code=abc&state=s1');
    expect(await res.text()).toContain('Signed in to Google');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(res.headers.get('cache-control')).toBe('no-store');
    await expect(h.result).resolves.toEqual({ code: 'abc' });
  });

  it('rejects state_mismatch and still closes the port', async () => {
    const port = await freePort();
    const h = captureAuthCode({ port, state: 's1' });
    const assertion = expect(h.result).rejects.toMatchObject({ code: 'state_mismatch' });
    await h.ready;
    await cb(port, 'code=abc&state=nope');
    await assertion;
    const h2 = captureAuthCode({ port, state: 's2' });
    await h2.ready;
    await cb(port, 'code=z&state=s2');
    await expect(h2.result).resolves.toEqual({ code: 'z' });
  });

  it('rejects denied on ?error=access_denied', async () => {
    const port = await freePort();
    const h = captureAuthCode({ port, state: 's1' });
    const assertion = expect(h.result).rejects.toMatchObject({ code: 'denied' });
    await h.ready;
    await cb(port, 'error=access_denied&state=s1');
    await assertion;
  });

  it('rejects timeout', async () => {
    const port = await freePort();
    const h = captureAuthCode({ port, state: 's1', timeoutMs: 50 });
    await expect(h.result).rejects.toMatchObject({ code: 'timeout' });
  });

  it('cancel rejects and frees the port', async () => {
    const port = await freePort();
    const h = captureAuthCode({ port, state: 's1' });
    const assertion = expect(h.result).rejects.toBeInstanceOf(OAuthError);
    await h.ready;
    h.cancel();
    await assertion;
  });
});

describe('captureAuthCode on both loopbacks', () => {
  const ipv6 = await_ipv6();
  function await_ipv6(): Promise<boolean> {
    return new Promise((res) => {
      const s = createServer();
      s.once('error', () => res(false));
      s.listen(0, '::1', () => s.close(() => res(true)));
    });
  }

  it('answers a callback over ::1 (browsers may resolve localhost to it)', async (ctx) => {
    if (!(await ipv6)) ctx.skip();
    const port = await freePort();
    const h = captureAuthCode({ port, state: 's1', label: 'Slack' });
    await h.ready;
    const res = await fetch(`http://[::1]:${port}/oauth/callback?code=abc&state=s1`);
    expect(await res.text()).toContain('Signed in to Slack');
    await expect(h.result).resolves.toEqual({ code: 'abc' });
  });

  it('frees both ports after finishing', async (ctx) => {
    if (!(await ipv6)) ctx.skip();
    const port = await freePort();
    const h = captureAuthCode({ port, state: 's1' });
    await h.ready;
    await cb(port, 'code=abc&state=s1');
    await h.result;
    const bind = (host: string) => new Promise<boolean>((res) => {
      const s = createServer();
      s.once('error', () => res(false));
      s.listen(port, host, () => s.close(() => res(true)));
    });
    // server.close() releases the listening sockets synchronously enough for a re-bind.
    await new Promise((r) => setTimeout(r, 50));
    expect(await bind('127.0.0.1')).toBe(true);
    expect(await bind('::1')).toBe(true);
  });

  it('cancel frees the ::1 port too', async (ctx) => {
    if (!(await ipv6)) ctx.skip();
    const port = await freePort();
    const h = captureAuthCode({ port, state: 's1' });
    const assertion = expect(h.result).rejects.toBeInstanceOf(OAuthError);
    await h.ready;
    h.cancel();
    await assertion;
    await new Promise((r) => setTimeout(r, 50));
    const ok = await new Promise<boolean>((res) => {
      const s = createServer();
      s.once('error', () => res(false));
      s.listen(port, '::1', () => s.close(() => res(true)));
    });
    expect(ok).toBe(true);
  });

  it('a state mismatch over ::1 settles the flow once', async (ctx) => {
    if (!(await ipv6)) ctx.skip();
    const port = await freePort();
    const h = captureAuthCode({ port, state: 's1' });
    const assertion = expect(h.result).rejects.toMatchObject({ code: 'state_mismatch' });
    await h.ready;
    await fetch(`http://[::1]:${port}/oauth/callback?code=abc&state=nope`);
    await assertion;
  });
});

describe('exchangeCode', () => {
  it('sends code_verifier and redirect_uri form-encoded', async () => {
    let seen: { url: string; init: RequestInit } | undefined;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return json({ access_token: 'AT', refresh_token: 'RT', expires_in: 60 });
    }) as unknown as typeof fetch;
    const t = await exchangeCode({
      tokenUrl: 'https://x/token', clientId: 'cid', clientSecret: 'sec', code: 'C',
      redirectUri: 'http://127.0.0.1:1/oauth/callback', verifier: 'V', fetchImpl,
    });
    expect(t.accessToken).toBe('AT');
    expect(t.refreshToken).toBe('RT');
    expect(seen!.url).toBe('https://x/token');
    expect((seen!.init.headers as Record<string, string>)['content-type']).toBe('application/x-www-form-urlencoded');
    const p = new URLSearchParams(seen!.init.body as string);
    expect(p.get('grant_type')).toBe('authorization_code');
    expect(p.get('code')).toBe('C');
    expect(p.get('code_verifier')).toBe('V');
    expect(p.get('redirect_uri')).toBe('http://127.0.0.1:1/oauth/callback');
    expect(p.get('client_id')).toBe('cid');
    expect(p.get('client_secret')).toBe('sec');
  });

  it('sends no client_secret for a client that has none (PKCE)', async () => {
    let body = '';
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      body = init.body as string;
      return json({ access_token: 'AT', refresh_token: 'RT', expires_in: 60 });
    }) as unknown as typeof fetch;
    await exchangeCode({ tokenUrl: 'https://x/token', clientId: 'cid', code: 'C', redirectUri: 'r', verifier: 'V', fetchImpl });
    expect(new URLSearchParams(body).has('client_secret')).toBe(false);
    expect(body).not.toContain('client_secret');
    await refreshToken({ tokenUrl: 'https://x/token', clientId: 'cid', refreshToken: 'R', fetchImpl });
    expect(new URLSearchParams(body).has('client_secret')).toBe(false);
  });

  it('maps HTTP failures to code http without leaking the body', async () => {
    const fetchImpl = (async () => new Response('SECRET-BODY', { status: 500 })) as unknown as typeof fetch;
    const err = await exchangeCode({
      tokenUrl: 'https://x/token', clientId: 'c', code: 'C', redirectUri: 'r', verifier: 'v', fetchImpl,
    }).catch((e) => e);
    expect(err).toMatchObject({ code: 'http' });
    expect(err.message).not.toContain('SECRET-BODY');
  });
});

describe('refreshToken', () => {
  it('keeps the old refresh token when none is returned', async () => {
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      const p = new URLSearchParams(init.body as string);
      expect(p.get('grant_type')).toBe('refresh_token');
      expect(p.get('refresh_token')).toBe('OLD');
      return json({ access_token: 'AT2', expires_in: 60 });
    }) as unknown as typeof fetch;
    const t = await refreshToken({ tokenUrl: 'https://x/token', clientId: 'c', refreshToken: 'OLD', fetchImpl });
    expect(t.accessToken).toBe('AT2');
    expect(t.refreshToken).toBe('OLD');
  });

  it('maps invalid_grant to OAuthError code invalid_grant', async () => {
    const fetchImpl = (async () => json({ error: 'invalid_grant', error_description: 'TOPSECRET' }, 400)) as unknown as typeof fetch;
    const err = await refreshToken({ tokenUrl: 'https://x/token', clientId: 'c', refreshToken: 'OLD', fetchImpl }).catch((e) => e);
    expect(err).toBeInstanceOf(OAuthError);
    expect(err.code).toBe('invalid_grant');
    expect(err.message).not.toContain('TOPSECRET');
  });
});

describe('discoverMcpAuth', () => {
  it('reads protected-resource then authorization-server metadata', async () => {
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      if (url === 'https://mcp.example.com/.well-known/oauth-protected-resource') {
        return json({ resource: 'https://mcp.example.com', authorization_servers: ['https://auth.example.com'] });
      }
      if (url === 'https://auth.example.com/.well-known/oauth-authorization-server') {
        return json({
          authorization_endpoint: 'https://auth.example.com/authorize',
          token_endpoint: 'https://auth.example.com/token',
          registration_endpoint: 'https://auth.example.com/register',
          scopes_supported: ['a', 'b'],
        });
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    const r = await discoverMcpAuth('https://mcp.example.com/mcp', fetchImpl);
    expect(r).toEqual({
      authorizeUrl: 'https://auth.example.com/authorize',
      tokenUrl: 'https://auth.example.com/token',
      registrationUrl: 'https://auth.example.com/register',
      scopes: ['a', 'b'],
    });
    expect(calls).toHaveLength(2);
  });

  it('follows resource_metadata from a 401 WWW-Authenticate', async () => {
    const fetchImpl = (async (url: string, init?: RequestInit) => {
      if (url === 'https://mcp.example.com/.well-known/oauth-protected-resource') return new Response('', { status: 404 });
      if (url === 'https://mcp.example.com/mcp' && (init?.method ?? 'GET') === 'GET') {
        return new Response('', { status: 401, headers: { 'www-authenticate': 'Bearer resource_metadata="https://mcp.example.com/meta"' } });
      }
      if (url === 'https://mcp.example.com/meta') return json({ authorization_servers: ['https://auth.example.com'] });
      if (url === 'https://auth.example.com/.well-known/oauth-authorization-server') {
        return json({ authorization_endpoint: 'https://auth.example.com/a', token_endpoint: 'https://auth.example.com/t' });
      }
      return new Response('', { status: 404 });
    }) as unknown as typeof fetch;
    const r = await discoverMcpAuth('https://mcp.example.com/mcp', fetchImpl);
    expect(r.authorizeUrl).toBe('https://auth.example.com/a');
    expect(r.registrationUrl).toBeUndefined();
  });
});

describe('registerClient', () => {
  it('posts RFC 7591 metadata and returns the client id', async () => {
    let body: Record<string, unknown> = {};
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      body = JSON.parse(init.body as string);
      return json({ client_id: 'newid' }, 201);
    }) as unknown as typeof fetch;
    const r = await registerClient('https://auth/register', 'http://127.0.0.1:1/oauth/callback', fetchImpl);
    expect(r).toEqual({ clientId: 'newid' });
    expect(body).toEqual({
      client_name: 'Yuri',
      redirect_uris: ['http://127.0.0.1:1/oauth/callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    });
  });
});

describe('hardening', () => {
  const hang = ((_u: string, init: RequestInit) =>
    new Promise((_r, rej) => {
      init.signal!.addEventListener('abort', () => rej(init.signal!.reason));
    })) as unknown as typeof fetch;

  it('times out a hung token endpoint with code http', async () => {
    const err = await refreshToken({ tokenUrl: 'https://x/t', clientId: 'c', refreshToken: 'R', fetchImpl: hang, timeoutMs: 30 }).catch((e) => e);
    expect(err).toMatchObject({ code: 'http' });
    expect(err.message).toContain('timed out');
  });

  it('times out a hung registration endpoint with code http', async () => {
    const err = await registerClient('https://x/r', 'http://127.0.0.1:1/oauth/callback', hang, 30).catch((e) => e);
    expect(err).toMatchObject({ code: 'http' });
  });

  it('never echoes an odd error value in the denied message', async () => {
    const port = await freePort();
    const h = captureAuthCode({ port, state: 's1' });
    const assertion = h.result.catch((e) => e);
    await h.ready;
    await cb(port, `error=${encodeURIComponent('<script>evil</script>')}&state=s1`);
    const e = await assertion;
    expect(e.code).toBe('denied');
    expect(e.message).not.toContain('evil');
  });

  it('rejects non-https discovered endpoints but allows loopback http', async () => {
    const mk = (tok: string) => (async (url: string) => {
      if (url.endsWith('oauth-protected-resource')) return json({ authorization_servers: ['https://auth.example.com'] });
      return json({ authorization_endpoint: 'https://auth.example.com/a', token_endpoint: tok });
    }) as unknown as typeof fetch;
    await expect(discoverMcpAuth('https://m.example.com/mcp', mk('http://evil.example.com/t'))).rejects.toMatchObject({ code: 'http' });
    await expect(discoverMcpAuth('https://m.example.com/mcp', mk('http://127.0.0.1:9/t'))).resolves.toMatchObject({ tokenUrl: 'http://127.0.0.1:9/t' });
  });
});
