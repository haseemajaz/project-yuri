// Sign-in, refresh and request headers for ConnectorHub. Every secret handled here goes
// only to the SecretStore (via ctx) or into the platform's own Authorization header.

import { randomBytes } from 'node:crypto';
import {
  accountScopes, buildAuthorizeUrl, createPkce, needsRefresh, type ConnectorManifest, type TokenSet,
} from '@yuri/connectors';
import type { AccountSecrets } from './secret-store';
import {
  OAuthError, captureAuthCode, discoverMcpAuth, exchangeCode, refreshToken, registerClient,
} from './oauth-flow';

/** The OAuth network/listener calls, injectable for tests. */
export interface OAuthOps {
  captureAuthCode: typeof captureAuthCode;
  exchangeCode: typeof exchangeCode;
  refreshToken: typeof refreshToken;
  discoverMcpAuth: typeof discoverMcpAuth;
  registerClient: typeof registerClient;
}

export const defaultOAuthOps: OAuthOps = { captureAuthCode, exchangeCode, refreshToken, discoverMcpAuth, registerClient };

export interface SignInCtx {
  ops: OAuthOps;
  redirectPort: number;
  openUrl(url: string): void;
  /** Every known manifest — the scopes of an account are the union over its connectors. */
  manifests: readonly ConnectorManifest[];
  read(account: string): Promise<AccountSecrets>;
  write(account: string, s: AccountSecrets): Promise<void>;
  /** Token endpoint per mcp-oauth account, from discovery (re-discovered if missing). */
  mcpTokenUrls: Map<string, string>;
  /** OAuth clients Yuri ships, by name (manifest `auth.builtinClient`). */
  builtinClients?: BuiltinClients;
}

export interface OAuthClient { clientId: string; clientSecret?: string }
export type BuiltinClients = Record<string, OAuthClient>;

/** The saved sign-in is gone or rejected — the user has to connect again. */
export class NeedsAuthError extends Error {
  /** What the card should say, when it is not the generic "sign-in expired". */
  constructor(message: string, readonly detail?: string) {
    super(message);
  }
}

const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
export const builtinMissingMessage = (name: string) =>
  `Yuri's built-in ${titleCase(name)} client is not configured — use your own client.`;

/** The built-in client this connector may sign in with, if the daemon has it configured. */
export function builtinClientFor(m: ConnectorManifest, builtins: BuiltinClients | undefined): OAuthClient | undefined {
  if (m.custom || m.auth.kind !== 'oauth-client' || !m.auth.builtinClient) return undefined;
  const c = builtins?.[m.auth.builtinClient];
  return c && c.clientId ? c : undefined;
}

/** The client an oauth-client account signed in with: its own, or the built-in it names. */
export function accountClient(m: ConnectorManifest, s: AccountSecrets, builtins: BuiltinClients | undefined): OAuthClient | undefined {
  if (s.clientSource === 'builtin') return builtinClientFor(m, builtins);
  return s.clientId ? { clientId: s.clientId, ...(s.clientSecret ? { clientSecret: s.clientSecret } : {}) } : undefined;
}

/** The loopback redirect for this connector: 127.0.0.1, or `localhost` where its platform requires that (Slack PKCE). */
export const redirectUri = (ctx: { redirectPort: number }, m: ConnectorManifest) =>
  `http://${m.auth.kind === 'oauth-client' && m.auth.redirectHost === 'localhost' ? 'localhost' : '127.0.0.1'}:${ctx.redirectPort}/oauth/callback`;

export const needsSignIn = (m: ConnectorManifest) => m.auth.kind === 'oauth-client' || m.auth.kind === 'mcp-oauth';

export function secretValues(s: AccountSecrets | null | undefined): string[] {
  if (!s) return [];
  return [
    s.clientSecret, s.staticToken, s.token?.accessToken, s.token?.refreshToken, s.registeredClient?.clientSecret,
  ].filter((v): v is string => typeof v === 'string' && v.length > 0);
}

/** The header a pasted token travels in, for an oauth-client connector that allows one (GitHub). */
const fallbackFor = (m: ConnectorManifest) => (m.auth.kind === 'oauth-client' ? m.auth.tokenFallback : undefined);

export function headersFor(m: ConnectorManifest, s: AccountSecrets): Record<string, string> {
  const fb = fallbackFor(m);
  // A pasted token wins over any OAuth bearer; signIn never leaves both on one account.
  if (fb && s.staticToken) return { [fb.header]: `${fb.prefix ?? ''}${s.staticToken}` };
  if (m.auth.kind === 'token' && s.staticToken) return { [m.auth.header]: `${m.auth.prefix ?? ''}${s.staticToken}` };
  if (needsSignIn(m) && s.token) return { Authorization: `Bearer ${s.token.accessToken}` };
  return {};
}

/** Stores whatever the connector needs (token, client, sign-in result) for its account. */
export async function signIn(ctx: SignInCtx, m: ConnectorManifest, fields: Record<string, string>): Promise<void> {
  const account = m.account;
  const s = await ctx.read(account);
  const field = (k: string) => fields[k]?.trim() || undefined;
  switch (m.auth.kind) {
    case 'none':
      return;
    case 'token': {
      const token = field('token') ?? s.staticToken;
      if (!token) throw new Error('A token is required.');
      await ctx.write(account, { ...s, staticToken: token });
      return;
    }
    case 'oauth-client': {
      // A pasted token (where the manifest allows one) replaces any OAuth sign-in outright: no
      // client, no token, no clientSource — a static-token account is told apart by staticToken.
      const pasted = m.auth.tokenFallback ? field('token') : undefined;
      if (pasted) {
        const { clientId: _i, clientSecret: _c, clientSource: _s, token: _t, ...rest } = s;
        await ctx.write(account, { ...rest, staticToken: pasted });
        return;
      }
      // Typed fields → the account's own stored client → Yuri's built-in client.
      const own = s.clientSource === 'builtin' ? {} : { clientId: s.clientId, clientSecret: s.clientSecret };
      const typedId = field('clientId');
      const typedSecret = field('clientSecret');
      const builtin = typedId || typedSecret || own.clientId ? undefined : builtinClientFor(m, ctx.builtinClients);
      let clientId: string | undefined, clientSecret: string | undefined, withClient: AccountSecrets;
      if (builtin) {
        // Never stored as if it were the user's: refresh and launch resolve it from deps.
        const { clientId: _id, clientSecret: _secret, staticToken: _st, ...rest } = s;
        clientId = builtin.clientId;
        clientSecret = builtin.clientSecret;
        withClient = { ...rest, clientSource: 'builtin' };
      } else {
        clientId = typedId ?? own.clientId;
        clientSecret = typedSecret ?? own.clientSecret;
        if (!clientId) throw new Error('A Client ID is required.');
        const { staticToken: _st, ...rest } = s;
        withClient = { ...rest, clientId, clientSource: 'own', ...(clientSecret ? { clientSecret } : {}) };
      }
      // Nothing is stored until the exchange succeeds: a cancelled or failed sign-in must leave
      // the account (a working token, its own client) exactly as it was.
      const token = await authorize(ctx, {
        authorizeUrl: m.auth.authorizeUrl,
        tokenUrl: m.auth.tokenUrl,
        scopes: accountScopes(ctx.manifests, account),
        ...(m.auth.scopeParam ? { scopeParam: m.auth.scopeParam } : {}),
        ...(m.auth.extraAuthParams ? { extra: m.auth.extraAuthParams } : {}),
        clientId,
        ...(clientSecret ? { clientSecret } : {}),
        label: signInLabel(m, ctx.manifests),
        redirectUri: redirectUri(ctx, m),
      });
      await ctx.write(account, { ...withClient, token });
      return;
    }
    case 'mcp-oauth': {
      if (m.transport.type !== 'remote-mcp') throw new Error('Automatic sign-in needs a remote MCP server.');
      const disc = await ctx.ops.discoverMcpAuth(m.transport.url);
      ctx.mcpTokenUrls.set(account, disc.tokenUrl);
      let reg = s.registeredClient;
      if (!reg) {
        if (!disc.registrationUrl) throw new Error('This server does not support automatic sign-in.');
        reg = await ctx.ops.registerClient(disc.registrationUrl, redirectUri(ctx, m));
        await ctx.write(account, { ...s, registeredClient: reg });
      }
      const token = await authorize(ctx, {
        authorizeUrl: disc.authorizeUrl,
        tokenUrl: disc.tokenUrl,
        scopes: disc.scopes ?? [],
        clientId: reg.clientId,
        ...(reg.clientSecret ? { clientSecret: reg.clientSecret } : {}),
        label: signInLabel(m, ctx.manifests),
        redirectUri: redirectUri(ctx, m),
      });
      await ctx.write(account, { ...s, registeredClient: reg, token });
      return;
    }
  }
}

/**
 * Who the browser's "Signed in to …" page names: the provider when several cards share
 * one sign-in (Gmail, Drive… → "Google"), otherwise the connector's own name.
 */
export function signInLabel(m: ConnectorManifest, manifests: readonly ConnectorManifest[]): string {
  const shared = manifests.filter((x) => x.account === m.account).length > 1;
  return shared ? m.account.charAt(0).toUpperCase() + m.account.slice(1) : m.name;
}

/** PKCE authorization-code flow. The browser opens only once the redirect listener is up. */
async function authorize(ctx: SignInCtx, a: {
  authorizeUrl: string; tokenUrl: string; scopes: string[]; clientId: string; clientSecret?: string
  scopeParam?: 'scope' | 'user_scope'; extra?: Record<string, string>; label: string; redirectUri: string
}): Promise<TokenSet> {
  const { verifier, challenge } = createPkce();
  const state = randomBytes(16).toString('hex');
  const cap = ctx.ops.captureAuthCode({ port: ctx.redirectPort, state, label: a.label });
  try {
    await cap.ready;
  } catch {
    cap.cancel();
    throw new Error(`Could not listen for the sign-in redirect on port ${ctx.redirectPort}.`);
  }
  ctx.openUrl(buildAuthorizeUrl({
    authorizeUrl: a.authorizeUrl,
    clientId: a.clientId,
    redirectUri: a.redirectUri,
    scopes: a.scopes,
    state,
    challenge,
    ...(a.scopeParam ? { scopeParam: a.scopeParam } : {}),
    ...(a.extra ? { extra: a.extra } : {}),
  }));
  const { code } = await cap.result;
  return ctx.ops.exchangeCode({
    tokenUrl: a.tokenUrl,
    clientId: a.clientId,
    ...(a.clientSecret ? { clientSecret: a.clientSecret } : {}),
    code,
    redirectUri: a.redirectUri,
    verifier,
  });
}

/** Current secrets, refreshed first if the access token is (nearly) expired. Throws NeedsAuthError when it cannot be. */
export async function refreshIfNeeded(ctx: SignInCtx, m: ConnectorManifest, now: number): Promise<{ secrets: AccountSecrets; refreshed: boolean }> {
  const account = m.account;
  const s = await ctx.read(account);
  if (!needsSignIn(m)) return { secrets: s, refreshed: false };
  // A pasted token neither expires nor refreshes.
  if (fallbackFor(m) && s.staticToken) return { secrets: s, refreshed: false };
  if (!s.token) throw new NeedsAuthError('not signed in');
  if (m.auth.kind === 'oauth-client' && s.clientSource === 'builtin' && !builtinClientFor(m, ctx.builtinClients)) {
    // Its server cannot validate tokens without the client either, so this holds even for a fresh token.
    const msg = builtinMissingMessage(m.auth.builtinClient ?? 'OAuth');
    throw new NeedsAuthError(msg, msg);
  }
  if (!needsRefresh(s.token, now)) return { secrets: s, refreshed: false };
  if (!s.token.refreshToken) throw new NeedsAuthError('sign-in expired');

  let tokenUrl: string, clientId: string | undefined, clientSecret: string | undefined;
  if (m.auth.kind === 'oauth-client') {
    tokenUrl = m.auth.tokenUrl;
    const client = accountClient(m, s, ctx.builtinClients);
    clientId = client?.clientId;
    clientSecret = client?.clientSecret;
  } else {
    if (m.transport.type !== 'remote-mcp') throw new NeedsAuthError('no server url');
    tokenUrl = ctx.mcpTokenUrls.get(account) ?? (await ctx.ops.discoverMcpAuth(m.transport.url)).tokenUrl;
    ctx.mcpTokenUrls.set(account, tokenUrl);
    clientId = s.registeredClient?.clientId;
    clientSecret = s.registeredClient?.clientSecret;
  }
  if (!clientId) throw new NeedsAuthError('no client id');
  try {
    const token = await ctx.ops.refreshToken({
      tokenUrl, clientId, ...(clientSecret ? { clientSecret } : {}), refreshToken: s.token.refreshToken,
    });
    const next = { ...s, token };
    await ctx.write(account, next);
    return { secrets: next, refreshed: true };
  } catch (e) {
    if (e instanceof OAuthError && e.code === 'invalid_grant') throw new NeedsAuthError('sign-in was revoked or expired');
    throw e;
  }
}
