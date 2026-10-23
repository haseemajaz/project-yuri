import path from 'node:path'

export interface BrainConfigInput {
  pluginPath: string
  endpoint: { url: string; token: string }
  /** Separate from endpoint.token; the endpoint accepts it only on /plugin/* routes. */
  pluginToken: string
  endpointBase: string
}

/**
 * Overrides the user's own `yuri-notch` (Reach) MCP entry in Yuri's server only: it would loop her
 * back into herself and duplicate the connector tools. A FULL entry, verified live (Task 16): 2.1.2
 * drops a partial `{disabled: true}` as "malformed" (the server union is tagged by `type`) and keeps
 * the user's entry connecting. The URL is a dead port so it can never reach anything.
 */
export const DISABLED_REACH = { type: 'remote', url: 'http://127.0.0.1:9/disabled', disabled: true } as const

// Spike S3: the permission action/resource names for the yuri MCP tools.
export const YURI_MCP_ALLOW: Array<{ action: string; resource: string; effect: 'allow' }> = [
  { action: 'yuri_*', resource: '*', effect: 'allow' },
]

/**
 * OPENCODE_CONFIG_CONTENT for Yuri's private server. opencode layers it over the
 * user's own config (plugins concatenate, MCP servers merge — spike S2).
 */
export function buildBrainConfig(i: BrainConfigInput): Record<string, unknown> {
  return {
    plugins: [{ package: i.pluginPath, options: { endpoint: i.endpointBase, token: i.pluginToken } }],
    mcp: {
      servers: {
        yuri: {
          type: 'remote',
          url: i.endpoint.url,
          // Yuri's brain token: it alone makes the endpoint treat a caller as `opencode`.
          headers: { Authorization: `Bearer ${i.endpoint.token}` },
        },
        'yuri-notch': DISABLED_REACH,
      },
    },
    permissions: YURI_MCP_ALLOW,
  }
}

export function userOpencodeDb(home: string): string {
  return path.join(home, '.local', 'share', 'opencode', 'opencode.db')
}

/** Child env for Yuri's opencode server. Copies `base`; never mutates it or process.env. */
export function brainServerEnv(i: {
  password: string
  home: string
  config: Record<string, unknown>
  base: NodeJS.ProcessEnv
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...i.base }
  // Stale/user values must not leak in: the password is ours alone, and a config dir
  // would load the user's agents/plugins into Yuri's server.
  delete env.OPENCODE_SERVER_PASSWORD
  delete env.OPENCODE_CONFIG_DIR
  const runtime = path.join(i.home, '.yuri', 'opencode-home')
  env.OPENCODE_PASSWORD = i.password
  env.XDG_DATA_HOME = path.join(runtime, 'data')
  env.XDG_STATE_HOME = path.join(runtime, 'state')
  env.XDG_CACHE_HOME = path.join(runtime, 'cache')
  // Runtime dirs are isolated, but sessions live in the user's DB so they see Yuri's work.
  env.OPENCODE_DB = userOpencodeDb(i.home)
  env.OPENCODE_DISABLE_AUTOUPDATE = '1'
  env.AGENT_WATCH_SKIP = '1'
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify(i.config)
  return env
}
