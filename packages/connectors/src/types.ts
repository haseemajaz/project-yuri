export const CATEGORIES = [
  'communication',
  'dev-tools',
  'docs-data',
  'project-mgmt',
  'calendar',
  'crm-sales',
  'finance',
  'marketing-support',
  'analytics',
  'other',
] as const
export type Category = (typeof CATEGORIES)[number]

export type Transport =
  | {
      type: 'remote-mcp'
      url: string
      /** Wire protocol. Default Streamable HTTP; 'sse' for legacy servers. */
      protocol?: 'sse'
      /** Extra static, non-secret headers. Credentials go through `auth`, which wins on a clash. */
      headers?: Record<string, string>
    }
  | { type: 'local-mcp'; command: string; args: string[]; env?: Record<string, string> }
  | {
      type: 'local-http'
      command: string
      args: string[]
      env?: Record<string, string>
      port: number
      path: string
    }

export type AuthSpec =
  | { kind: 'none' }
  | { kind: 'token'; header: string; prefix?: string } // e.g. Authorization / "Bearer "
  | {
      kind: 'oauth-client'
      authorizeUrl: string
      tokenUrl: string
      scopes: string[]
      scopeParam?: 'scope' | 'user_scope'
      extraAuthParams?: Record<string, string>
      /**
       * A client Yuri ships (by name, e.g. 'google') that may sign in when the user brings
       * none of their own. The daemon decides whether it is actually configured.
       */
      builtinClient?: string
      /**
       * Host of the loopback redirect URI. Default 127.0.0.1; only 'localhost' is allowed,
       * for platforms (Slack PKCE) that accept `localhost` but not the IP literal.
       */
      redirectHost?: 'localhost'
      /**
       * Lets the user paste a personal access token instead of signing in (GitHub). A
       * stored token is then sent as `${prefix}${token}` in `header`, with no OAuth.
       */
      tokenFallback?: { header: string; prefix?: string }
    }
  | { kind: 'mcp-oauth' }

export interface SetupField {
  key: string
  label: string
  secret?: boolean
}

export type ToolMode = 'free' | 'ask'

export interface ConnectorManifest {
  id: string
  name: string
  description: string
  /** One sentence on WHEN Yuri should reach for this platform; falls back to `description`. */
  usage?: string
  category: Category
  /** https URL of an SVG/PNG logo; the daemon fetches and caches it. */
  logoUrl?: string
  /** The platform's official site (https); its icon is the fallback when there is no logoUrl. */
  homepage?: string
  account: string
  transport: Transport
  auth: AuthSpec
  setup?: {
    steps: string[]
    fields: SetupField[]
    installHint?: string
    /** Opened in the browser after a user-initiated Connect succeeds (e.g. a local pairing page). */
    openAfterConnect?: string
  }
  toolPolicy?: { free?: string[]; ask?: string[] }
  /**
   * Name patterns (`*` wildcards) for the tools this connector owns when several
   * connectors share one account's server (Gmail, Drive, Docs… on `google`). Checked in
   * catalogue order before the hub's keyword rule, so tools that don't name their app
   * (`get_page`, `append_table_rows`) still land on the right card.
   */
  toolMatch?: string[]
  custom?: boolean
}
