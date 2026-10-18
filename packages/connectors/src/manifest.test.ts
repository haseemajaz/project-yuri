import { describe, it, expect } from 'vitest'
import { validateManifest } from './manifest.js'

const base = {
  id: 'thing',
  name: 'Thing',
  description: 'A thing',
  category: 'other',
  transport: { type: 'remote-mcp', url: 'https://x.com/mcp' },
  auth: { kind: 'none' },
}

describe('validateManifest', () => {
  it('validates setup.openAfterConnect: https, or http on loopback only', () => {
    const withOpen = (u: unknown) => validateManifest({ ...base, setup: { steps: [], fields: [], openAfterConnect: u } })
    expect(withOpen('https://x.com/pair').ok).toBe(true)
    for (const u of ['http://127.0.0.1:8765/pair', 'http://localhost:1/p', 'http://[::1]:8765/pair']) expect(withOpen(u).ok, u).toBe(true)
    for (const u of ['http://x.com/pair', 'javascript:alert(1)', 'nope', 5]) {
      const r = withOpen(u)
      expect(r.ok, String(u)).toBe(false)
      if (!r.ok) expect(r.errors.join()).toContain('openAfterConnect')
    }
  })

  it('accepts a minimal remote-mcp manifest', () => {
    const r = validateManifest(base)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.manifest.account).toBe('thing')
  })

  it('rejects a non-https remote url', () => {
    const r = validateManifest({ ...base, transport: { type: 'remote-mcp', url: 'http://x.com/mcp' } })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join()).toContain('https')
    for (const url of ['http://127.0.0.1:9000/mcp', 'http://localhost:9000/mcp']) {
      expect(validateManifest({ ...base, transport: { type: 'remote-mcp', url } }).ok).toBe(true)
    }
  })

  it('accepts https logoUrl/homepage and rejects anything else', () => {
    expect(validateManifest({ ...base, logoUrl: 'https://x.com/l.svg', homepage: 'https://x.com' }).ok).toBe(true)
    for (const bad of ['http://x.com/l.svg', 'http://127.0.0.1/l.svg', 'ftp://x.com', 'nope', 5]) {
      const a = validateManifest({ ...base, logoUrl: bad })
      expect(a.ok, `logoUrl ${String(bad)}`).toBe(false)
      if (!a.ok) expect(a.errors.join()).toContain('logoUrl')
      const b = validateManifest({ ...base, homepage: bad })
      expect(b.ok, `homepage ${String(bad)}`).toBe(false)
      if (!b.ok) expect(b.errors.join()).toContain('homepage')
    }
  })

  it('rejects an unknown auth kind', () => {
    const r = validateManifest({ ...base, auth: { kind: 'magic' } })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join()).toContain('auth.kind')
  })

  it('rejects an id clashing with a reserved id', () => {
    const r = validateManifest({ ...base, id: 'slack' }, { reservedIds: ['slack'] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join()).toContain('already exists')
  })

  it('rejects ids that are not lowercase slugs', () => {
    expect(validateManifest({ ...base, id: 'My Thing' }).ok).toBe(false)
    expect(validateManifest({ ...base, id: 'my-thing' }).ok).toBe(true)
  })

  it('accepts toolMatch as a list of name patterns and rejects anything else', () => {
    expect(validateManifest({ ...base, toolMatch: ['*drive*', 'import_to_google_*'] }).ok).toBe(true)
    for (const bad of ['*drive*', [1], [''], {}]) {
      const r = validateManifest({ ...base, toolMatch: bad })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.errors.join()).toContain('toolMatch')
    }
  })

  it('rejects an unknown category', () => {
    const r = validateManifest({ ...base, category: 'nope' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join()).toContain('category')
  })

  it('rejects secrets templated into a local command\'s args, allows them in env', () => {
    const local = (args: string[], env?: Record<string, string>) => ({
      ...base, transport: { type: 'local-mcp', command: 'npx', args, ...(env ? { env } : {}) },
    })
    const r = validateManifest(local(['--token', '{{accessToken}}']))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.errors.join()).toContain('{{accessToken}}')
    expect(validateManifest(local(['{{token}}'])).ok).toBe(false)
    expect(validateManifest(local(['{{clientSecret}}'])).ok).toBe(false)
    expect(validateManifest(local(['--client', '{{clientId}}'])).ok).toBe(true)
    expect(validateManifest(local([], { TOKEN: '{{accessToken}}', PAT: '{{token}}' })).ok).toBe(true)
  })
  it('accepts an oauth-client builtinClient slug and rejects anything else', () => {
    const oauth = (extra: Record<string, unknown>) => ({
      ...base,
      auth: { kind: 'oauth-client', authorizeUrl: 'https://a.example/auth', tokenUrl: 'https://a.example/token', scopes: [], ...extra },
    })
    expect(validateManifest(oauth({})).ok).toBe(true)
    expect(validateManifest(oauth({ builtinClient: 'google' })).ok).toBe(true)
    for (const bad of ['Google', 'google client', '', 5, {}]) {
      const r = validateManifest(oauth({ builtinClient: bad }))
      expect(r.ok, `builtinClient ${JSON.stringify(bad)}`).toBe(false)
      if (!r.ok) expect(r.errors.join()).toContain('auth.builtinClient')
    }
  })
  it('accepts only the literal "localhost" as auth.redirectHost', () => {
    const oauth = (extra: Record<string, unknown>) => ({
      ...base,
      auth: { kind: 'oauth-client', authorizeUrl: 'https://a.example/auth', tokenUrl: 'https://a.example/token', scopes: [], ...extra },
    })
    expect(validateManifest(oauth({ redirectHost: 'localhost' })).ok).toBe(true)
    for (const bad of ['127.0.0.1', 'evil.example', 'LOCALHOST', '', 5, {}, null]) {
      const r = validateManifest(oauth({ redirectHost: bad }))
      expect(r.ok, `redirectHost ${JSON.stringify(bad)}`).toBe(false)
      if (!r.ok) expect(r.errors.join()).toContain('auth.redirectHost')
    }
  })
  it('validates auth.tokenFallback: oauth-client only, header required', () => {
    const oauth = (extra: Record<string, unknown>) => ({
      ...base,
      auth: { kind: 'oauth-client', authorizeUrl: 'https://a.example/auth', tokenUrl: 'https://a.example/token', scopes: [], ...extra },
    })
    expect(validateManifest(oauth({ tokenFallback: { header: 'Authorization', prefix: 'Bearer ' } })).ok).toBe(true)
    expect(validateManifest(oauth({ tokenFallback: { header: 'X-Token' } })).ok).toBe(true)
    for (const bad of [{ header: '' }, {}, { header: 5 }, { header: 'A', prefix: 5 }, 'Authorization', null, []]) {
      const r = validateManifest(oauth({ tokenFallback: bad }))
      expect(r.ok, `tokenFallback ${JSON.stringify(bad)}`).toBe(false)
      if (!r.ok) expect(r.errors.join()).toContain('auth.tokenFallback')
    }
    const onToken = validateManifest({ ...base, auth: { kind: 'token', header: 'Authorization', tokenFallback: { header: 'A' } } })
    expect(onToken.ok).toBe(false)
    if (!onToken.ok) expect(onToken.errors.join()).toContain('auth.tokenFallback')
  })

  it('validates usage: optional, a trimmed string of at most 300 chars', () => {
    expect(validateManifest({ ...base }).ok).toBe(true)
    const r = validateManifest({ ...base, usage: '  Unread mail.  ' })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.manifest.usage).toBe('Unread mail.')
    expect(validateManifest({ ...base, usage: 'x'.repeat(300) }).ok).toBe(true)
    for (const u of ['x'.repeat(301), '', '   ', 5]) {
      const bad = validateManifest({ ...base, usage: u })
      expect(bad.ok, String(u)).toBe(false)
      if (!bad.ok) expect(bad.errors.join()).toContain('usage')
    }
  })

  it('validates remote-mcp protocol and headers', () => {
    const t = (extra: object) => validateManifest({ ...base, transport: { ...base.transport, ...extra } })
    expect(t({ protocol: 'sse' }).ok).toBe(true)
    expect(t({ protocol: 'http' }).ok).toBe(false)
    expect(t({ headers: { 'X-Team': 'a', 'Accept-Language': 'en' } }).ok).toBe(true)
    expect(t({ headers: { 'bad name': 'a' } }).ok).toBe(false)
    expect(t({ headers: { 'X-A': 5 } }).ok).toBe(false)
    expect(t({ headers: ['x'] }).ok).toBe(false)
  })
})
