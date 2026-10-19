import { CATEGORIES, type Category, type ConnectorManifest } from './types.js'
import { forbiddenArgVars } from './oauth.js'

export type ValidationResult =
  | { ok: true; manifest: ConnectorManifest }
  | { ok: false; errors: string[] }

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const AUTH_KINDS = ['none', 'token', 'oauth-client', 'mcp-oauth']
const TRANSPORT_TYPES = ['remote-mcp', 'local-mcp', 'local-http']

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0
const isStrArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')
const isStrMap = (v: unknown): boolean =>
  isObj(v) && Object.values(v).every((x) => typeof x === 'string')

function isLoopback(u: URL): boolean {
  return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]'
}

/** https, or plain http only to a loopback host (local servers). */
function checkUrl(raw: unknown, path: string, errors: string[], loopbackOnlyHttp = true): void {
  if (!isStr(raw)) {
    errors.push(`${path} must be a non-empty string`)
    return
  }
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    errors.push(`${path} is not a valid URL`)
    return
  }
  if (u.protocol === 'https:') return
  if (loopbackOnlyHttp && u.protocol === 'http:' && isLoopback(u)) return
  errors.push(`${path} must use https (http is only allowed for localhost / 127.0.0.1)`)
}

/** Strictly https (no loopback exception): the daemon fetches these. */
function checkHttpsUrl(raw: unknown, path: string, errors: string[]): void {
  let ok = false
  if (typeof raw === 'string') {
    try { ok = new URL(raw).protocol === 'https:' } catch { /* invalid */ }
  }
  if (!ok) errors.push(`${path} must be an https URL`)
}

function checkTransport(t: unknown, errors: string[]): void {
  if (!isObj(t)) {
    errors.push('transport must be an object')
    return
  }
  if (typeof t.type !== 'string' || !TRANSPORT_TYPES.includes(t.type)) {
    errors.push(`transport.type must be one of ${TRANSPORT_TYPES.join(', ')}`)
    return
  }
  if (t.type === 'remote-mcp') {
    checkUrl(t.url, 'transport.url', errors)
    if (t.protocol !== undefined && t.protocol !== 'sse') errors.push('transport.protocol must be "sse" when set')
    if (t.headers !== undefined) {
      if (!isStrMap(t.headers)) errors.push('transport.headers must be a string map')
      else if (Object.keys(t.headers as Obj).some((k) => !/^[A-Za-z0-9-]+$/.test(k))) {
        errors.push('transport.headers names may only contain letters, digits and hyphens')
      }
    }
    return
  }
  if (!isStr(t.command)) errors.push('transport.command must be a non-empty string')
  if (!isStrArray(t.args)) {
    errors.push('transport.args must be an array of strings')
  } else {
    for (const v of forbiddenArgVars(t.args)) {
      errors.push(`transport.args may not contain {{${v}}}: pass secrets in transport.env (arguments are visible to every process)`)
    }
  }
  if (t.env !== undefined && !isStrMap(t.env)) errors.push('transport.env must be a string map')
  if (t.type === 'local-http') {
    if (!Number.isInteger(t.port) || (t.port as number) < 1 || (t.port as number) > 65535) {
      errors.push('transport.port must be an integer between 1 and 65535')
    }
    if (!isStr(t.path) || !(t.path as string).startsWith('/')) {
      errors.push('transport.path must start with "/"')
    }
  }
}

function checkAuth(a: unknown, errors: string[]): void {
  if (!isObj(a)) {
    errors.push('auth must be an object with a "kind"')
    return
  }
  if (typeof a.kind !== 'string' || !AUTH_KINDS.includes(a.kind)) {
    errors.push(`auth.kind must be one of ${AUTH_KINDS.join(', ')}`)
    return
  }
  if (a.kind === 'token') {
    if (!isStr(a.header)) errors.push('auth.header must be a non-empty string')
    if (a.prefix !== undefined && typeof a.prefix !== 'string') errors.push('auth.prefix must be a string')
  }
  if (a.kind === 'oauth-client') {
    checkUrl(a.authorizeUrl, 'auth.authorizeUrl', errors, false)
    checkUrl(a.tokenUrl, 'auth.tokenUrl', errors, false)
    if (!isStrArray(a.scopes)) errors.push('auth.scopes must be an array of strings')
    if (a.scopeParam !== undefined && a.scopeParam !== 'scope' && a.scopeParam !== 'user_scope') {
      errors.push('auth.scopeParam must be "scope" or "user_scope"')
    }
    if (a.extraAuthParams !== undefined && !isStrMap(a.extraAuthParams)) {
      errors.push('auth.extraAuthParams must be a string map')
    }
    if (a.builtinClient !== undefined && (!isStr(a.builtinClient) || !SLUG.test(a.builtinClient))) {
      errors.push('auth.builtinClient must be a lowercase slug')
    }
    if (a.redirectHost !== undefined && a.redirectHost !== 'localhost') {
      errors.push('auth.redirectHost must be "localhost"')
    }
  }
  if (a.tokenFallback !== undefined) {
    const f = a.tokenFallback
    if (a.kind !== 'oauth-client') errors.push('auth.tokenFallback is only valid on oauth-client')
    else if (!isObj(f) || !isStr(f.header) || (f.prefix !== undefined && typeof f.prefix !== 'string')) {
      errors.push('auth.tokenFallback must be { header: non-empty string, prefix?: string }')
    }
  }
}

export function validateManifest(
  raw: unknown,
  opts: { reservedIds?: string[] } = {},
): ValidationResult {
  const errors: string[] = []
  if (!isObj(raw)) return { ok: false, errors: ['manifest must be an object'] }

  if (!isStr(raw.id) || !SLUG.test(raw.id)) {
    errors.push('id must be a lowercase slug (a-z, 0-9, hyphens)')
  } else if (opts.reservedIds?.includes(raw.id)) {
    errors.push(`a connector with id "${raw.id}" already exists`)
  }
  if (!isStr(raw.name)) errors.push('name must be a non-empty string')
  if (!isStr(raw.description)) errors.push('description must be a non-empty string')
  if (raw.usage !== undefined && (!isStr(raw.usage) || raw.usage.trim().length > 300)) {
    errors.push('usage must be a non-empty string of at most 300 characters')
  }
  if (typeof raw.category !== 'string' || !(CATEGORIES as readonly string[]).includes(raw.category)) {
    errors.push(`category must be one of ${CATEGORIES.join(', ')}`)
  }
  if (raw.account !== undefined && (!isStr(raw.account) || !SLUG.test(raw.account))) {
    errors.push('account must be a lowercase slug')
  }
  if (raw.logoUrl !== undefined) checkHttpsUrl(raw.logoUrl, 'logoUrl', errors)
  if (raw.homepage !== undefined) checkHttpsUrl(raw.homepage, 'homepage', errors)
  checkTransport(raw.transport, errors)
  checkAuth(raw.auth, errors)

  if (raw.setup !== undefined) {
    const s = raw.setup
    if (!isObj(s) || !isStrArray(s.steps) || !Array.isArray(s.fields)) {
      errors.push('setup must have steps (string[]) and fields (array)')
    } else {
      for (const f of s.fields) {
        if (!isObj(f) || !isStr(f.key) || !isStr(f.label)) {
          errors.push('setup.fields entries need key and label')
          break
        }
      }
      if (s.installHint !== undefined && typeof s.installHint !== 'string') {
        errors.push('setup.installHint must be a string')
      }
      if (s.openAfterConnect !== undefined) checkUrl(s.openAfterConnect, 'setup.openAfterConnect', errors)
    }
  }
  if (raw.toolPolicy !== undefined) {
    const p = raw.toolPolicy
    if (
      !isObj(p) ||
      (p.free !== undefined && !isStrArray(p.free)) ||
      (p.ask !== undefined && !isStrArray(p.ask))
    ) {
      errors.push('toolPolicy.free / toolPolicy.ask must be arrays of strings')
    }
  }
  if (raw.toolMatch !== undefined && (!isStrArray(raw.toolMatch) || raw.toolMatch.some((g) => g.trim() === ''))) {
    errors.push('toolMatch must be an array of non-empty name patterns')
  }

  if (errors.length > 0) return { ok: false, errors }
  const manifest = { ...(raw as unknown as ConnectorManifest), account: (raw.account as string | undefined) ?? (raw.id as string) }
  manifest.category = raw.category as Category
  if (typeof raw.usage === 'string') manifest.usage = raw.usage.trim()
  return { ok: true, manifest }
}
