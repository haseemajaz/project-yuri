// Claude Code adapter: hooks in ~/.claude/settings.json, transcripts under ~/.claude/projects.
import fs from 'node:fs'
import path from 'node:path'
import { homedir } from 'node:os'
import { execFile } from 'node:child_process'
import { backupsDir, bridgePath, installedDir } from '../paths.js'
import { installBridge } from '../bridge.js'
import type { HookCall } from '../hook-server.js'
import {
  applyJsonHooks,
  planJsonHooks,
  removeJsonHooks,
  writeWithBackup,
  type HookEntry,
  type InstallPlan,
  type InstallRecord,
} from '../json-hooks.js'
import { contextTokensFromUsage } from '../recent.js'
import type { AgentAdapter, AgentEvent, AgentQuestion, Decision } from './types.js'

export interface ClaudeDeps {
  home?: string
  run?: (cmd: string, args: string[], timeoutMs: number) => Promise<{ stdout: string; code: number | null }>
}

const defaultRun: NonNullable<ClaudeDeps['run']> = (cmd, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0
      resolve({ stdout: String(stdout ?? ''), code })
    })
  })

const HELD = { wait: 310, timeout: 320 }
const QUICK = { wait: 5, timeout: 10 }
const TABLE: { event: string; matcher?: string; wait: number; timeout: number }[] = [
  { event: 'PermissionRequest', ...HELD },
  { event: 'PreToolUse', matcher: 'AskUserQuestion', ...HELD },
  { event: 'UserPromptSubmit', ...QUICK },
  { event: 'Stop', ...QUICK },
  { event: 'Notification', ...QUICK },
  { event: 'SessionStart', ...QUICK },
  { event: 'SessionEnd', ...QUICK },
]

/** Claude Code's folder name for a project: every non-alphanumeric char becomes '-'. */
export const claudeProjectSlug = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-')

const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`
const entriesFor = (home: string): HookEntry[] =>
  TABLE.map((t) => ({
    event: t.event,
    ...(t.matcher !== undefined ? { matcher: t.matcher } : {}),
    command: `${shQuote(bridgePath(home))} claude ${t.wait}`,
    timeout: t.timeout,
  }))

const settingsFile = (home: string) => path.join(home, '.claude', 'settings.json')
const recordFile = (home: string) => path.join(installedDir(home), 'claude.json')

const REACH_NAME = 'yuri-notch'
const claudeJson = (home: string) => path.join(home, '.claude.json')

/** The registered url of our MCP server in ~/.claude.json (user scope), read-only. null = none / unreadable. */
function reachUrl(home: string): string | null {
  try {
    const j = JSON.parse(fs.readFileSync(claudeJson(home), 'utf8'))
    const e = isObj(j) && isObj(j.mcpServers) ? j.mcpServers[REACH_NAME] : undefined
    return isObj(e) ? (str(e.url) ?? '') : null
  } catch {
    return null
  }
}

/** Missing file → {}. Throws on unreadable / malformed content. */
function readSettings(home: string): unknown {
  let text: string
  try {
    text = fs.readFileSync(settingsFile(home), 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw e
  }
  return JSON.parse(text)
}

function readRecord(home: string): InstallRecord | null {
  try {
    const r = JSON.parse(fs.readFileSync(recordFile(home), 'utf8'))
    if (r && typeof r.createdHooksKey === 'boolean' && Array.isArray(r.createdEvents)) {
      return { createdHooksKey: r.createdHooksKey, createdEvents: r.createdEvents.filter((x: unknown) => typeof x === 'string') }
    }
  } catch {
    /* missing or corrupt */
  }
  return null
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)

/** Any group of ours (every command contains the tag) exists under any event? */
function hasOurs(settings: unknown, tag: string): boolean {
  if (!isObj(settings) || !isObj(settings.hooks)) return false
  return Object.values(settings.hooks).some(
    (list) =>
      Array.isArray(list) &&
      list.some(
        (g) =>
          isObj(g) &&
          Array.isArray(g.hooks) &&
          g.hooks.length > 0 &&
          g.hooks.every((h) => isObj(h) && typeof h.command === 'string' && h.command.includes(tag)),
      ),
  )
}

export function createClaudeAdapter(deps: ClaudeDeps = {}): AgentAdapter {
  const defHome = deps.home ?? homedir()
  const run = deps.run ?? defaultRun

  const plan = (home = defHome): InstallPlan => {
    const file = settingsFile(home)
    const entries = entriesFor(home)
    try {
      return planJsonHooks(readSettings(home), entries, bridgePath(home), file)
    } catch (e) {
      const why = e instanceof SyntaxError ? 'is not valid JSON' : (e as Error).message
      return {
        file,
        add: entries,
        alreadyInstalled: false,
        summary: [`${file} ${why}; install would refuse to modify it`, ...entries.map((x) => `${x.event}: ${x.command}`)],
      }
    }
  }

  return {
    agent: 'claude',
    capabilities: { watch: true, approve: true, send: 'iterm', launch: true, reachYuri: true },

    async detect() {
      try {
        const r = await run('claude', ['--version'], 5000)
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
      const current = readSettings(home)
      const { next, record } = applyJsonHooks(current, entriesFor(home), bridgePath(home))
      writeWithBackup(settingsFile(home), next, backupsDir(home), 'claude')
      const old = readRecord(home)
      const merged: InstallRecord = {
        createdHooksKey: (old?.createdHooksKey ?? false) || record.createdHooksKey,
        createdEvents: [...new Set([...(old?.createdEvents ?? []), ...record.createdEvents])],
      }
      fs.mkdirSync(installedDir(home), { recursive: true, mode: 0o700 })
      fs.writeFileSync(recordFile(home), JSON.stringify(merged, null, 2) + '\n', { mode: 0o600 })
    },

    remove(home = defHome) {
      if (fs.existsSync(settingsFile(home))) {
        const next = removeJsonHooks(readSettings(home), bridgePath(home), readRecord(home))
        writeWithBackup(settingsFile(home), next, backupsDir(home), 'claude')
      }
      fs.rmSync(recordFile(home), { force: true })
    },

    status(home = defHome) {
      try {
        const cur = readSettings(home)
        if (!hasOurs(cur, bridgePath(home))) return 'not_installed'
        return planJsonHooks(cur, entriesFor(home), bridgePath(home), settingsFile(home)).alreadyInstalled
          ? 'installed'
          : 'outdated'
      } catch {
        return 'not_installed'
      }
    },

    planReach(home = defHome, url) {
      return {
        file: claudeJson(home),
        add: [],
        alreadyInstalled: reachUrl(home) === url,
        summary: [
          `Run: claude mcp add -s user --transport http ${REACH_NAME} ${url} -H "Authorization: Bearer ••••"`,
          `Registers Yuri as the "${REACH_NAME}" MCP server in your user-level Claude Code config (${claudeJson(home)}).`,
          `Remove runs: claude mcp remove -s user ${REACH_NAME}`,
        ],
      }
    },

    async installReach(home = defHome, mcp) {
      // Idempotent re-click: same url and the caller says the token is unchanged → nothing to do.
      if (mcp.sameToken && reachUrl(home) === mcp.url) return
      // Replace any older registration (a changed url/token); a failed remove just means there was none.
      await run('claude', ['mcp', 'remove', '-s', 'user', REACH_NAME], 15000).catch(() => undefined)
      const r = await run(
        'claude',
        ['mcp', 'add', '-s', 'user', '--transport', 'http', REACH_NAME, mcp.url, '-H', `Authorization: Bearer ${mcp.token}`],
        15000,
      ).catch(() => ({ stdout: '', code: null as number | null }))
      if (r.code !== 0)
        throw new Error(
          `claude mcp add failed (exit ${r.code ?? 'unknown'}); is the claude CLI installed and on PATH? The previous Yuri registration was removed; try Install again.`,
        )
    },

    async removeReach(home = defHome) {
      const r = await run('claude', ['mcp', 'remove', '-s', 'user', REACH_NAME], 15000).catch(() => ({ stdout: '', code: null as number | null }))
      if (r.code === null) throw new Error(`Couldn't run claude — remove it yourself with: claude mcp remove -s user ${REACH_NAME}`)
      // Non-zero is fine when it was never registered; anything still registered is a real failure.
      if (r.code !== 0 && reachUrl(home) !== null) throw new Error(`claude mcp remove failed (exit ${r.code})`)
    },

    async reachStatus(home = defHome, url) {
      const cur = reachUrl(home)
      if (cur === null) return 'not_installed'
      return cur === url ? 'installed' : 'outdated'
    },

    parse(call: HookCall): AgentEvent[] {
      const b = call.body
      if (!isObj(b)) return []
      const sessionId = str(b.session_id)
      if (!sessionId) return []
      const cwd = str(b.cwd)
      const base = { sessionId, ...(cwd ? { cwd } : {}), at: Date.now(), ...(call.term ? { term: call.term } : {}) }
      const session = (state: 'working' | 'idle' | 'waiting' | 'ended', model?: string): AgentEvent[] => [
        { kind: 'session', ...base, state, ...(model ? { model } : {}) },
      ]
      switch (b.hook_event_name) {
        case 'PermissionRequest': {
          const input = isObj(b.tool_input) ? b.tool_input : {}
          const detail = str(input.command) ?? str(input.file_path) ?? (JSON.stringify(input) ?? '').slice(0, 300)
          const sugg = Array.isArray(b.permission_suggestions) ? b.permission_suggestions : []
          return [
            {
              kind: 'approval',
              ...base,
              title: str(b.tool_name) ?? 'tool',
              detail,
              canAnswer: true,
              canAlways: sugg.length > 0,
              raw: b,
            },
          ]
        }
        case 'PreToolUse': {
          if (b.tool_name !== 'AskUserQuestion') return []
          const input = isObj(b.tool_input) ? b.tool_input : {}
          const qs = Array.isArray(input.questions) ? input.questions : []
          const questions: AgentQuestion[] = qs.filter(isObj).map((q) => ({
            question: String(q.question ?? ''),
            ...(str(q.header) ? { header: str(q.header) } : {}),
            options: (Array.isArray(q.options) ? q.options : [])
              .map((o) => (isObj(o) ? o.label : o))
              .filter((l): l is string => typeof l === 'string'),
            multiSelect: q.multiSelect === true,
          }))
          return [{ kind: 'question', ...base, questions, raw: b }]
        }
        case 'UserPromptSubmit':
          return session('working')
        case 'Stop':
          return session('idle')
        case 'Notification':
          return b.notification_type === 'idle_prompt' ? session('waiting') : []
        case 'SessionStart':
          return session('idle', str(b.model))
        case 'SessionEnd':
          return session('ended')
        default:
          return []
      }
    },

    encode(event, decision: Decision) {
      if ('release' in decision) return null
      if ('answers' in decision) {
        if (event.kind !== 'question' || !isObj(event.raw)) return null
        const input = isObj(event.raw.tool_input) ? event.raw.tool_input : {}
        return {
          hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'allow',
            updatedInput: { ...input, answers: decision.answers },
          },
        }
      }
      if (event.kind !== 'approval') return null
      const hso = (d: Record<string, unknown>) => ({
        hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: d },
      })
      if (decision.reply === 'reject') return hso({ behavior: 'deny', message: 'Denied from the notch.' })
      if (decision.reply === 'always') {
        const sugg = isObj(event.raw) ? event.raw.permission_suggestions : undefined
        return hso({ behavior: 'allow', ...(sugg !== undefined ? { updatedPermissions: sugg } : {}) })
      }
      return hso({ behavior: 'allow' })
    },

    readSessionInfo(sessionId, cwd, home = defHome) {
      try {
        if (!cwd) return null
        const file = path.join(home, '.claude', 'projects', claudeProjectSlug(cwd), `${sessionId}.jsonl`)
        const fd = fs.openSync(file, 'r')
        let text: string
        try {
          const size = fs.fstatSync(fd).size
          const len = Math.min(size, 64 * 1024)
          const buf = Buffer.alloc(len)
          fs.readSync(fd, buf, 0, len, size - len)
          text = buf.toString('utf8')
        } finally {
          fs.closeSync(fd)
        }
        const lines = text.split('\n')
        let newest: { updatedAt?: number; contextTokens?: number } | undefined
        let model: string | undefined
        for (let i = lines.length - 1; i >= 0; i--) {
          try {
            const o = JSON.parse(lines[i])
            if (isObj(o) && o.type === 'assistant') {
              if (!newest) {
                const t = typeof o.timestamp === 'string' ? Date.parse(o.timestamp) : NaN
                const u = isObj(o.message) && isObj(o.message.usage) ? o.message.usage : undefined
                const contextTokens = contextTokensFromUsage(u)
                newest = {
                  ...(Number.isNaN(t) ? {} : { updatedAt: t }),
                  ...(contextTokens !== undefined ? { contextTokens } : {}),
                }
              }
              // Claude Code writes "<synthetic>" for its own placeholder turns: not a model, keep looking.
              const m = isObj(o.message) ? str(o.message.model) : undefined
              if (m && m !== '<synthetic>') {
                model = m
                break
              }
            }
          } catch {
            /* partial first line or junk */
          }
        }
        if (newest) return { ...(model ? { model } : {}), ...newest }
        return null
      } catch {
        return null
      }
    },
  }
}
