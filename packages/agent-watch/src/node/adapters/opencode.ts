// OpenCode adapter. With opencode v2 the watch is built in: the daemon's OpencodeWatch reads the
// user's own background service (events, approvals, forms, history), so nothing goes over the hook
// socket and nothing is installed. "Install" only removes our old v1 plugin file; Reach Yuri stays.
import fs from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { execFile } from 'node:child_process'
import { backupsDir, installedDir, opencodeDisabledPluginPath, opencodePluginPath } from '../paths.js'
import { writeWithBackup } from '../json-hooks.js'
import type { HookCall } from '../hook-server.js'
import type { InstallPlan } from '../json-hooks.js'
import type { AgentAdapter, AgentEvent } from './types.js'

/** First line of the v1 plugin file we used to install; a file without it is never ours to delete. */
export const OPENCODE_PLUGIN_MARKER = '// agent-notch plugin v1'

export interface OpencodeDeps {
  home?: string
  run?: (cmd: string, args: string[], timeoutMs: number) => Promise<{ stdout: string; code: number | null }>
}

const defaultRun: NonNullable<OpencodeDeps['run']> = (cmd, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0
      resolve({ stdout: String(stdout ?? ''), code })
    })
  })

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const REACH_NAME = 'yuri-notch'
const configFile = (home: string) => path.join(home, '.config', 'opencode', 'opencode.json')
const reachRecordFile = (home: string) => path.join(installedDir(home), 'opencode-reach.json')
interface ReachRecord { createdFile: boolean; createdMcpKey: boolean; createdServersKey?: boolean; originalMode?: number }

/**
 * opencode v2 keeps MCP servers under `mcp.servers.<name>` (with `disabled`, not `enabled`); v1 had
 * them directly under `mcp.<name>`. A v1 server could itself be called "servers", so `mcp.servers`
 * counts as the v2 map only when it is not shaped like one server entry. A bare `type` key is not
 * enough to tell: in the v2 map it is a server NAMED "type", whose value is an object.
 */
function v2Servers(mcp: unknown): Record<string, unknown> | null {
  if (!isObj(mcp) || !isObj(mcp.servers) || isServerEntry(mcp.servers)) return null
  return mcp.servers
}

/** One MCP server entry: a known transport in `type` plus that transport's required field. */
function isServerEntry(o: Record<string, unknown>): boolean {
  if (o.type === 'remote') return typeof o.url === 'string'
  if (o.type === 'local') return Array.isArray(o.command)
  return false
}

/** Where our entry is: the v2 map first, then the v1 shape a pre-v2 install left behind. */
function findReach(cfg: Record<string, unknown> | null): { shape: 'v2' | 'v1'; entry: Record<string, unknown> } | null {
  const mcp = cfg?.mcp
  const v2 = v2Servers(mcp)?.[REACH_NAME]
  if (isObj(v2)) return { shape: 'v2', entry: v2 }
  const v1 = isObj(mcp) ? mcp[REACH_NAME] : undefined
  if (isObj(v1) && 'type' in v1) return { shape: 'v1', entry: v1 }
  return null
}

/** Missing file → null. Throws on unreadable / invalid / non-object content (never overwrites those). */
function readConfig(home: string): Record<string, unknown> | null {
  const file = configFile(home)
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
  let j: unknown
  try {
    j = JSON.parse(text)
  } catch {
    throw new Error(`refusing to modify ${file}: it is not valid JSON`)
  }
  if (!isObj(j)) throw new Error(`refusing to modify ${file}: it is not a JSON object`)
  return j
}

function readReachRecord(home: string): ReachRecord | null {
  try {
    const r = JSON.parse(fs.readFileSync(reachRecordFile(home), 'utf8'))
    if (r && typeof r.createdFile === 'boolean' && typeof r.createdMcpKey === 'boolean') {
      return {
        createdFile: r.createdFile,
        createdMcpKey: r.createdMcpKey,
        ...(typeof r.createdServersKey === 'boolean' ? { createdServersKey: r.createdServersKey } : {}),
        ...(typeof r.originalMode === 'number' ? { originalMode: r.originalMode } : {}),
      }
    }
  } catch {
    /* missing or corrupt */
  }
  return null
}

function firstLine(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8').split('\n', 1)[0].replace(/\r$/, '')
  } catch {
    return null
  }
}

/** Our v1 plugin files still on disk: the live one and the copy the v2 migration parked. */
export function opencodeOldPlugins(home = homedir()): string[] {
  return [opencodePluginPath(home), opencodeDisabledPluginPath(home)].filter((f) => firstLine(f) === OPENCODE_PLUGIN_MARKER)
}

function removeOldPlugins(home: string): void {
  for (const f of opencodeOldPlugins(home)) fs.rmSync(f, { force: true })
}

export function createOpencodeAdapter(deps: OpencodeDeps = {}): AgentAdapter {
  const defHome = deps.home ?? homedir()
  const run = deps.run ?? defaultRun

  return {
    agent: 'opencode',
    capabilities: { watch: true, approve: true, send: 'iterm', launch: true, reachYuri: true },

    async detect() {
      try {
        const r = await run('opencode', ['--version'], 5000)
        if (r.code !== 0) return { installed: false }
        const version = r.stdout.trim().split(/\s+/)[0]
        return version ? { installed: true, version } : { installed: true }
      } catch {
        return { installed: false }
      }
    },

    plan(home = defHome): InstallPlan {
      const old = opencodeOldPlugins(home)
      return {
        file: old[0] ?? opencodePluginPath(home),
        add: [],
        alreadyInstalled: old.length === 0,
        summary: old.length
          ? [...old.map((f) => `Delete the old agent-notch plugin ${f}`), 'OpenCode v2 is watched without a plugin. Other OpenCode plugins are left untouched.']
          : ['OpenCode v2 is watched without a plugin: there is nothing to install.'],
      }
    },

    // "Remove old plugin": both buttons do the same, and only ever delete a file that starts with our marker.
    install(home = defHome) {
      removeOldPlugins(home)
    },

    remove(home = defHome) {
      removeOldPlugins(home)
    },

    // The daemon replaces this with not_running / unsupported from the watch on the user's service.
    status: () => 'built-in',

    planReach(home = defHome, url) {
      const file = configFile(home)
      let already = false
      try {
        const found = findReach(readConfig(home))
        already = found?.shape === 'v2' && found.entry.url === url
      } catch {
        /* install will refuse; the plan just reports not installed */
      }
      return {
        file,
        add: [],
        alreadyInstalled: already,
        summary: [
          `Add mcp.servers["${REACH_NAME}"] to ${file}: remote ${url} with header Authorization: Bearer ••••`,
          ...(fs.existsSync(path.join(path.dirname(file), 'opencode.jsonc'))
            ? ['OpenCode also has opencode.jsonc; Yuri adds its entry to opencode.json, which OpenCode merges.']
            : []),
          'The file is set to owner-only (0600) because it holds the token. Everything else in that file is left untouched (a backup is kept).',
          `Remove deletes only mcp.servers["${REACH_NAME}"] (and an older mcp["${REACH_NAME}"]).`,
        ],
      }
    },

    async installReach(home = defHome, mcp) {
      const cur = readConfig(home)
      const next: Record<string, unknown> = { ...(cur ?? {}) }
      const hadMcp = isObj(next.mcp)
      if (next.mcp !== undefined && !hadMcp) throw new Error(`refusing to modify ${configFile(home)}: "mcp" is not an object`)
      const block: Record<string, unknown> = hadMcp ? { ...(next.mcp as Record<string, unknown>) } : {}
      const hadServers = v2Servers(block) !== null
      if (block.servers !== undefined && !hadServers) {
        throw new Error(`refusing to modify ${configFile(home)}: "mcp.servers" is not opencode v2's server map`)
      }
      const servers: Record<string, unknown> = hadServers ? { ...(block.servers as Record<string, unknown>) } : {}
      // v2's shape: tagged by `type`, no `enabled` (v2 has `disabled`, and absent means on).
      servers[REACH_NAME] = { type: 'remote', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } }
      block.servers = servers
      // An entry from a v1-era install is never read by v2: replaced, not left beside it.
      if (isObj(block[REACH_NAME])) delete block[REACH_NAME]
      next.mcp = block
      const file = configFile(home)
      const modeBefore = cur === null ? undefined : fs.statSync(fs.realpathSync(file)).mode & 0o777
      writeWithBackup(file, next, backupsDir(home), 'opencode')
      fs.chmodSync(fs.realpathSync(file), 0o600) // the file now holds a bearer token
      const old = readReachRecord(home)
      const originalMode = old ? old.originalMode : modeBefore
      const rec: ReachRecord = {
        createdFile: old ? old.createdFile : cur === null,
        createdMcpKey: old ? old.createdMcpKey : !hadMcp,
        createdServersKey: old?.createdServersKey ?? !hadServers,
        ...(originalMode !== undefined ? { originalMode } : {}),
      }
      fs.mkdirSync(installedDir(home), { recursive: true, mode: 0o700 })
      fs.writeFileSync(reachRecordFile(home), JSON.stringify(rec, null, 2) + '\n', { mode: 0o600 })
    },

    async removeReach(home = defHome) {
      const cur = readConfig(home)
      if (cur && findReach(cur)) {
        const rec = readReachRecord(home)
        const next: Record<string, unknown> = { ...cur }
        const block = { ...(cur.mcp as Record<string, unknown>) }
        const v2 = v2Servers(block)
        if (v2 && REACH_NAME in v2) {
          const servers = { ...v2 }
          delete servers[REACH_NAME]
          if (Object.keys(servers).length === 0 && rec?.createdServersKey) delete block.servers
          else block.servers = servers
        }
        if (isObj(block[REACH_NAME])) delete block[REACH_NAME]
        if (Object.keys(block).length === 0 && rec?.createdMcpKey) delete next.mcp
        else next.mcp = block
        if (Object.keys(next).length === 0 && rec?.createdFile) fs.rmSync(fs.realpathSync(configFile(home)), { force: true })
        else {
          writeWithBackup(configFile(home), next, backupsDir(home), 'opencode')
          if (rec?.originalMode !== undefined) fs.chmodSync(fs.realpathSync(configFile(home)), rec.originalMode)
        }
      }
      fs.rmSync(reachRecordFile(home), { force: true })
    },

    async reachStatus(home = defHome, url) {
      try {
        const found = findReach(readConfig(home))
        if (!found) return 'not_installed'
        // A v1-shaped entry is not read by opencode v2: reinstalling moves it to mcp.servers.
        return found.shape === 'v2' && found.entry.url === url ? 'installed' : 'outdated'
      } catch {
        return 'not_installed'
      }
    },

    // Nothing reaches the hook socket for OpenCode any more (no plugin): its events come from the service.
    parse(_call: HookCall): AgentEvent[] {
      return []
    },

    encode() {
      return null
    },

    readSessionInfo() {
      return null
    },
  }
}
