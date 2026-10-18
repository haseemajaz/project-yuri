import { createHash, randomBytes } from 'node:crypto'
import type { ConnectorManifest } from './types.js'

export interface TokenSet {
  accessToken: string
  refreshToken?: string
  expiresAt?: number
  scope?: string
}

/** PKCE (S256). 48 random bytes -> a 64-char base64url verifier. */
export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  return { verifier, challenge }
}

export function buildAuthorizeUrl(a: {
  authorizeUrl: string
  clientId: string
  redirectUri: string
  scopes: string[]
  state: string
  challenge: string
  scopeParam?: 'scope' | 'user_scope'
  extra?: Record<string, string>
}): string {
  const u = new URL(a.authorizeUrl)
  // Extra params go first, so a manifest cannot override state, PKCE, the client or the redirect.
  for (const [k, v] of Object.entries(a.extra ?? {})) u.searchParams.set(k, v)
  u.searchParams.set('response_type', 'code')
  u.searchParams.set('client_id', a.clientId)
  u.searchParams.set('redirect_uri', a.redirectUri)
  u.searchParams.set(a.scopeParam ?? 'scope', a.scopes.join(' '))
  u.searchParams.set('state', a.state)
  u.searchParams.set('code_challenge', a.challenge)
  u.searchParams.set('code_challenge_method', 'S256')
  return u.toString()
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null

/** Reads the standard token response and Slack's `authed_user`-nested one. Throws on error. */
export function parseTokenResponse(json: unknown, now: number): TokenSet {
  if (!isObj(json)) throw new Error('token response was not an object')
  if (json.ok === false || typeof json.error === 'string') {
    throw new Error(`token request failed: ${typeof json.error === 'string' ? json.error : 'unknown_error'}`)
  }
  const src: Obj =
    typeof json.access_token !== 'string' && isObj(json.authed_user) ? json.authed_user : json
  if (typeof src.access_token !== 'string' || !src.access_token) {
    throw new Error('token response had no access_token')
  }
  const t: TokenSet = { accessToken: src.access_token }
  if (typeof src.refresh_token === 'string') t.refreshToken = src.refresh_token
  if (typeof src.expires_in === 'number') t.expiresAt = now + src.expires_in * 1000
  const scope = typeof src.scope === 'string' ? src.scope : typeof json.scope === 'string' ? json.scope : undefined
  if (scope !== undefined) t.scope = scope
  return t
}

export function needsRefresh(t: TokenSet, now: number, skewMs = 120_000): boolean {
  return t.expiresAt !== undefined && now >= t.expiresAt - skewMs
}

/** Union of the OAuth scopes of every oauth-client manifest on an account, sorted and deduped. */
export function accountScopes(manifests: readonly ConnectorManifest[], account: string): string[] {
  const set = new Set<string>()
  for (const m of manifests) {
    if (m.account === account && m.auth.kind === 'oauth-client') m.auth.scopes.forEach((s) => set.add(s))
  }
  return [...set].sort()
}

/** `{{name}}` substitution; unknown names are left as written. */
export function renderTemplate(s: string, vars: Record<string, string>): string {
  return s.replace(/\{\{(\w+)\}\}/g, (m, k: string) => (Object.hasOwn(vars, k) ? vars[k]! : m))
}

/** The credential names a local server's `env` (and, for non-secrets, `args`) may template. */
export const CREDENTIAL_VARS = ['token', 'accessToken', 'clientId', 'clientSecret'] as const
export type CredentialVar = (typeof CREDENTIAL_VARS)[number]
export type CredentialVars = Partial<Record<CredentialVar, string>>

/**
 * Secrets may be templated into env only: argv is readable by every process on the Mac
 * (`ps`), so validateManifest rejects these in `args`, and renderLaunch never fills them there.
 */
export const ARGV_FORBIDDEN_VARS: readonly CredentialVar[] = ['token', 'accessToken', 'clientSecret']

const VAR_REF = /\{\{(\w+)\}\}/g
const refs = (s: string): string[] => [...s.matchAll(VAR_REF)].map((m) => m[1]!)
const isCredentialVar = (k: string): k is CredentialVar => (CREDENTIAL_VARS as readonly string[]).includes(k)

/**
 * Renders a local server's launch from the connection's credentials. An env entry that
 * names a credential the connection does not have is left out (rather than passed as a
 * literal `{{…}}`); a secret named in an arg renders empty. A templated `{{accessToken}}`
 * is the token at spawn time: it goes stale when refreshed, until the next reconnect.
 */
export function renderLaunch(
  t: { args: string[]; env?: Record<string, string> },
  vars: CredentialVars,
): { args: string[]; env: Record<string, string> } {
  const have: Record<string, string> = {}
  for (const k of CREDENTIAL_VARS) if (vars[k]) have[k] = vars[k]!
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(t.env ?? {})) {
    if (refs(v).some((r) => isCredentialVar(r) && !have[r])) continue
    env[k] = renderTemplate(v, have)
  }
  const argVars: Record<string, string> = {}
  for (const k of CREDENTIAL_VARS) argVars[k] = ARGV_FORBIDDEN_VARS.includes(k) ? '' : (have[k] ?? '')
  return { args: t.args.map((a) => renderTemplate(a, argVars)), env }
}

/** The credential vars named in an argument list that must never be there. */
export function forbiddenArgVars(args: readonly string[]): string[] {
  return [...new Set(args.flatMap(refs).filter((r) => (ARGV_FORBIDDEN_VARS as readonly string[]).includes(r)))]
}
