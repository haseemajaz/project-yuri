// Hermes adapter: session state from Hermes's shell hooks (observer events only; pre_tool_call can
// only block, so there are no approvals). Hooks live in ~/.hermes/config.yaml, which is YAML we
// never parse or rewrite: Install appends ONE marked block, and only when the file has no top-level
// `hooks:` key of its own; Remove deletes exactly that block. Hermes asks the user once to allow
// each new hook command on first use (its own consent model).
import fs from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { execFile } from 'node:child_process'
import { backupsDir, bridgePath, installedDir } from '../paths.js'
import { installBridge } from '../bridge.js'
import type { HookCall } from '../hook-server.js'
import type { HookEntry, InstallPlan } from '../json-hooks.js'
import type { AgentAdapter, AgentEvent } from './types.js'

export interface HermesDb { prepare(sql: string): { get(...args: unknown[]): unknown } }
export interface HermesDeps {
  home?: string
  run?: (cmd: string, args: string[], timeoutMs: number) => Promise<{ stdout: string; code: number | null }>
  openDb?: (file: string) => HermesDb | null
}

const defaultRun: NonNullable<HermesDeps['run']> = (cmd, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0
      resolve({ stdout: String(stdout ?? ''), code })
    })
  })

export const HERMES_BLOCK_START = '# >>> agent-notch (managed by Yuri — remove via the notch)'
export const HERMES_BLOCK_END = '# <<< agent-notch'
const START_RE = /^# >>> agent-notch\b.*$/m
const END_RE = /^# <<< agent-notch[ \t\r]*$/m
const HOOKS_KEY_RE = /^["']?hooks["']?\s*:/m

// on_session_end fires after EVERY turn (end of run_conversation), so it only means idle; the real
// teardown is on_session_finalize.
const EVENTS = ['on_session_start', 'pre_llm_call', 'post_llm_call', 'on_session_end', 'on_session_finalize'] as const
const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
const yamlQuote = (s: string): string => JSON.stringify(s) // a JSON string is a valid YAML double-quoted scalar
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

const configFile = (home: string) => path.join(home, '.hermes', 'config.yaml')
const recordFile = (home: string) => path.join(installedDir(home), 'hermes.json')
const dbFile = (home: string) => path.join(home, '.hermes', 'state.db')

// Hermes runs hook commands with shlex.split (no shell), so the single-quoted bridge path is one word.
// Wait 3 s so the bridge's curl is done well inside the hook's 5 s timeout.
const command = (home: string) => `${shQuote(bridgePath(home))} hermes 3`
const entriesFor = (home: string): HookEntry[] => EVENTS.map((event) => ({ event, command: command(home), timeout: 5 }))

/** The YAML lines to paste under (or as) `hooks:`; also what Install appends between the markers. */
function hookLines(home: string): string[] {
  return [
    'hooks:',
    ...EVENTS.flatMap((e) => [`  ${e}:`, `    - command: ${yamlQuote(command(home))}`, '      timeout: 5']),
  ]
}
const blockText = (home: string): string => [HERMES_BLOCK_START, ...hookLines(home), HERMES_BLOCK_END, ''].join('\n')

interface Span { start: number; end: number }
/** The marked block's byte span (start of its first line .. just after its last line's newline), or null. */
function findBlock(text: string): Span | null {
  const s = START_RE.exec(text)
  if (!s) return null
  const rest = text.slice(s.index)
  const e = END_RE.exec(rest)
  if (!e) return null
  let end = s.index + e.index + e[0].length
  if (text[end] === '\r') end++
  if (text[end] === '\n') end++
  return { start: s.index, end }
}
const withoutBlock = (text: string): string => {
  const b = findBlock(text)
  return b ? text.slice(0, b.start) + text.slice(b.end) : text
}
const hasUserHooks = (text: string): boolean => HOOKS_KEY_RE.test(withoutBlock(text))

/**
 * Hermes's save_config re-dumps config.yaml and drops comments, so our markers can vanish while the
 * hook entries live on as user data. The exact command string is the identity Hermes itself keys
 * consent on, so we also recognise our entries by it (it may be re-quoted by the dumper).
 */
interface Found { events: Set<string>; lines: string[] }
function findUnmarked(text: string, home: string): Found {
  const cmd = command(home)
  const variants = [cmd, cmd.replace(/'/g, "''"), JSON.stringify(cmd).slice(1, -1)]
  const lines = text.split('\n')
  const found: Found = { events: new Set(), lines: [] }
  lines.forEach((raw, i) => {
    const line = raw.replace(/\r$/, '')
    if (!variants.some((v) => line.includes(v))) return
    found.lines.push(line)
    for (let j = i - 1; j >= 0; j--) {
      const m = /^\s+["']?([a-z_]+)["']?\s*:\s*$/.exec(lines[j]!.replace(/\r$/, ''))
      if (m && (EVENTS as readonly string[]).includes(m[1]!)) {
        found.events.add(m[1]!)
        break
      }
    }
  })
  return found
}
const allEvents = (f: Found): boolean => EVENTS.every((e) => f.events.has(e))

/** Missing file → null. */
function readConfig(home: string): string | null {
  try {
    return fs.readFileSync(configFile(home), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

function readRecord(home: string): { createdFile: boolean; prefix: string } | null {
  try {
    const r = JSON.parse(fs.readFileSync(recordFile(home), 'utf8'))
    if (isObj(r) && typeof r.createdFile === 'boolean') return { createdFile: r.createdFile, prefix: typeof r.prefix === 'string' ? r.prefix : '' }
  } catch {
    /* missing or corrupt */
  }
  return null
}

/** Backs up the current file (0600) beside our other backups, then replaces it atomically keeping its mode. A symlink is written through. */
function writeConfig(home: string, next: string): void {
  const file = configFile(home)
  let target = file
  let mode = 0o600
  if (fs.existsSync(file)) {
    target = fs.realpathSync(file)
    const text = fs.readFileSync(target, 'utf8')
    mode = fs.statSync(target).mode & 0o777
    fs.mkdirSync(backupsDir(home), { recursive: true, mode: 0o700 })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    for (let i = 0; ; i++) {
      const b = path.join(backupsDir(home), `hermes-${stamp}${i ? `-${i}` : ''}.yaml`)
      try {
        fs.writeFileSync(b, text, { mode: 0o600, flag: 'wx' })
        break
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      }
    }
  } else {
    fs.mkdirSync(path.dirname(target), { recursive: true })
  }
  const tmp = `${target}.${process.pid}.tmp`
  fs.writeFileSync(tmp, next, { mode })
  fs.chmodSync(tmp, mode)
  fs.renameSync(tmp, target)
}

const refusal = (home: string): string =>
  [
    `${configFile(home)} already has a hooks: section, and Yuri never edits YAML it did not write.`,
    'Add these lines to it yourself (merge the event keys under your existing hooks:), then Hermes will ask once to allow them:',
    '',
    ...hookLines(home),
  ].join('\n')

export function createHermesAdapter(deps: HermesDeps = {}): AgentAdapter {
  const defHome = deps.home ?? homedir()
  const run = deps.run ?? defaultRun
  const openDb = deps.openDb ?? (() => null)

  const plan = (home = defHome): InstallPlan => {
    const file = configFile(home)
    const add = entriesFor(home)
    const lines = [
      ...add.map((x) => `${x.event}: ${x.command}`),
      'Hermes asks once to allow these hooks the first time it runs after Install.',
      `Adds one block marked "agent-notch" at the end of ${file}; Remove deletes just that block.`,
    ]
    try {
      const cur = readConfig(home)
      if (cur !== null && !findBlock(cur) && allEvents(findUnmarked(cur, home))) {
        return { file, add, alreadyInstalled: true, summary: [`Hermes's own config already carries these hooks (its markers were dropped); nothing to add.`, ...lines] }
      }
      if (cur !== null && hasUserHooks(cur)) {
        return {
          file, add, alreadyInstalled: false, blocked: true,
          blockedReason: 'config.yaml already has a hooks: section; add the lines below to it yourself.',
          summary: [...refusal(home).split('\n'), '', ...lines],
        }
      }
      const b = cur === null ? null : findBlock(cur)
      const same = b !== null && cur!.slice(b.start, b.end) === blockText(home)
      return { file, add, alreadyInstalled: same, summary: lines }
    } catch (e) {
      return { file, add, alreadyInstalled: false, summary: [`${file} can't be read (${(e as Error).message}); install would refuse to modify it`, ...lines] }
    }
  }

  return {
    agent: 'hermes',
    capabilities: { watch: true, approve: false, send: 'iterm', launch: true, reachYuri: false },

    async detect() {
      try {
        const r = await run('hermes', ['--version'], 5000)
        if (r.code !== 0) return { installed: false }
        const m = /(\d+\.\d+[\w.+-]*)/.exec(r.stdout)
        return m ? { installed: true, version: m[1]! } : { installed: true }
      } catch {
        return { installed: false }
      }
    },

    plan,

    install(home = defHome) {
      const cur = readConfig(home)
      if (cur !== null && !findBlock(cur) && allEvents(findUnmarked(cur, home))) {
        installBridge(home) // already present as Hermes-rewritten entries: nothing to add
        return
      }
      if (cur !== null && hasUserHooks(cur)) throw new Error(refusal(home))
      installBridge(home)
      let next: string
      let prefix = ''
      if (cur !== null && findBlock(cur)) {
        // Re-install: replace our block in place (a user's edits inside it are ours to rewrite).
        const b = findBlock(cur)!
        next = cur.slice(0, b.start) + blockText(home) + cur.slice(b.end)
        prefix = readRecord(home)?.prefix ?? ''
      } else {
        prefix = cur !== null && cur !== '' && !cur.endsWith('\n') ? '\n' : ''
        next = (cur ?? '') + prefix + blockText(home)
      }
      writeConfig(home, next)
      const createdFile = (readRecord(home)?.createdFile ?? false) || cur === null
      fs.mkdirSync(installedDir(home), { recursive: true, mode: 0o700 })
      fs.writeFileSync(recordFile(home), JSON.stringify({ createdFile, prefix }, null, 2) + '\n', { mode: 0o600 })
    },

    remove(home = defHome) {
      const cur = readConfig(home)
      const rec = readRecord(home)
      const b = cur === null ? null : findBlock(cur)
      if (cur !== null && b) {
        let start = b.start
        // The newline Install added to finish an unterminated last line goes with the block.
        if (rec?.prefix && cur.slice(0, start).endsWith(rec.prefix)) start -= rec.prefix.length
        const next = cur.slice(0, start) + cur.slice(b.end)
        if (rec?.createdFile && next.trim() === '') {
          writeConfig(home, next) // backs up first
          fs.rmSync(fs.realpathSync(configFile(home)), { force: true })
        } else {
          writeConfig(home, next)
        }
      }
      if (cur !== null && !b) {
        const f = findUnmarked(cur, home)
        if (f.lines.length > 0) {
          // Never rewrite YAML we did not write: keep the record and say so (the caller must not report success).
          throw new Error(
            `Hermes rewrote its config; remove these lines yourself (and the event keys left empty) from ${configFile(home)}:\n${f.lines.join('\n')}`,
          )
        }
      }
      fs.rmSync(recordFile(home), { force: true })
    },

    status(home = defHome) {
      try {
        const cur = readConfig(home)
        const b = cur === null ? null : findBlock(cur)
        if (cur === null) return 'not_installed'
        if (!b) {
          const f = findUnmarked(cur, home)
          return f.events.size === 0 ? 'not_installed' : allEvents(f) ? 'installed' : 'outdated'
        }
        return cur.slice(b.start, b.end) === blockText(home) ? 'installed' : 'outdated'
      } catch {
        return 'not_installed'
      }
    },

    parse(call: HookCall): AgentEvent[] {
      const b = call.body
      if (!isObj(b)) return []
      const extra = isObj(b.extra) ? b.extra : {}
      const sessionId = str(b.session_id) ?? str(extra.session_id)
      if (!sessionId) return []
      let state: 'working' | 'idle' | 'ended'
      switch (b.hook_event_name) {
        case 'on_session_start': state = 'idle'; break
        case 'pre_llm_call': state = 'working'; break
        case 'post_llm_call': state = 'idle'; break
        case 'on_session_end': state = 'idle'; break
        case 'on_session_finalize': state = 'ended'; break
        default: return []
      }
      const cwd = str(b.cwd)
      const model = str(extra.model)
      return [
        {
          kind: 'session',
          sessionId,
          ...(cwd ? { cwd } : {}),
          state,
          at: Date.now(),
          ...(call.term ? { term: call.term } : {}),
          ...(model ? { model } : {}),
        },
      ]
    },

    // Hermes has no approvals here (pre_tool_call can only block): nothing is ever printed back.
    encode() {
      return null
    },

    readSessionInfo(sessionId, _cwd, home = defHome) {
      try {
        const file = dbFile(home)
        if (!fs.existsSync(file)) return null
        const db = openDb(file)
        if (!db) return null
        const row = db
          .prepare(
            'SELECT model, started_at, (SELECT MAX(timestamp) FROM messages WHERE messages.session_id = sessions.id) AS last_at FROM sessions WHERE id = ?',
          )
          .get(sessionId)
        if (!isObj(row)) return null
        const secs = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v * 1000) : undefined)
        const updatedAt = secs(row.last_at) ?? secs(row.started_at)
        const model = str(row.model)
        if (!model && updatedAt === undefined) return null
        return { ...(model ? { model } : {}), ...(updatedAt !== undefined ? { updatedAt } : {}) }
      } catch {
        return null
      }
    },
  }
}
