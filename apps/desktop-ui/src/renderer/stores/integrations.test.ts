import { beforeEach, describe, expect, it } from 'vitest'
import {
  advancedLabels, categoryCounts, parseEnvLines, signInMode, useIntegrationsStore, visibleConnectors,
  type ConnectorStatusUI, type ConnectorViewUI,
} from './integrations'

const view = (id: string, name: string, category: string, status: ConnectorStatusUI = 'disconnected', description = `${name} things`): ConnectorViewUI => ({
  manifest: {
    id, name, description, category: category as ConnectorViewUI['manifest']['category'], account: id,
    transport: { type: 'remote-mcp', url: `https://${id}.example/mcp` },
    auth: { kind: 'none' },
  },
  status,
  redirectUri: 'http://127.0.0.1:47823/oauth/callback',
  tools: [],
})

const all = [
  view('slack', 'Slack', 'communication', 'connected', 'Read channels and messages'),
  view('github', 'GitHub', 'dev-tools'),
  view('gmail', 'Gmail', 'communication', 'disconnected', 'Search, read and send email'),
  view('linear', 'Linear', 'project-mgmt', 'needs_auth'),
  view('notion', 'Notion', 'docs-data', 'error'),
]

const base = { connectors: all, tab: 'browse' as const, category: 'all', query: '' }

describe('integrations store', () => {
  beforeEach(() => useIntegrationsStore.setState({
    connectors: [], tab: 'browse', category: 'all', query: '', selectedId: null, customResult: null,
  }))

  it('visibleConnectors filters by tab, category and query', () => {
    // Browse, all: everything, connected-first then by name.
    expect(visibleConnectors(base).map((c) => c.manifest.id))
      .toEqual(['linear', 'notion', 'slack', 'github', 'gmail'])
    // Category.
    expect(visibleConnectors({ ...base, category: 'communication' }).map((c) => c.manifest.id))
      .toEqual(['slack', 'gmail'])
    // Query matches name or description, case-insensitively.
    expect(visibleConnectors({ ...base, query: 'GIT' }).map((c) => c.manifest.id)).toEqual(['github'])
    expect(visibleConnectors({ ...base, query: 'email' }).map((c) => c.manifest.id)).toEqual(['gmail'])
    // Connected tab + category + query compose.
    expect(visibleConnectors({ ...base, tab: 'connected', category: 'communication' }).map((c) => c.manifest.id))
      .toEqual(['slack'])
    expect(visibleConnectors({ ...base, query: 'nothing matches' })).toEqual([])
  })

  it('categoryCounts counts all and per category', () => {
    expect(categoryCounts(all)).toEqual({
      all: 5, communication: 2, 'dev-tools': 1, 'project-mgmt': 1, 'docs-data': 1,
    })
    expect(categoryCounts([])).toEqual({ all: 0 })
  })

  it('connected tab includes needs_auth and error', () => {
    const ids = visibleConnectors({ ...base, tab: 'connected' }).map((c) => c.manifest.id)
    expect(ids).toEqual(['linear', 'notion', 'slack'])
    expect(ids).not.toContain('github')
  })

  it('setters update state and select / customResult round-trip', () => {
    const s = useIntegrationsStore.getState()
    s.setConnectors(all)
    s.setTab('connected')
    s.setCategory('dev-tools')
    s.setQuery('hub')
    s.select('github')
    s.setCustomResult({ ok: false, errors: ['id is required'] })
    const after = useIntegrationsStore.getState()
    expect(after.connectors).toHaveLength(5)
    expect(after.tab).toBe('connected')
    expect(after.category).toBe('dev-tools')
    expect(after.query).toBe('hub')
    expect(after.selectedId).toBe('github')
    expect(after.customResult).toEqual({ ok: false, errors: ['id is required'] })
  })
})

describe('parseEnvLines', () => {
  it('reads KEY=value lines, keeping templates and = inside values', () => {
    expect(parseEnvLines('API_TOKEN={{token}}\n\n# note\n  MODE=a=b  \n')).toEqual({
      env: { API_TOKEN: '{{token}}', MODE: 'a=b' }, invalid: [],
    })
  })
  it('reports lines that are not KEY=value', () => {
    expect(parseEnvLines('just text\n1BAD=x').invalid).toEqual(['just text', '1BAD=x'])
  })
})

describe('signInMode', () => {
  const google = (status: ConnectorStatusUI, builtinSignIn?: boolean, signInWith?: string): ConnectorViewUI => ({
    ...view('gmail', 'Gmail', 'communication', status),
    ...(builtinSignIn === undefined ? {} : { builtinSignIn }),
    ...(signInWith ? { signInWith } : {}),
  })

  it('offers the one-click sign-in only when the daemon says it is available', () => {
    expect(signInMode(google('disconnected', true, 'Google'))).toEqual({ kind: 'builtin', label: 'Sign in with Google', provider: 'Google' })
    expect(signInMode(google('disconnected', false, 'Google'))).toEqual({ kind: 'fields' })
    expect(signInMode(google('disconnected'))).toEqual({ kind: 'fields' })
  })

  it('says Reconnect once there is a sign-in to renew', () => {
    expect(signInMode(google('connected', true, 'Google'))).toEqual({ kind: 'builtin', label: 'Reconnect with Google', provider: 'Google' })
    expect(signInMode(google('needs_auth', true, 'Google'))).toEqual({ kind: 'builtin', label: 'Reconnect with Google', provider: 'Google' })
    expect(signInMode(google('error', true, 'Google'))).toEqual({ kind: 'builtin', label: 'Sign in with Google', provider: 'Google' })
  })

  it('names the provider the daemon sends — Slack too', () => {
    expect(signInMode(google('disconnected', true, 'Slack'))).toEqual({ kind: 'builtin', label: 'Sign in with Slack', provider: 'Slack' })
    expect(signInMode(google('needs_auth', true, 'Slack'))).toEqual({ kind: 'builtin', label: 'Reconnect with Slack', provider: 'Slack' })
  })

  it('falls back to Google from a daemon that sends no provider name', () => {
    expect(signInMode(google('disconnected', true))).toEqual({ kind: 'builtin', label: 'Sign in with Google', provider: 'Google' })
  })
})

describe('advancedLabels', () => {
  const withSetup = (fields: Array<{ key: string; label: string; secret?: boolean }>): ConnectorViewUI => {
    const v = view('github', 'GitHub', 'dev-tools')
    return { ...v, manifest: { ...v.manifest, setup: { steps: [], fields } } }
  }

  it('offers a personal access token when a secret token is the only field', () => {
    const c = withSetup([{ key: 'token', label: 'Personal access token', secret: true }])
    expect(advancedLabels(c, 'GitHub')).toEqual({
      summary: 'Use a personal access token instead (advanced)', buttonLabel: 'Connect with token',
    })
  })

  it('keeps the own-client wording for client fields, or a non-secret / extra token field', () => {
    const own = (p: string) => ({ summary: `Use your own ${p} client (advanced)`, buttonLabel: 'Connect with your client' })
    expect(advancedLabels(withSetup([{ key: 'clientId', label: 'Client ID' }, { key: 'clientSecret', label: 'Client Secret', secret: true }]), 'Google'))
      .toEqual(own('Google'))
    expect(advancedLabels(withSetup([{ key: 'token', label: 'Token' }]), 'Slack')).toEqual(own('Slack'))
    expect(advancedLabels(withSetup([{ key: 'token', label: 'T', secret: true }, { key: 'x', label: 'X' }]), 'Slack')).toEqual(own('Slack'))
    expect(advancedLabels(view('gmail', 'Gmail', 'communication'), 'Google')).toEqual(own('Google'))
  })
})
