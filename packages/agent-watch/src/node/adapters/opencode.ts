// OpenCode adapter: one plugin file in ~/.config/opencode/plugins. The plugin POSTs events to the hook
// socket and answers permissions/questions through OpenCode's own API when we reply.
import fs from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { execFile } from 'node:child_process'
import { backupsDir, hookSocketPath, installedDir, opencodePluginPath } from '../paths.js'
import { writeWithBackup } from '../json-hooks.js'
import type { HookCall } from '../hook-server.js'
import type { InstallPlan } from '../json-hooks.js'
import { OPENCODE_PLUGIN_MARKER, opencodePluginSource } from './opencode-plugin.js'
import type { AgentAdapter, AgentEvent, AgentQuestion } from './types.js'

export interface OpencodeDb { prepare(sql: string): { get(...args: unknown[]): unknown } }
export interface OpencodeDeps {
  home?: string
  run?: (cmd: string, args: string[], timeoutMs: number) => Promise<{ stdout: string; code: number | null }>
  openDb?: (file: string) => OpencodeDb | null
}

const defaultRun: NonNullable<OpencodeDeps['run']> = (cmd, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0
      resolve({ stdout: String(stdout ?? ''), code })
    })
  })

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const REACH_NAME = 'yuri-notch'
const configFile = (home: string) => path.join(home, '.config', 'opencode', 'opencode.json')
const reachRecordFile = (home: string) => path.join(installedDir(home), 'opencode-reach.json')
interface ReachRecord { createdFile: boolean; createdMcpKey: boolean; originalMode?: number }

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
      return { createdFile: r.createdFile, createdMcpKey: r.createdMcpKey, ...(typeof r.originalMode === 'number' ? { originalMode: r.originalMode } : {}) }
    }
  } catch {
    /* missing or corrupt */
  }
  return null
}

const dbFile = (home: string) => path.join(home, '.local', 'share', 'opencode', 'opencode.db')

function readFirstLine(file: string): { exists: boolean; first: string; text: string } {
  try {
    const text = fs.readFileSync(file, 'utf8')
    return { exists: true, first: text.split('\n', 1)[0].replace(/\r$/, ''), text }
  } catch {
    return { exists: false, first: '', text: '' }
  }
}

export function createOpencodeAdapter(deps: OpencodeDeps = {}): AgentAdapter {
  const defHome = deps.home ?? homedir()
  const run = deps.run ?? defaultRun
  const openDb = deps.openDb ?? (() => null)
  const source = (home: string) => opencodePluginSource(hookSocketPath(home))

  const status = (home = defHome): 'installed' | 'not_installed' | 'outdated' => {
    const f = readFirstLine(opencodePluginPath(home))
    if (!f.exists || f.first !== OPENCODE_PLUGIN_MARKER) return 'not_installed'
    return f.text === source(home) ? 'installed' : 'outdated'
  }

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
      const file = opencodePluginPath(home)
      return {
        file,
        add: [],
        alreadyInstalled: status(home) === 'installed',
        summary: [`Write the agent-notch plugin to ${file}`, 'Other OpenCode plugins are left untouched.'],
      }
    },

    install(home = defHome) {
      const file = opencodePluginPath(home)
      const f = readFirstLine(file)
      if (f.exists && f.first !== OPENCODE_PLUGIN_MARKER) {
        const dir = backupsDir(home)
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        for (let i = 0; ; i++) {
          try {
            fs.writeFileSync(path.join(dir, `opencode-${stamp}${i ? `-${i}` : ''}.js`), f.text, { mode: 0o600, flag: 'wx' })
            break
          } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
          }
        }
      }
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, source(home), { mode: 0o644 })
      fs.chmodSync(file, 0o644)
    },

    remove(home = defHome) {
      const file = opencodePluginPath(home)
      const f = readFirstLine(file)
      if (!f.exists) return
      if (f.first !== OPENCODE_PLUGIN_MARKER) throw new Error(`refusing to delete ${file}: it is not the agent-notch plugin`)
      fs.rmSync(file, { force: true })
    },

    status,

    planReach(home = defHome, url) {
      const file = configFile(home)
      let already = false
      try {
        const e = readConfig(home)?.mcp
        already = isObj(e) && isObj(e[REACH_NAME]) && e[REACH_NAME].url === url
      } catch {
        /* install will refuse; the plan just reports not installed */
      }
      return {
        file,
        add: [],
        alreadyInstalled: already,
        summary: [
          `Add mcp["${REACH_NAME}"] to ${file}: remote ${url} with header Authorization: Bearer ••••`,
          ...(fs.existsSync(path.join(path.dirname(file), 'opencode.jsonc'))
            ? ['OpenCode also has opencode.jsonc; Yuri adds its entry to opencode.json, which OpenCode merges.']
            : []),
          'The file is set to owner-only (0600) because it holds the token. Everything else in that file is left untouched (a backup is kept).',
          `Remove deletes only mcp["${REACH_NAME}"].`,
        ],
      }
    },

    async installReach(home = defHome, mcp) {
      const cur = readConfig(home)
      const next: Record<string, unknown> = { ...(cur ?? {}) }
      const hadMcp = isObj(next.mcp)
      const servers: Record<string, unknown> = hadMcp ? { ...(next.mcp as Record<string, unknown>) } : {}
      if (next.mcp !== undefined && !hadMcp) throw new Error(`refusing to modify ${configFile(home)}: "mcp" is not an object`)
      servers[REACH_NAME] = { type: 'remote', url: mcp.url, enabled: true, headers: { Authorization: `Bearer ${mcp.token}` } }
      next.mcp = servers
      const file = configFile(home)
      const modeBefore = cur === null ? undefined : fs.statSync(fs.realpathSync(file)).mode & 0o777
      writeWithBackup(file, next, backupsDir(home), 'opencode')
      fs.chmodSync(fs.realpathSync(file), 0o600) // the file now holds a bearer token
      const old = readReachRecord(home)
      const originalMode = old ? old.originalMode : modeBefore
      const rec: ReachRecord = {
        createdFile: old ? old.createdFile : cur === null,
        createdMcpKey: old ? old.createdMcpKey : !hadMcp,
        ...(originalMode !== undefined ? { originalMode } : {}),
      }
      fs.mkdirSync(installedDir(home), { recursive: true, mode: 0o700 })
      fs.writeFileSync(reachRecordFile(home), JSON.stringify(rec, null, 2) + '\n', { mode: 0o600 })
    },

    async removeReach(home = defHome) {
      const cur = readConfig(home)
      if (cur && isObj(cur.mcp) && REACH_NAME in cur.mcp) {
        const rec = readReachRecord(home)
        const next: Record<string, unknown> = { ...cur }
        const servers = { ...(cur.mcp as Record<string, unknown>) }
        delete servers[REACH_NAME]
        if (Object.keys(servers).length === 0 && rec?.createdMcpKey) delete next.mcp
        else next.mcp = servers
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
        const e = readConfig(home)?.mcp
        const entry = isObj(e) ? e[REACH_NAME] : undefined
        if (!isObj(entry)) return 'not_installed'
        return entry.url === url ? 'installed' : 'outdated'
      } catch {
        return 'not_installed'
      }
    },

    parse(call: HookCall): AgentEvent[] {
      const b = call.body
      if (!isObj(b)) return []
      const type = str(b.type)
      const p = isObj(b.properties) ? b.properties : null
      if (!type || !p) return []
      const cwd = str(b.directory)
      const base = { ...(cwd ? { cwd } : {}), at: Date.now(), ...(call.term ? { term: call.term } : {}) }

      if (type === 'permission.asked') {
        const sessionId = str(p.sessionID)
        const id = str(p.id)
        if (!sessionId || !id) return []
        const always = Array.isArray(p.always) ? p.always : []
        const patterns = Array.isArray(p.patterns) ? p.patterns.filter((x) => typeof x === 'string') : []
        const detail = patterns.join(' ')
        return [
          {
            kind: 'approval',
            sessionId,
            ...base,
            title: str(p.permission) ?? 'permission',
            ...(detail ? { detail } : {}),
            canAnswer: true,
            canAlways: always.length > 0,
            nativeId: id,
            raw: b,
          },
        ]
      }
      if (type === 'question.asked') {
        const sessionId = str(p.sessionID)
        const id = str(p.id)
        if (!sessionId || !id || !Array.isArray(p.questions)) return []
        const questions: AgentQuestion[] = p.questions.filter(isObj).map((q) => ({
          question: str(q.question) ?? '',
          ...(str(q.header) ? { header: str(q.header) } : {}),
          options: Array.isArray(q.options) ? q.options.filter(isObj).map((o) => str(o.label)).filter((l): l is string => !!l) : [],
          multiSelect: q.multiple === true,
        }))
        return [{ kind: 'question', sessionId, ...base, questions, nativeId: id, raw: b }]
      }
      if (type === 'permission.replied' || type === 'question.replied' || type === 'question.rejected') {
        const nativeId = str(p.requestID) ?? str(p.id)
        return nativeId ? [{ kind: 'resolved', nativeId }] : []
      }
      if (type === 'session.status' || type === 'session.idle') {
        const sessionId = str(p.sessionID)
        if (!sessionId) return []
        let state: 'working' | 'idle'
        if (type === 'session.idle') state = 'idle'
        else {
          const s = p.status
          const t = isObj(s) ? str(s.type) : str(s)
          if (t === 'busy' || t === 'retry') state = 'working'
          else if (t === 'idle') state = 'idle'
          else return []
        }
        return [{ kind: 'session', sessionId, ...base, state }]
      }
      return []
    },

    encode(event, decision) {
      if ('release' in decision) return null
      if ('reply' in decision) return event.kind === 'approval' ? { reply: decision.reply } : null
      if (event.kind !== 'question') return null
      const answers = event.questions.map((q) => (decision.answers[q.question] !== undefined ? [decision.answers[q.question]] : []))
      return answers.some((a) => a.length > 0) ? { answers } : null
    },

    readSessionInfo(sessionId, _cwd, home = defHome) {
      try {
        const db = openDb(dbFile(home))
        if (!db) return null
        const row = db.prepare('SELECT model, time_updated FROM session WHERE id = ?').get(sessionId)
        if (!isObj(row)) return null
        let model: string | undefined
        // Real OpenCode stores {id, providerID}; older shapes used modelID.
        const fromObj = (o: Record<string, unknown>): string | undefined => {
          const id = str(o.modelID) ? String(o.modelID) : str(o.id) ? String(o.id) : undefined
          if (!id) return undefined
          return str(o.providerID) ? `${o.providerID}/${id}` : id
        }
        const m = row.model
        if (typeof m === 'string' && m) {
          try {
            const j = JSON.parse(m)
            model = (isObj(j) ? fromObj(j) : undefined) ?? m
          } catch {
            model = m
          }
        } else if (isObj(m)) {
          model = fromObj(m)
        }
        const t = Number(row.time_updated)
        const out: { model?: string; updatedAt?: number } = {}
        if (model) out.model = model
        if (Number.isFinite(t) && t > 0) out.updatedAt = t
        return out.model || out.updatedAt ? out : null
      } catch {
        return null
      }
    },
  }
}
