// Installer core for agents whose hooks live in a JSON file as `hooks.<Event>: [{matcher?, hooks:[...]}]`.
// Ours are the groups whose every command contains `tag`; nothing else is ever touched.
import fs from 'node:fs'
import path from 'node:path'

export interface HookEntry { event: string; matcher?: string; command: string; timeout: number; name?: string }
export interface InstallPlan {
  file: string
  add: HookEntry[]
  alreadyInstalled: boolean
  summary: string[]
  /** Install would refuse (e.g. the user's own hooks section); `summary` then holds what to do by hand. */
  blocked?: boolean
  blockedReason?: string
}
/** What install created, so remove can undo exactly that and nothing else. */
export interface InstallRecord { createdHooksKey: boolean; createdEvents: string[] }

type Json = Record<string, unknown>
interface Hook { command?: unknown; [k: string]: unknown }
interface Group { matcher?: string; hooks?: Hook[]; [k: string]: unknown }

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)

function root(current: unknown): Json {
  if (!isObj(current)) throw new Error('settings file is not a JSON object')
  return current
}
function hooksOf(cur: Json): Json | undefined {
  if (cur.hooks === undefined) return undefined
  if (!isObj(cur.hooks)) throw new Error('"hooks" in the settings file is not an object')
  return cur.hooks
}
const isOurs = (g: unknown, tag: string): boolean =>
  isObj(g) &&
  Array.isArray(g.hooks) &&
  g.hooks.length > 0 &&
  g.hooks.every((h) => isObj(h) && typeof h.command === 'string' && h.command.includes(tag))

function groupFor(e: HookEntry): Group {
  return {
    ...(e.matcher !== undefined ? { matcher: e.matcher } : {}),
    hooks: [{ type: 'command', command: e.command, timeout: e.timeout, ...(e.name ? { name: e.name } : {}) }],
  }
}

export function planJsonHooks(current: unknown, entries: HookEntry[], tag: string, file: string): InstallPlan {
  const hooks = hooksOf(root(current))
  const installed = entries.every((e) => {
    const list = hooks?.[e.event]
    return (
      Array.isArray(list) &&
      list.some((g) => isOurs(g, tag) && JSON.stringify(g) === JSON.stringify(groupFor(e)))
    )
  })
  return {
    file,
    add: entries,
    alreadyInstalled: installed,
    summary: entries.map((e) => `${e.event}${e.matcher ? ` [${e.matcher}]` : ''}: ${e.command}`),
  }
}

export function applyJsonHooks(
  current: unknown,
  entries: HookEntry[],
  tag: string,
): { next: Record<string, unknown>; record: InstallRecord } {
  const next = structuredClone(root(current))
  const createdHooksKey = next.hooks === undefined
  const hooks = hooksOf(next) ?? (next.hooks = {}) as Json
  const createdEvents: string[] = []
  for (const e of entries) {
    const existing = hooks[e.event]
    if (existing !== undefined && !Array.isArray(existing)) throw new Error(`hooks.${e.event} is not an array`)
    if (existing === undefined && !createdEvents.includes(e.event)) createdEvents.push(e.event)
  }
  for (const e of entries) {
    const list = ((hooks[e.event] as unknown[] | undefined) ?? [])
    hooks[e.event] = list.filter((g) => !isOurs(g, tag))
  }
  for (const e of entries) (hooks[e.event] as unknown[]).push(groupFor(e))
  return { next, record: { createdHooksKey, createdEvents } }
}

export function removeJsonHooks(current: unknown, tag: string, record: InstallRecord | null): Record<string, unknown> {
  const next = structuredClone(root(current))
  const hooks = hooksOf(next)
  if (!hooks) return next
  for (const [ev, list] of Object.entries(hooks)) {
    if (Array.isArray(list)) hooks[ev] = list.filter((g) => !isOurs(g, tag))
  }
  if (record) {
    for (const ev of record.createdEvents) {
      const list = hooks[ev]
      if (Array.isArray(list) && list.length === 0) delete hooks[ev]
    }
    if (record.createdHooksKey && Object.keys(hooks).length === 0) delete next.hooks
  }
  return next
}

/** Backs up the current file (0600), then replaces it atomically, keeping its mode. A symlink is written through. */
export function writeWithBackup(file: string, next: Record<string, unknown>, backupsDir: string, agent: string): void {
  let target = file
  let mode = 0o600
  if (fs.existsSync(file)) {
    target = fs.realpathSync(file)
    let parsed: unknown
    const text = fs.readFileSync(target, 'utf8')
    try {
      parsed = JSON.parse(text)
    } catch {
      throw new Error(`refusing to modify ${file}: it is not valid JSON`)
    }
    if (!isObj(parsed)) throw new Error(`refusing to modify ${file}: it is not a JSON object`)
    mode = fs.statSync(target).mode & 0o777
    fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    for (let i = 0; ; i++) {
      const b = path.join(backupsDir, `${agent}-${stamp}${i ? `-${i}` : ''}.json`)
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
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode })
  fs.chmodSync(tmp, mode)
  fs.renameSync(tmp, target)
}
