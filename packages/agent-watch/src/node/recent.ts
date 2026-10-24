import fs from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type { OpencodeHistory, TranscriptDb } from './transcripts.js'
import type { WatchedAgent } from './adapters/types.js'

export interface RecentSession {
  agent: WatchedAgent
  sessionId: string
  title: string
  cwd?: string
  updatedAt: number
}

export interface RecentOpts {
  home?: string
  /** Look-back window in days (default 30). */
  days?: number
  /** Most rows returned (default 200). */
  limit?: number
  openDb?: (p: string) => unknown
  /** OpenCode's sessions (the user's v2 service); without it OpenCode is absent. */
  opencode?: OpencodeHistory
  now?: () => number
}

const DAY_MS = 86_400_000
const HEAD_BYTES = 64 * 1024
const TITLE_MAX = 120
const UNTITLED = '(untitled)'

/** Session ids become file names / SQL args: never let one leave its folder. */
const SAFE_ID = /^[A-Za-z0-9._-]+$/
const safeId = (id: unknown): id is string => typeof id === 'string' && SAFE_ID.test(id) && id !== '.' && id !== '..'
const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined)
const title = (s: string | undefined): string => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX)
  return t || UNTITLED
}

/**
 * Tokens in the context of one assistant `usage` record: input + cache read + cache creation. The
 * window size is not in a transcript (a `[1m]` alias never appears in `message.model`), so this is a
 * count, not a percentage. undefined when there is no usage to go on.
 */
export function contextTokensFromUsage(
  usage: { input_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } | undefined,
): number | undefined {
  if (!usage) return undefined
  const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0)
  const used = n(usage.input_tokens) + n(usage.cache_read_input_tokens) + n(usage.cache_creation_input_tokens)
  return used > 0 ? used : undefined
}

/** Text of a user record, or undefined for tool results, meta and slash-command scaffolding. */
function userText(rec: Record<string, unknown>): string | undefined {
  if (rec.isMeta === true) return undefined
  const content = obj(rec.message)?.content
  let text: string | undefined
  if (typeof content === 'string') text = content
  else if (Array.isArray(content)) {
    for (const b of content) {
      const blk = obj(b)
      if (blk?.type === 'text' && str(blk.text)?.trim()) {
        text = blk.text as string
        break
      }
    }
  }
  if (!text?.trim()) return undefined
  return /^\s*<(local-command|command-)/.test(text) ? undefined : text
}

/** First user prompt and cwd from the first 64 KB of a Claude transcript. */
function claudeHead(file: string): { title?: string; cwd?: string } {
  const fd = fs.openSync(file, 'r')
  let text: string
  let cut = false
  try {
    const size = fs.fstatSync(fd).size
    const len = Math.min(size, HEAD_BYTES)
    const buf = Buffer.alloc(len)
    fs.readSync(fd, buf, 0, len, 0)
    text = buf.toString('utf8')
    cut = size > len
  } finally {
    fs.closeSync(fd)
  }
  const lines = text.split('\n')
  if (cut) lines.pop() // the last line is incomplete
  let cwd: string | undefined
  for (const l of lines) {
    if (!l.trim()) continue
    let rec: Record<string, unknown> | null
    try {
      rec = obj(JSON.parse(l))
    } catch {
      continue
    }
    if (!rec) continue
    cwd ??= str(rec.cwd)
    if (rec.type === 'user') {
      const t = userText(rec)
      if (t) return { title: t, ...(cwd ? { cwd } : {}) }
    }
  }
  return cwd ? { cwd } : {}
}

function claudeRecent(home: string, cutoff: number, limit: number): RecentSession[] {
  const root = path.join(home, '.claude', 'projects')
  const found: { file: string; id: string; mtime: number }[] = []
  for (const proj of fs.readdirSync(root, { withFileTypes: true })) {
    if (!proj.isDirectory()) continue
    let names: string[]
    try {
      names = fs.readdirSync(path.join(root, proj.name))
    } catch {
      continue
    }
    for (const n of names) {
      if (!n.endsWith('.jsonl')) continue
      const id = n.slice(0, -'.jsonl'.length)
      if (!safeId(id)) continue
      const file = path.join(root, proj.name, n)
      try {
        const st = fs.statSync(file)
        if (st.isFile() && st.mtimeMs >= cutoff) found.push({ file, id, mtime: st.mtimeMs })
      } catch {
        /* vanished */
      }
    }
  }
  // Only the newest `limit` are opened; the rest of a huge history is never read.
  found.sort((a, b) => b.mtime - a.mtime)
  const out: RecentSession[] = []
  for (const f of found.slice(0, limit)) {
    let head: { title?: string; cwd?: string } = {}
    try {
      head = claudeHead(f.file)
    } catch {
      /* unreadable: still listed, untitled */
    }
    out.push({ agent: 'claude', sessionId: f.id, title: title(head.title), ...(head.cwd ? { cwd: head.cwd } : {}), updatedAt: f.mtime })
  }
  return out
}

function openIfPresent(file: string, openDb?: (p: string) => unknown): TranscriptDb | null {
  if (!openDb || !fs.existsSync(file)) return null
  return (openDb(file) as TranscriptDb | null) ?? null
}

/** The history lists top-level sessions without Yuri's own, newest first. */
async function opencodeRecent(cutoff: number, limit: number, history?: OpencodeHistory): Promise<RecentSession[]> {
  if (!history) return []
  const out: RecentSession[] = []
  for (const r of await history.listSessions({ limit })) {
    const t = Number(r?.updated)
    if (!r || !safeId(r.id) || !Number.isFinite(t) || t < cutoff) continue
    const cwd = str(r.directory)
    out.push({ agent: 'opencode', sessionId: r.id, title: title(str(r.title)), ...(cwd ? { cwd } : {}), updatedAt: t })
  }
  return out
}

/** '2026-10-20 14:40:36.004436+00:00' → ms (same shape the agy adapter parses); zero time and junk → null. */
function parseAgyTime(v: unknown): number | null {
  if (typeof v !== 'string') return null
  const t = Date.parse(v.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1'))
  return Number.isNaN(t) || t <= 0 ? null : t
}

/** First workspace of `["file:///p/a","file:///p/b"]` as a path. */
function agyCwd(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  try {
    const list = JSON.parse(v)
    const first = Array.isArray(list) ? list.find((x) => typeof x === 'string' && x) : undefined
    if (typeof first !== 'string') return undefined
    return first.startsWith('file://') ? decodeURIComponent(first.slice('file://'.length)) : first
  } catch {
    return undefined
  }
}

function agyRecent(home: string, cutoff: number, openDb?: (p: string) => unknown): RecentSession[] {
  const db = openIfPresent(path.join(home, '.gemini', 'antigravity-cli', 'conversation_summaries.db'), openDb)
  if (!db) return []
  const rows = db
    .prepare('SELECT conversation_id, title, workspace_uris, last_modified_time, parent_conversation_id FROM conversation_summaries')
    .all()
  const out: RecentSession[] = []
  for (const r of rows) {
    const row = obj(r)
    if (!row || !safeId(row.conversation_id)) continue
    if (str(row.parent_conversation_id)) continue // sub-conversations are not sessions of their own
    const t = parseAgyTime(row.last_modified_time)
    if (t === null || t < cutoff) continue
    const cwd = agyCwd(row.workspace_uris)
    out.push({ agent: 'antigravity', sessionId: row.conversation_id, title: title(str(row.title)), ...(cwd ? { cwd } : {}), updatedAt: t })
  }
  return out
}

function hermesRecent(home: string, cutoff: number, limit: number, openDb?: (p: string) => unknown): RecentSession[] {
  const db = openIfPresent(path.join(home, '.hermes', 'state.db'), openDb)
  if (!db) return []
  // Hermes stores epoch SECONDS. Top-level, unarchived sessions only (compression/delegation children carry a parent).
  const rows = db
    .prepare(
      'SELECT id, title, cwd, updated FROM (' +
        'SELECT s.id AS id, s.title AS title, s.cwd AS cwd, ' +
        'COALESCE((SELECT MAX(m.timestamp) FROM messages m WHERE m.session_id = s.id), s.started_at) AS updated ' +
        'FROM sessions s WHERE s.parent_session_id IS NULL AND s.archived = 0) ' +
        'WHERE updated >= ? ORDER BY updated DESC LIMIT ?',
    )
    .all(cutoff / 1000, limit)
  const out: RecentSession[] = []
  for (const r of rows) {
    const row = obj(r)
    const secs = Number(row?.updated)
    if (!row || !safeId(row.id) || typeof row.updated !== 'number' || !Number.isFinite(secs)) continue
    const t = Math.round(secs * 1000)
    if (t < cutoff) continue
    const cwd = str(row.cwd)
    out.push({ agent: 'hermes', sessionId: row.id, title: title(str(row.title)), ...(cwd ? { cwd } : {}), updatedAt: t })
  }
  return out
}

/**
 * Past sessions of all four agents, newest first (default: last 30 days, at most 200). Read-only;
 * an agent whose files, database or service are missing or locked is simply absent. Never rejects.
 */
export async function listRecentSessions(opts: RecentOpts = {}): Promise<RecentSession[]> {
  const home = opts.home ?? homedir()
  const limit = Math.max(1, opts.limit ?? 200)
  const cutoff = (opts.now ?? Date.now)() - (opts.days ?? 30) * DAY_MS
  const all: RecentSession[] = []
  const attempt = (f: () => RecentSession[]): void => {
    try {
      all.push(...f())
    } catch {
      /* that agent's rows are just absent */
    }
  }
  attempt(() => claudeRecent(home, cutoff, limit))
  attempt(() => agyRecent(home, cutoff, opts.openDb))
  attempt(() => hermesRecent(home, cutoff, limit, opts.openDb))
  try {
    all.push(...(await opencodeRecent(cutoff, limit, opts.opencode)))
  } catch {
    /* OpenCode's service is not running: its rows are just absent */
  }
  all.sort((a, b) => b.updatedAt - a.updatedAt)
  return all.slice(0, limit)
}
