// Antigravity CLI (agy) adapter: session state plus approval cards for run_command (PreToolUse).
// One named hook "agent-notch" in ~/.gemini/config/hooks.json. agy has no question/session-end hook.
import fs from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { execFile } from 'node:child_process'
import { backupsDir, bridgePath, installedDir } from '../paths.js'
import { installBridge } from '../bridge.js'
import type { HookCall } from '../hook-server.js'
import { writeWithBackup, type HookEntry, type InstallPlan } from '../json-hooks.js'
import type { AgentAdapter, AgentEvent } from './types.js'

export interface AgyDb { prepare(sql: string): { get(...args: unknown[]): unknown } }
export interface AntigravityDeps {
  home?: string
  run?: (cmd: string, args: string[], timeoutMs: number) => Promise<{ stdout: string; code: number | null }>
  openDb?: (file: string) => AgyDb | null
}

const defaultRun: NonNullable<AntigravityDeps['run']> = (cmd, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0
      resolve({ stdout: String(stdout ?? ''), code })
    })
  })

const KEY = 'agent-notch'
const EVENTS = ['SessionStart', 'PreInvocation', 'Stop'] as const
const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

const hooksFile = (home: string) => path.join(home, '.gemini', 'config', 'hooks.json')
const recordFile = (home: string) => path.join(installedDir(home), 'antigravity.json')
const dbFile = (home: string) => path.join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db')
const geminiConfigFile = (home: string) => path.join(home, '.gemini', 'config', 'config.json')
const agyCliSettingsFile = (home: string) => path.join(home, '.gemini', 'antigravity-cli', 'settings.json')
const agySettingsFile = (home: string) => path.join(home, '.gemini', 'antigravity', 'settings.json')
/** agy's own auto / turbo permission preset (e.g. AGENT_PERMISSION_PRESET_TURBO), as a whole word. */
const AUTO_PRESET = /(^|_)(TURBO|AUTO)($|_)/i

/**
 * Returns true if the user put agy itself in auto / turbo mode (session fields agy sets in the hook body,
 * or agy's own config files). Then no card is raised and the hook prints nothing, so agy's own policy
 * decides — Yuri never answers `auto_approve` for it. Fields inside `toolCall` (e.g. `SafeToAutoRun`) are
 * chosen by the MODEL per call, so they never count: a prompt-injected model could otherwise approve its
 * own shell command.
 */
export function isAgyAutoMode(call: HookCall | { body: unknown }, home: string): boolean {
  const b = call.body
  if (isObj(b)) {
    if (b.dangerouslySkipPermissions === true || b.autoApprove === true || b.turbo === true) return true
    if (typeof b.mode === 'string' && b.mode.toLowerCase() === 'auto') return true
    if (typeof b.executionMode === 'string' && b.executionMode.toLowerCase() === 'auto') return true
    if (typeof b.permissionPreset === 'string' && AUTO_PRESET.test(b.permissionPreset)) return true
  }

  try {
    const raw = fs.readFileSync(geminiConfigFile(home), 'utf8')
    const cfg = JSON.parse(raw)
    if (isObj(cfg) && isObj(cfg.userSettings)) {
      const us = cfg.userSettings
      if (us.dangerouslySkipPermissions === true) return true
      if (typeof us.mode === 'string' && us.mode.toLowerCase() === 'auto') return true
      if (typeof us.permissionPreset === 'string' && AUTO_PRESET.test(us.permissionPreset)) return true
      if (typeof us.autoExecutionPolicy === 'string' && /eager/i.test(us.autoExecutionPolicy)) return true
    }
  } catch {
    /* missing or unreadable config */
  }

  for (const file of [agyCliSettingsFile(home), agySettingsFile(home)]) {
    try {
      const raw = fs.readFileSync(file, 'utf8')
      const s = JSON.parse(raw)
      if (isObj(s)) {
        if (s.dangerouslySkipPermissions === true || s.autoApprove === true) return true
        if (typeof s.mode === 'string' && s.mode.toLowerCase() === 'auto') return true
        if (typeof s.permissionPreset === 'string' && AUTO_PRESET.test(s.permissionPreset)) return true
      }
    } catch {
      /* ignore */
    }
  }

  return false
}

// Wait 3 so curl finishes before agy's 5 s hook timeout. Lists MUST be flat: the {matcher,hooks} form
// is rejected for these events and agy drops the whole named hook.
const command = (home: string) => `${shQuote(bridgePath(home))} antigravity 3`
// PreToolUse is the exception: the GROUP form, held up to 145 s by the bridge (agy's hook timeout is
// 150 s). Empty output leaves agy's own prompt in charge.
const toolCommand = (home: string) => `${shQuote(bridgePath(home))} antigravity 145`
// The tools agy asks about in its terminal: shell commands and file writes. One group each, since
// agy's matcher is a plain tool name.
const ASKED_TOOLS = ['run_command', 'write_file', 'edit_file', 'delete_file'] as const
const entriesFor = (home: string): HookEntry[] => [
  ...EVENTS.map((event) => ({ event, command: command(home), timeout: 5 })),
  ...ASKED_TOOLS.map((matcher) => ({ event: 'PreToolUse', matcher, command: toolCommand(home), timeout: 150 })),
]
const expected = (home: string): Record<string, unknown> => ({
  enabled: true,
  ...Object.fromEntries(EVENTS.map((e) => [e, [{ type: 'command', command: command(home), timeout: 5 }]])),
  PreToolUse: ASKED_TOOLS.map((matcher) => ({ matcher, hooks: [{ type: 'command', command: toolCommand(home), timeout: 150 }] })),
})

/** Missing file → null. Throws on unreadable / malformed / non-object content. */
function readHooks(home: string): Record<string, unknown> | null {
  let text: string
  try {
    text = fs.readFileSync(hooksFile(home), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
  const v = JSON.parse(text)
  if (!isObj(v)) throw new Error(`${hooksFile(home)} is not a JSON object`)
  return v
}

function readRecord(home: string): { createdFile: boolean } | null {
  try {
    const r = JSON.parse(fs.readFileSync(recordFile(home), 'utf8'))
    if (isObj(r) && typeof r.createdFile === 'boolean') return { createdFile: r.createdFile }
  } catch {
    /* missing or corrupt */
  }
  return null
}

/** '2026-10-20 14:40:36.004436+00:00' → ms; the zero time and junk → null. */
function parseTime(v: unknown): number | null {
  if (typeof v !== 'string') return null
  const iso = v.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1')
  const t = Date.parse(iso)
  if (Number.isNaN(t) || t <= 0) return null
  return t
}

export function createAntigravityAdapter(deps: AntigravityDeps = {}): AgentAdapter {
  const defHome = deps.home ?? homedir()
  const run = deps.run ?? defaultRun
  const openDb = deps.openDb ?? (() => null)

  const plan = (home = defHome): InstallPlan => {
    const file = hooksFile(home)
    const add = entriesFor(home)
    const lines = [
      ...add.map((x) => `${x.event}${x.matcher ? ` (${x.matcher})` : ''}: ${x.command}`),
      'PreToolUse puts shell-command and file-change approvals in the notch (held up to 140 s); otherwise agy asks in its terminal.',
      `Other named hooks in ${file} (e.g. yuri-approvals) are left untouched.`,
    ]
    try {
      const cur = readHooks(home)
      return { file, add, alreadyInstalled: JSON.stringify(cur?.[KEY]) === JSON.stringify(expected(home)), summary: lines }
    } catch (e) {
      const why = e instanceof SyntaxError ? 'is not valid JSON' : (e as Error).message
      return { file, add, alreadyInstalled: false, summary: [`${file} ${why}; install would refuse to modify it`, ...lines] }
    }
  }

  return {
    agent: 'antigravity',
    capabilities: { watch: true, approve: true, send: 'iterm', launch: true, reachYuri: false },

    async detect() {
      try {
        const r = await run('agy', ['--version'], 5000)
        if (r.code !== 0) return { installed: false }
        const version = r.stdout.trim().split(/\s+/)[0]
        return version ? { installed: true, version } : { installed: true }
      } catch {
        return { installed: false }
      }
    },

    plan,

    install(home = defHome) {
      installBridge(home)
      const cur = readHooks(home)
      const next = { ...(cur ?? {}), [KEY]: expected(home) }
      writeWithBackup(hooksFile(home), next, backupsDir(home), 'antigravity')
      const createdFile = (readRecord(home)?.createdFile ?? false) || cur === null
      fs.mkdirSync(installedDir(home), { recursive: true, mode: 0o700 })
      fs.writeFileSync(recordFile(home), JSON.stringify({ createdFile }, null, 2) + '\n', { mode: 0o600 })
    },

    remove(home = defHome) {
      const cur = readHooks(home)
      if (cur) {
        const next = { ...cur }
        delete next[KEY]
        if (readRecord(home)?.createdFile && Object.keys(next).length === 0) {
          backupAndDelete(home)
        } else {
          writeWithBackup(hooksFile(home), next, backupsDir(home), 'antigravity')
        }
      }
      fs.rmSync(recordFile(home), { force: true })
    },

    status(home = defHome) {
      try {
        const cur = readHooks(home)
        if (!cur || !(KEY in cur)) return 'not_installed'
        return JSON.stringify(cur[KEY]) === JSON.stringify(expected(home)) ? 'installed' : 'outdated'
      } catch {
        return 'not_installed'
      }
    },

    parse(call: HookCall): AgentEvent[] {
      const b = call.body
      if (!isObj(b)) return []
      const sessionId = str(b.conversationId)
      if (!sessionId) return []
      const ws = Array.isArray(b.workspacePaths) ? str(b.workspacePaths[0]) : undefined
      const model = str(b.modelName)
      if ('toolCall' in b) {
        const tc = b.toolCall
        const name = isObj(tc) ? str(tc.name) : undefined
        if (!name || !(ASKED_TOOLS as readonly string[]).includes(name)) return []
        const args = isObj(tc) && isObj(tc.args) ? tc.args : {}
        const cmd = name === 'run_command'
          ? str(args.CommandLine)
          : str(args.Path) ?? str(args.TargetFile) ?? JSON.stringify(args).slice(0, 300)
        if (!cmd) return []
        if (isAgyAutoMode(call, defHome)) {
          return [
            {
              kind: 'session',
              sessionId,
              ...(ws ? { cwd: ws } : {}),
              state: 'working',
              at: Date.now(),
              ...(call.term ? { term: call.term } : {}),
              ...(model ? { model } : {}),
            },
          ]
        }
        return [
          {
            kind: 'approval',
            sessionId,
            ...(ws ? { cwd: ws } : {}),
            at: Date.now(),
            ...(call.term ? { term: call.term } : {}),
            title: name,
            detail: cmd,
            canAnswer: true,
            canAlways: false,
            nativeId: undefined,
            raw: b,
          },
        ]
      }
      let state: 'working' | 'idle' | 'waiting'
      if ('invocationNum' in b || 'initialNumSteps' in b) state = 'working'
      else if ('fullyIdle' in b || 'terminationReason' in b || 'executionNum' in b) state = b.fullyIdle === false ? 'waiting' : 'idle'
      else state = 'idle'
      return [
        {
          kind: 'session',
          sessionId,
          ...(ws ? { cwd: ws } : {}),
          state,
          at: Date.now(),
          ...(call.term ? { term: call.term } : {}),
          ...(model ? { model } : {}),
        },
      ]
    },

    encode(event, decision) {
      if (event.kind !== 'approval' || !('reply' in decision)) return null
      if (decision.reply === 'reject') return { decision: 'deny', reason: 'Denied from the notch.' }
      return { decision: 'auto_approve' }
    },

    readSessionInfo(sessionId, _cwd, home = defHome) {
      try {
        const db = openDb(dbFile(home))
        if (!db) return null
        const row = db.prepare('SELECT last_modified_time FROM conversation_summaries WHERE conversation_id = ?').get(sessionId)
        const t = isObj(row) ? parseTime(row.last_modified_time) : null
        return t === null ? null : { updatedAt: t }
      } catch {
        return null
      }
    },
  }
}

function backupAndDelete(home: string): void {
  // Back up first (writeWithBackup validates + copies), then remove the file we created.
  writeWithBackup(hooksFile(home), {}, backupsDir(home), 'antigravity')
  fs.rmSync(fs.realpathSync(hooksFile(home)), { force: true })
}
