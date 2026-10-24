import { create } from 'zustand'

/*
 * Renderer-side mirrors of the daemon's connector shapes (packages/connectors
 * types.ts and the hub's ConnectorView). The renderer never imports daemon
 * packages — like stores/mcp-servers.ts, it keeps its own copy of the contract.
 */

export const CATEGORIES = [
  'communication', 'dev-tools', 'docs-data', 'project-mgmt', 'calendar',
  'crm-sales', 'finance', 'marketing-support', 'analytics', 'other',
] as const
export type CategoryUI = (typeof CATEGORIES)[number]

export const CATEGORY_LABELS: Record<CategoryUI, string> = {
  communication: 'Communication',
  'dev-tools': 'Dev tools',
  'docs-data': 'Docs & data',
  'project-mgmt': 'Project mgmt',
  calendar: 'Calendar',
  'crm-sales': 'CRM & sales',
  finance: 'Finance',
  'marketing-support': 'Marketing & support',
  analytics: 'Analytics',
  other: 'Other',
}

export type TransportUI =
  | { type: 'remote-mcp'; url: string; protocol?: 'sse'; headers?: Record<string, string> }
  | { type: 'local-mcp'; command: string; args: string[]; env?: Record<string, string> }
  | { type: 'local-http'; command: string; args: string[]; env?: Record<string, string>; port: number; path: string }

export type AuthSpecUI =
  | { kind: 'none' }
  | { kind: 'token'; header: string; prefix?: string }
  | {
      kind: 'oauth-client'
      authorizeUrl: string
      tokenUrl: string
      scopes: string[]
      scopeParam?: 'scope' | 'user_scope'
      extraAuthParams?: Record<string, string>
      builtinClient?: string
      tokenFallback?: { header: string; prefix?: string }
    }
  | { kind: 'mcp-oauth' }

export interface SetupFieldUI { key: string; label: string; secret?: boolean }
export type ToolModeUI = 'free' | 'ask'

export interface ConnectorManifestUI {
  id: string
  name: string
  description: string
  category: CategoryUI
  /** https URL the daemon fetches the logo from. */
  logoUrl?: string
  /** The platform's official site; its icon is the fallback logo. */
  homepage?: string
  account: string
  transport: TransportUI
  auth: AuthSpecUI
  setup?: { steps: string[]; fields: SetupFieldUI[]; installHint?: string }
  toolPolicy?: { free?: string[]; ask?: string[] }
  usage?: string
  toolMatch?: string[]
  custom?: boolean
}

export type ConnectorStatusUI = 'disconnected' | 'connecting' | 'connected' | 'needs_auth' | 'error' | 'not_installed'

export interface ConnectorViewUI {
  manifest: ConnectorManifestUI
  status: ConnectorStatusUI
  error?: string
  label?: string
  redirectUri: string
  /** The logo as a data URI, sent by the daemon once fetched. */
  logo?: string
  tools: Array<{ tool: string; description: string; mode: ToolModeUI }>
  /** The daemon has Yuri's built-in client for this card: one-click "Sign in with Google". */
  builtinSignIn?: boolean
  /** Provider named on that button ("Google", "Slack"); sent only with builtinSignIn. */
  signInWith?: string
}

export type IntegrationsTab = 'browse' | 'connected'
export interface CustomResult { ok: boolean; errors?: string[] }

interface IntegrationsState {
  connectors: ConnectorViewUI[]
  tab: IntegrationsTab
  /** 'all' or a category id. */
  category: string
  query: string
  /** The connector whose panel is open, or null. */
  selectedId: string | null
  /** The daemon's answer to the last connector_add_custom / connector_update_custom; null while none is pending. */
  customResult: CustomResult | null
  setConnectors(c: ConnectorViewUI[]): void
  setTab(t: IntegrationsTab): void
  setCategory(c: string): void
  setQuery(q: string): void
  select(id: string | null): void
  setCustomResult(r: CustomResult | null): void
}

export const useIntegrationsStore = create<IntegrationsState>((set) => ({
  connectors: [],
  tab: 'browse',
  category: 'all',
  query: '',
  selectedId: null,
  customResult: null,
  setConnectors: (connectors) => set({ connectors }),
  setTab: (tab) => set({ tab }),
  setCategory: (category) => set({ category }),
  setQuery: (query) => set({ query }),
  select: (selectedId) => set({ selectedId }),
  setCustomResult: (customResult) => set({ customResult }),
}))

/** Anything but `disconnected` has been set up by the user — the Connected tab shows it,
 *  including a sign-in that lapsed or a server that failed, so it can be fixed there. */
export const isSetUp = (c: ConnectorViewUI): boolean => c.status !== 'disconnected'

/** The cards to show: tab, then category, then a name/description search; set-up ones first, then by name. */
export function visibleConnectors(
  s: Pick<IntegrationsState, 'connectors' | 'tab' | 'category' | 'query'>,
): ConnectorViewUI[] {
  const q = s.query.trim().toLowerCase()
  return s.connectors
    .filter((c) => s.tab === 'browse' || isSetUp(c))
    .filter((c) => s.category === 'all' || c.manifest.category === s.category)
    .filter((c) => !q || c.manifest.name.toLowerCase().includes(q) || c.manifest.description.toLowerCase().includes(q))
    .sort((a, b) => Number(isSetUp(b)) - Number(isSetUp(a)) || a.manifest.name.localeCompare(b.manifest.name))
}

/** Connectors per category, plus `all`. Categories with none are absent. */
export function categoryCounts(connectors: ConnectorViewUI[]): Record<string, number> {
  const out: Record<string, number> = { all: connectors.length }
  for (const c of connectors) out[c.manifest.category] = (out[c.manifest.category] ?? 0) + 1
  return out
}

/**
 * "KEY=value" lines (blank lines and # comments skipped) → an env map for a local
 * connector. A value may template the sign-in, e.g. `API_TOKEN={{token}}`. Lines that are
 * not KEY=value are returned in `invalid` so the form can say which.
 */
export function parseEnvLines(raw: string): { env: Record<string, string>; invalid: string[] } {
  const env: Record<string, string> = {}
  const invalid: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(t)
    if (m) env[m[1]!] = m[2]!
    else invalid.push(t)
  }
  return { env, invalid }
}

/**
 * "Name: value" lines → static headers for a remote connector (blank lines and # comments
 * skipped). Lines that are not a header are returned in `invalid`.
 */
export function parseHeaderLines(raw: string): { headers: Record<string, string>; invalid: string[] } {
  const headers: Record<string, string> = {}
  const invalid: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const m = /^([A-Za-z0-9-]+):(.*)$/.exec(t)
    if (m) headers[m[1]!] = m[2]!.trim()
    else invalid.push(t)
  }
  return { headers, invalid }
}

export type TransportKind = 'remote' | 'local'
export type AuthKind = AuthSpecUI['kind']

/** The add / edit form's fields, all as typed. */
export interface CustomForm {
  id: string
  name: string
  description: string
  category: CategoryUI
  logoUrl: string
  homepage: string
  transport: TransportKind
  url: string
  headersText: string
  command: string
  args: string
  envText: string
  auth: AuthKind
  header: string
  prefix: string
  authorizeUrl: string
  tokenUrl: string
  scopes: string
}

export const EMPTY_FORM: CustomForm = {
  id: '', name: '', description: '', category: 'other', logoUrl: '', homepage: '',
  transport: 'remote', url: '', headersText: '', command: '', args: '', envText: '',
  auth: 'none', header: 'Authorization', prefix: 'Bearer ', authorizeUrl: '', tokenUrl: '', scopes: '',
}

/** Space-separated, with "double quotes" keeping an argument that contains spaces together. */
export function splitArgs(raw: string): string[] {
  return (raw.match(/"[^"]*"|\S+/g) ?? []).map((a) => a.replace(/^"(.*)"$/, '$1'))
}

/** The inverse of splitArgs, for prefilling the form. */
export const joinArgs = (args: string[]): string => args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')

const splitList = (raw: string) => raw.split(/[\s,]+/).filter(Boolean)

/** What the user fills in at connect time, and the steps that tell them how — derived from the auth kind. */
export function setupFor(kind: AuthKind): { steps: string[]; fields: SetupFieldUI[] } {
  switch (kind) {
    case 'token':
      return { steps: ['Create an access token for this service and paste it below.'], fields: [{ key: 'token', label: 'Token', secret: true }] }
    case 'oauth-client':
      return {
        steps: [
          'Register an OAuth app with the service and add {{redirectUri}} as its redirect URL.',
          'Paste its Client ID and Client Secret below.',
        ],
        fields: [{ key: 'clientId', label: 'Client ID' }, { key: 'clientSecret', label: 'Client Secret', secret: true }],
      }
    case 'mcp-oauth':
      return { steps: ['No setup needed: sign-in happens automatically when you connect.'], fields: [] }
    case 'none':
      return { steps: [], fields: [] }
  }
}

/**
 * A saved custom connector as form fields, for Edit. Header and env values the daemon
 * masked arrive as '' and show as `Name:` / `KEY=` lines; sent back that way, they keep
 * their saved value.
 */
export function formFromManifest(m: ConnectorManifestUI): CustomForm {
  const t = m.transport
  const a = m.auth
  return {
    ...EMPTY_FORM,
    id: m.id,
    name: m.name,
    description: m.description,
    category: m.category,
    logoUrl: m.logoUrl ?? '',
    homepage: m.homepage ?? '',
    ...(t.type === 'remote-mcp'
      ? {
          transport: 'remote' as const,
          url: t.url,
          headersText: Object.entries(t.headers ?? {}).map(([k, v]) => `${k}: ${v}`.trimEnd()).join('\n'),
        }
      : {
          transport: 'local' as const,
          command: t.command,
          args: joinArgs(t.args),
          envText: Object.entries(t.env ?? {}).map(([k, v]) => `${k}=${v}`).join('\n'),
        }),
    auth: a.kind,
    ...(a.kind === 'token' ? { header: a.header, prefix: a.prefix ?? '' } : {}),
    ...(a.kind === 'oauth-client' ? { authorizeUrl: a.authorizeUrl, tokenUrl: a.tokenUrl, scopes: a.scopes.join(' ') } : {}),
  }
}

/**
 * The manifest to send for a form. Editing (`orig`) starts from the saved manifest, so
 * what the form does not show — a local-http port and path, an sse protocol, the tool
 * policy, extra OAuth settings, custom setup steps for the same sign-in — is kept.
 * No `account` when adding: the daemon defaults it to the id, so an empty id is reported once.
 */
export function manifestFromForm(
  f: CustomForm,
  orig?: ConnectorManifestUI,
): { ok: true; manifest: Omit<ConnectorManifestUI, 'account'> } | { ok: false; error: string } {
  let transport: TransportUI
  if (f.transport === 'remote') {
    const parsed = parseHeaderLines(f.headersText)
    if (parsed.invalid.length) return { ok: false, error: `Not "Name: value": ${parsed.invalid.join(', ')}` }
    const hasHeaders = Object.keys(parsed.headers).length > 0
    const prev = orig?.transport.type === 'remote-mcp' && orig.transport.protocol ? { protocol: orig.transport.protocol } : {}
    transport = { type: 'remote-mcp', url: f.url.trim(), ...prev, ...(hasHeaders ? { headers: parsed.headers } : {}) }
  } else {
    const parsed = parseEnvLines(f.envText)
    if (parsed.invalid.length) return { ok: false, error: `Not KEY=value: ${parsed.invalid.join(', ')}` }
    const hasEnv = Object.keys(parsed.env).length > 0
    const local = { command: f.command.trim(), args: splitArgs(f.args), ...(hasEnv ? { env: parsed.env } : {}) }
    const ot = orig?.transport
    transport = ot?.type === 'local-http'
      ? { type: 'local-http', port: ot.port, path: ot.path, ...local }
      : { type: 'local-mcp', ...local }
  }

  const sameAuth = orig?.auth.kind === f.auth ? orig.auth : undefined
  let auth: AuthSpecUI
  switch (f.auth) {
    case 'token':
      auth = { kind: 'token', header: f.header.trim(), ...(f.prefix ? { prefix: f.prefix } : {}) }
      break
    case 'oauth-client':
      auth = {
        ...(sameAuth as Extract<AuthSpecUI, { kind: 'oauth-client' }> | undefined),
        kind: 'oauth-client', authorizeUrl: f.authorizeUrl.trim(), tokenUrl: f.tokenUrl.trim(), scopes: splitList(f.scopes),
      }
      break
    default:
      auth = { kind: f.auth }
  }

  const { account: _account, setup: origSetup, logoUrl: _logo, homepage: _home, ...kept } = orig ?? ({} as Partial<ConnectorManifestUI>)
  return {
    ok: true,
    manifest: {
      ...kept,
      id: f.id.trim(),
      name: f.name.trim(),
      description: f.description.trim(),
      category: f.category,
      ...(f.logoUrl.trim() ? { logoUrl: f.logoUrl.trim() } : {}),
      ...(f.homepage.trim() ? { homepage: f.homepage.trim() } : {}),
      transport,
      auth,
      setup: sameAuth && origSetup ? origSetup : setupFor(f.auth),
    },
  }
}

/**
 * Would saving this form change what the connector's sign-in is bound to (server or auth)?
 * The daemon then drops that sign-in. Masked values compare as '' on both sides.
 */
export function credentialsChanged(f: CustomForm, orig: ConnectorManifestUI): boolean {
  const built = manifestFromForm(f, orig)
  if (!built.ok) return false
  return canonical([built.manifest.transport, built.manifest.auth]) !== canonical([orig.transport, orig.auth])
}

/** JSON with object keys sorted, so key order is not a change. */
function canonical(v: unknown): string {
  return JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : x)
}

export type SignInMode = { kind: 'builtin'; label: string; provider: string } | { kind: 'fields' }

/**
 * How a card signs in: the one-click Google button (Yuri's built-in client, with the user's
 * own client tucked under an advanced disclosure), or the setup steps and fields as before.
 */
export function signInMode(c: ConnectorViewUI): SignInMode {
  if (!c.builtinSignIn) return { kind: 'fields' }
  const renew = c.status === 'connected' || c.status === 'needs_auth'
  const provider = c.signInWith ?? 'Google'
  return { kind: 'builtin', label: `${renew ? 'Reconnect' : 'Sign in'} with ${provider}`, provider }
}

/** Text for the advanced disclosure under a built-in sign-in button, and its connect button. */
export function advancedLabels(c: ConnectorViewUI, provider: string): { summary: string; buttonLabel: string } {
  const fields = c.manifest.setup?.fields ?? []
  const tokenOnly = fields.length === 1 && fields[0]!.key === 'token' && fields[0]!.secret === true
  return tokenOnly
    ? { summary: 'Use a personal access token instead (advanced)', buttonLabel: 'Connect with token' }
    : { summary: `Use your own ${provider} client (advanced)`, buttonLabel: 'Connect with your client' }
}
