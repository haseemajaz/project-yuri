import { createServer, type RequestListener, type Server } from 'node:http';
import { parseTokenResponse, type TokenSet } from '@yuri/connectors';
import { CALLBACK_PAGE_CSP, callbackPage, type CallbackKind } from './callback-page';

export type OAuthErrorCode = 'invalid_grant' | 'denied' | 'timeout' | 'state_mismatch' | 'http';

/** Messages carry only status codes / provider error codes — never a token, code, secret or body. */
export class OAuthError extends Error {
  constructor(message: string, readonly code: OAuthErrorCode) {
    super(message);
    this.name = 'OAuthError';
  }
}

export const OAUTH_HTTP_TIMEOUT_MS = 15_000;

function isTimeout(e: unknown): boolean {
  const n = (e as { name?: string } | null)?.name;
  return n === 'TimeoutError' || n === 'AbortError';
}

async function timedFetch(f: typeof fetch, url: string, init: RequestInit, timeoutMs: number, what: string): Promise<Response> {
  try {
    return await f(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new OAuthError(`${what} ${isTimeout(e) ? 'timed out' : 'failed: network error'}`, 'http');
  }
}

/** https only; plain http solely for loopback dev servers. */
function assertSecureEndpoint(u: string, what: string): void {
  let url: URL;
  try { url = new URL(u); } catch { throw new OAuthError(`${what} is not a valid URL`, 'http'); }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new OAuthError(`${what} must use https`, 'http');
  }
}

/**
 * One-shot loopback listener for the OAuth redirect. Listens on 127.0.0.1 and, best effort,
 * on ::1 (a browser may resolve `localhost` to either). Closes both in every outcome.
 */
export function captureAuthCode(o: { port: number; state: string; timeoutMs?: number; /** Shown on the page: "Signed in to <label>". */ label?: string }): {
  ready: Promise<void>
  result: Promise<{ code: string }>
  cancel(): void
} {
  let settled = false;
  let timer: NodeJS.Timeout | undefined;
  let resolveResult!: (v: { code: string }) => void;
  let rejectResult!: (e: OAuthError) => void;
  const result = new Promise<{ code: string }>((res, rej) => { resolveResult = res; rejectResult = rej; });

  const handler: RequestListener = (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'GET' || url.pathname !== '/oauth/callback') {
      res.writeHead(404, { connection: 'close' }).end();
      return;
    }
    const page = (status: number, kind: CallbackKind) =>
      res.writeHead(status, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': CALLBACK_PAGE_CSP,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        connection: 'close',
      }).end(callbackPage(kind, o.label));
    if (settled) { page(410, 'expired'); return; }
    if (url.searchParams.get('state') !== o.state) {
      page(400, 'expired');
      finish(() => rejectResult(new OAuthError('oauth state mismatch', 'state_mismatch')));
      return;
    }
    const err = url.searchParams.get('error');
    if (err) {
      page(200, 'cancelled');
      finish(() => rejectResult(new OAuthError(`authorization denied${/^[\w.-]{1,64}$/.test(err) ? `: ${err}` : ''}`, 'denied')));
      return;
    }
    const code = url.searchParams.get('code');
    if (!code) {
      page(400, 'failed');
      finish(() => rejectResult(new OAuthError('callback had no code', 'http')));
      return;
    }
    page(200, 'success');
    finish(() => resolveResult({ code }));
  };
  const server = createServer(handler);
  let server6: Server | undefined;

  function finish(settle: () => void): void {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    for (const s of [server, server6]) {
      if (!s) continue;
      s.close();
      s.closeAllConnections();
    }
    settle();
  }

  const ready = new Promise<void>((res, rej) => {
    server.once('error', (e) => {
      finish(() => rejectResult(new OAuthError(`callback listener failed: ${(e as NodeJS.ErrnoException).code ?? 'error'}`, 'http')));
      rej(e);
    });
    server.listen(o.port, '127.0.0.1', () => {
      if (settled) { res(); return; }
      // Same port on IPv6 loopback; if it cannot bind (IPv6 off, port taken) carry on with IPv4 only.
      // `ready` waits for this attempt: the browser opens right after it and may try ::1 first.
      const s6 = createServer(handler);
      server6 = s6;
      s6.once('error', () => { s6.close(); if (server6 === s6) server6 = undefined; res(); });
      // Once bound, a later error on the ::1 side must not crash the daemon (no handler
      // left after the `once` above); IPv4 still serves the sign-in.
      s6.listen(o.port, '::1', () => { s6.on('error', () => {}); res(); });
    });
  });
  // Callers may only await one of the two; never leave the other unhandled.
  ready.catch(() => {});
  result.catch(() => {});

  timer = setTimeout(
    () => finish(() => rejectResult(new OAuthError('timed out waiting for sign-in', 'timeout'))),
    o.timeoutMs ?? 300_000,
  );

  return {
    ready,
    result,
    cancel: () => finish(() => rejectResult(new OAuthError('sign-in cancelled', 'denied'))),
  };
}

async function postToken(tokenUrl: string, params: Record<string, string>, fetchImpl: typeof fetch, now: number, timeoutMs: number): Promise<TokenSet> {
  const res = await timedFetch(fetchImpl, tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(params).toString(),
  }, timeoutMs, 'token request');
  let json: unknown;
  try { json = await res.json(); } catch { json = undefined; }
  try {
    if (!res.ok && !(typeof json === 'object' && json !== null && 'error' in json)) {
      throw new Error(`HTTP ${res.status}`);
    }
    return parseTokenResponse(json, now);
  } catch (e) {
    const msg = e instanceof Error ? e.message : '';
    if (msg.includes('invalid_grant')) throw new OAuthError('token request failed: invalid_grant', 'invalid_grant');
    const status = res.ok ? '' : ` (HTTP ${res.status})`;
    const detail = /^token request failed: [\w.-]+$/.test(msg) ? msg : 'token request failed';
    throw new OAuthError(`${detail}${status}`, 'http');
  }
}

export function exchangeCode(o: {
  tokenUrl: string; clientId: string; clientSecret?: string; code: string
  redirectUri: string; verifier: string; fetchImpl?: typeof fetch; timeoutMs?: number
}): Promise<TokenSet> {
  const p: Record<string, string> = {
    grant_type: 'authorization_code', code: o.code, redirect_uri: o.redirectUri,
    code_verifier: o.verifier, client_id: o.clientId,
  };
  if (o.clientSecret) p.client_secret = o.clientSecret;
  return postToken(o.tokenUrl, p, o.fetchImpl ?? fetch, Date.now(), o.timeoutMs ?? OAUTH_HTTP_TIMEOUT_MS);
}

export async function refreshToken(o: {
  tokenUrl: string; clientId: string; clientSecret?: string; refreshToken: string; fetchImpl?: typeof fetch; timeoutMs?: number
}): Promise<TokenSet> {
  const p: Record<string, string> = { grant_type: 'refresh_token', refresh_token: o.refreshToken, client_id: o.clientId };
  if (o.clientSecret) p.client_secret = o.clientSecret;
  const t = await postToken(o.tokenUrl, p, o.fetchImpl ?? fetch, Date.now(), o.timeoutMs ?? OAUTH_HTTP_TIMEOUT_MS);
  return t.refreshToken ? t : { ...t, refreshToken: o.refreshToken };
}

async function getJson(url: string, f: typeof fetch, timeoutMs: number): Promise<Record<string, unknown> | undefined> {
  try {
    const res = await f(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return undefined;
    const j: unknown = await res.json();
    return typeof j === 'object' && j !== null ? (j as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const strArr = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : undefined;

export async function discoverMcpAuth(serverUrl: string, fetchImpl: typeof fetch = fetch, timeoutMs = OAUTH_HTTP_TIMEOUT_MS): Promise<{
  authorizeUrl: string; tokenUrl: string; registrationUrl?: string; scopes?: string[]
}> {
  const origin = new URL(serverUrl).origin;
  let resource = await getJson(`${origin}/.well-known/oauth-protected-resource`, fetchImpl, timeoutMs);
  if (!resource) {
    try {
      const res = await fetchImpl(serverUrl, { method: 'GET', headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 401) {
        const m = /resource_metadata="([^"]+)"/.exec(res.headers.get('www-authenticate') ?? '');
        if (m) resource = await getJson(m[1]!, fetchImpl, timeoutMs);
      }
    } catch { /* fall through */ }
  }
  // Without protected-resource metadata, the MCP spec's fallback is the server's own origin.
  const issuer = strArr(resource?.authorization_servers)?.[0] ?? origin;
  const iu = new URL(issuer);
  const base = iu.origin;
  const path = iu.pathname === '/' ? '' : iu.pathname.replace(/\/$/, '');
  const meta =
    (path ? await getJson(`${base}/.well-known/oauth-authorization-server${path}`, fetchImpl, timeoutMs) : undefined) ??
    (await getJson(`${base}/.well-known/oauth-authorization-server`, fetchImpl, timeoutMs));
  if (
    !meta || typeof meta.authorization_endpoint !== 'string' || typeof meta.token_endpoint !== 'string'
  ) {
    throw new OAuthError('no OAuth authorization server metadata found', 'http');
  }
  assertSecureEndpoint(meta.authorization_endpoint, 'authorization_endpoint');
  assertSecureEndpoint(meta.token_endpoint, 'token_endpoint');
  if (typeof meta.registration_endpoint === 'string') assertSecureEndpoint(meta.registration_endpoint, 'registration_endpoint');
  const out: { authorizeUrl: string; tokenUrl: string; registrationUrl?: string; scopes?: string[] } = {
    authorizeUrl: meta.authorization_endpoint,
    tokenUrl: meta.token_endpoint,
  };
  if (typeof meta.registration_endpoint === 'string') out.registrationUrl = meta.registration_endpoint;
  const scopes = strArr(meta.scopes_supported);
  if (scopes) out.scopes = scopes;
  return out;
}

export async function registerClient(
  registrationUrl: string, redirectUri: string, fetchImpl: typeof fetch = fetch, timeoutMs = OAUTH_HTTP_TIMEOUT_MS,
): Promise<{ clientId: string; clientSecret?: string }> {
  const res = await timedFetch(fetchImpl, registrationUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        client_name: 'Yuri',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
  }, timeoutMs, 'client registration');
  if (!res.ok) throw new OAuthError(`client registration failed (HTTP ${res.status})`, 'http');
  let j: Record<string, unknown> = {};
  try { j = (await res.json()) as Record<string, unknown>; } catch { /* handled below */ }
  if (typeof j.client_id !== 'string' || !j.client_id) {
    throw new OAuthError('client registration returned no client_id', 'http');
  }
  return typeof j.client_secret === 'string'
    ? { clientId: j.client_id, clientSecret: j.client_secret }
    : { clientId: j.client_id };
}
