import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import {
  createPkce, buildAuthorizeUrl, parseTokenResponse, needsRefresh, accountScopes, renderTemplate, renderLaunch,
} from './oauth.js'
import { BUILTIN_CONNECTORS } from './catalog.js'

describe('createPkce', () => {
  it('challenge is base64url sha256 of verifier', () => {
    const { verifier, challenge } = createPkce()
    expect(verifier).toHaveLength(64)
    expect(verifier).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'))
  })
})

describe('buildAuthorizeUrl', () => {
  const a = {
    authorizeUrl: 'https://slack.com/oauth/v2/authorize',
    clientId: 'cid',
    redirectUri: 'http://127.0.0.1:47823/oauth/callback',
    scopes: ['a:b', 'c:d'],
    state: 'st',
    challenge: 'ch',
  }
  it('uses user_scope when asked and joins scopes with a space', () => {
    const u = new URL(buildAuthorizeUrl({ ...a, scopeParam: 'user_scope' }))
    expect(u.searchParams.get('user_scope')).toBe('a:b c:d')
    expect(u.searchParams.has('scope')).toBe(false)
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    expect(u.searchParams.get('code_challenge')).toBe('ch')
    expect(u.searchParams.get('response_type')).toBe('code')
    expect(u.searchParams.get('state')).toBe('st')
    expect(u.searchParams.get('client_id')).toBe('cid')
    expect(u.searchParams.get('redirect_uri')).toBe(a.redirectUri)
  })
  it('defaults to scope and merges extra params', () => {
    const u = new URL(buildAuthorizeUrl({ ...a, extra: { access_type: 'offline' } }))
    expect(u.searchParams.get('scope')).toBe('a:b c:d')
    expect(u.searchParams.get('access_type')).toBe('offline')
  })
})

describe('buildAuthorizeUrl extra params', () => {
  it('cannot override state, PKCE, the client, the redirect or the response type', () => {
    const u = new URL(buildAuthorizeUrl({
      authorizeUrl: 'https://x.com/authorize', clientId: 'cid', redirectUri: 'http://127.0.0.1:1/cb',
      scopes: ['s'], state: 'real-state', challenge: 'real-ch',
      extra: {
        state: 'evil', redirect_uri: 'https://evil.example/cb', code_challenge: 'evil', client_id: 'evil',
        response_type: 'token', code_challenge_method: 'plain', prompt: 'consent',
      },
    }))
    expect(u.searchParams.get('state')).toBe('real-state')
    expect(u.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:1/cb')
    expect(u.searchParams.get('code_challenge')).toBe('real-ch')
    expect(u.searchParams.get('code_challenge_method')).toBe('S256')
    expect(u.searchParams.get('client_id')).toBe('cid')
    expect(u.searchParams.get('response_type')).toBe('code')
    expect(u.searchParams.getAll('state')).toHaveLength(1)
    expect(u.searchParams.get('prompt')).toBe('consent')
  })
})

describe('renderLaunch', () => {
  it('templates credentials into env and client ids into args', () => {
    const r = renderLaunch(
      { args: ['--client', '{{clientId}}'], env: { API_TOKEN: '{{token}}', AUTH: 'Bearer {{accessToken}}', KEEP: 'x' } },
      { token: 'PAT', accessToken: 'AT', clientId: 'CID' },
    )
    expect(r.args).toEqual(['--client', 'CID'])
    expect(r.env).toEqual({ API_TOKEN: 'PAT', AUTH: 'Bearer AT', KEEP: 'x' })
  })
  it('leaves out env entries whose credential is missing', () => {
    const r = renderLaunch({ args: [], env: { ID: '{{clientId}}', SECRET: '{{clientSecret}}', OTHER: '{{unknown}}' } }, { clientId: 'CID' })
    expect(r.env).toEqual({ ID: 'CID', OTHER: '{{unknown}}' })
  })
  it('never renders a secret into argv', () => {
    const r = renderLaunch({ args: ['{{token}}', '{{accessToken}}', '{{clientSecret}}'] }, { token: 'PAT', accessToken: 'AT', clientSecret: 'CS' })
    expect(r.args).toEqual(['', '', ''])
  })
})

describe('parseTokenResponse', () => {
  it('reads the standard shape', () => {
    expect(parseTokenResponse({ access_token: 'a', refresh_token: 'r', expires_in: 3600, scope: 's' }, 1000)).toEqual({
      accessToken: 'a', refreshToken: 'r', expiresAt: 1000 + 3600_000, scope: 's',
    })
  })
  it('reads the Slack nested shape', () => {
    const t = parseTokenResponse(
      { ok: true, authed_user: { access_token: 'u', refresh_token: 'ur', expires_in: 10 } }, 0)
    expect(t.accessToken).toBe('u')
    expect(t.refreshToken).toBe('ur')
    expect(t.expiresAt).toBe(10_000)
  })
  it('throws with the error code', () => {
    expect(() => parseTokenResponse({ ok: false, error: 'invalid_code' }, 0)).toThrow(/invalid_code/)
    expect(() => parseTokenResponse({ error: 'invalid_grant' }, 0)).toThrow(/invalid_grant/)
  })
  it('throws when there is no token', () => {
    expect(() => parseTokenResponse({}, 0)).toThrow()
  })
})

describe('needsRefresh', () => {
  it('true within 2 minutes of expiry, false without expiresAt', () => {
    expect(needsRefresh({ accessToken: 'a', expiresAt: 1_000_000 }, 1_000_000 - 119_000)).toBe(true)
    expect(needsRefresh({ accessToken: 'a', expiresAt: 1_000_000 }, 1_000_000 - 121_000)).toBe(false)
    expect(needsRefresh({ accessToken: 'a' }, 5)).toBe(false)
  })
})

describe('accountScopes', () => {
  it('is the sorted union for google', () => {
    // openid + userinfo.email: workspace-mcp's external-token mode validates every
    // bearer via Google's userinfo API and rejects it unless an email comes back.
    expect(accountScopes(BUILTIN_CONNECTORS, 'google')).toEqual([
      'https://www.googleapis.com/auth/calendar',
      'https://www.googleapis.com/auth/documents',
      'https://www.googleapis.com/auth/drive',
      'https://www.googleapis.com/auth/gmail.modify',
      'https://www.googleapis.com/auth/gmail.send',
      'https://www.googleapis.com/auth/presentations',
      'https://www.googleapis.com/auth/spreadsheets',
      'https://www.googleapis.com/auth/userinfo.email',
      'openid',
    ])
  })
  it('is empty for an account with no oauth-client scopes', () => {
    expect(accountScopes(BUILTIN_CONNECTORS, 'notion')).toEqual([])
  })
})

describe('renderTemplate', () => {
  it('substitutes known vars and leaves unknown ones', () => {
    expect(renderTemplate('{{redirectUri}}', { redirectUri: 'http://127.0.0.1:47823/oauth/callback' })).toBe(
      'http://127.0.0.1:47823/oauth/callback')
    expect(renderTemplate('a {{x}} {{y}}', { x: '1' })).toBe('a 1 {{y}}')
  })
})
