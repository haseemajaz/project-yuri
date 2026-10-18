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
  | { type: 'remote-mcp'; url: string }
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
  /** The daemon's answer to the last connector_add_custom; null while none is pending. */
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
