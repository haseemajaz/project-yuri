import fs from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { claudeProjectSlug } from './adapters/claude.js'
import type { WatchedAgent } from './adapters/types.js'

export interface TranscriptEntry {
  role: 'user' | 'assistant' | 'tool'
  text: string
  tool?: string
  diff?: { file: string; before?: string; after?: string }
  at?: number
}

/** The slice of a sqlite handle this reader needs (better-sqlite3 satisfies it). */
export interface TranscriptDb {
  prepare(sql: string): { all(...args: unknown[]): unknown[]; get(...args: unknown[]): unknown }
}

export interface ReadTranscriptOpts {
  cwd?: string
  home?: string
  limit?: number
  openDb?: (p: string) => unknown
  /** Bytes read from the end of a jsonl file (default 2 MB); mainly for tests. */
  tailBytes?: number
}

const DEFAULT_LIMIT = 200
/** Claude/agy logs run to tens of MB; the newest entries are all a session view needs. */
const TAIL_BYTES = 2 * 1024 * 1024
const MAX_TEXT = 4000

const clip = (s: string): string => (s.length > MAX_TEXT ? s.slice(0, MAX_TEXT) + '…' : s)
const clipOpt = (s: string | undefined): string | undefined => (s === undefined ? s : clip(s))
/** Session ids come from hook events / the renderer: never let one leave its folder. */
const SAFE_ID = /^[A-Za-z0-9._-]+$/
const safeId = (id: string): boolean => SAFE_ID.test(id) && id !== '.' && id !== '..'
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
const ms = (v: unknown): number | undefined => {
  if (typeof v === 'number') return v
  if (typeof v === 'string') {
    const t = Date.parse(v)
    return Number.isNaN(t) ? undefined : t
  }
  return undefined
}

/**
 * Parsed JSON lines from the last `window` bytes of a file; a cut first line is dropped.
 * A single line longer than the window therefore yields nothing.
 */
function tailLines(file: string, window = TAIL_BYTES): unknown[] {
  const fd = fs.openSync(file, 'r')
  let text: string
  let cut = false
  try {
    const size = fs.fstatSync(fd).size
    const len = Math.min(size, window)
    const buf = Buffer.alloc(len)
    fs.readSync(fd, buf, 0, len, size - len)
    text = buf.toString('utf8')
    cut = size > len
  } finally {
    fs.closeSync(fd)
  }
  const lines = text.split('\n')
  if (cut) lines.shift()
  const out: unknown[] = []
  for (const l of lines) {
    if (!l.trim()) continue
    try {
      out.push(JSON.parse(l))
    } catch {
      /* malformed line: skip */
    }
  }
  return out
}

/** One entry per tool call: a one-line summary, plus a diff for edits and writes. */
function toolEntry(name: string, input: Record<string, unknown>, at?: number): TranscriptEntry[] {
  const file = str(input.file_path) ?? str(input.filePath) ?? str(input.path) ?? str(input.Path)
  const lower = name.toLowerCase()
  const mk = (diff?: TranscriptEntry['diff']): TranscriptEntry => ({
    role: 'tool',
    tool: name,
    text: clip(file ?? str(input.command) ?? str(input.CommandLine) ?? str(input.pattern) ?? ''),
    ...(diff ? { diff } : {}),
    ...(at !== undefined ? { at } : {}),
  })
  if (file && Array.isArray(input.edits) && lower === 'multiedit') {
    return input.edits.flatMap((e) => {
      const ed = obj(e)
      return ed ? [mk({ file, before: clipOpt(str(ed.old_string)), after: clipOpt(str(ed.new_string)) })] : []
    })
  }
  if (file && (lower === 'edit' || lower === 'str_replace' || lower === 'patch')) {
    const before = clipOpt(str(input.old_string) ?? str(input.oldString))
    const after = clipOpt(str(input.new_string) ?? str(input.newString))
    return [mk({ file, ...(before !== undefined ? { before } : {}), ...(after !== undefined ? { after } : {}) })]
  }
  if (file && (lower === 'write' || lower === 'write_file')) {
    const after = clipOpt(str(input.content) ?? str(input.Content))
    return [mk({ file, ...(after !== undefined ? { after } : {}) })]
  }
  return [mk()]
}

function claudeEntries(file: string, window?: number): TranscriptEntry[] {
  const out: TranscriptEntry[] = []
  for (const raw of tailLines(file, window)) {
    const rec = obj(raw)
    const type = rec && str(rec.type)
    if (!rec || (type !== 'user' && type !== 'assistant')) continue
    const content = obj(rec.message)?.content
    const at = ms(rec.timestamp)
    const role = type
    const withAt = (e: TranscriptEntry): TranscriptEntry => (at !== undefined && e.at === undefined ? { ...e, at } : e)
    if (typeof content === 'string') {
      if (content.trim()) out.push(withAt({ role, text: clip(content) }))
      continue
    }
    if (!Array.isArray(content)) continue
    for (const b of content) {
      const blk = obj(b)
      if (!blk) continue
      if (blk.type === 'text' && str(blk.text)?.trim()) out.push(withAt({ role, text: clip(blk.text as string) }))
      else if (blk.type === 'tool_use' && str(blk.name)) {
        out.push(...toolEntry(blk.name as string, obj(blk.input) ?? {}, at))
      }
      // thinking, images and tool_result blocks are not part of the conversation view
    }
  }
  return out
}

/** agy's transcript.jsonl JSON-encodes string args ("\"x\""); transcript_full.jsonl does not. */
function unquote(v: unknown): unknown {
  if (typeof v !== 'string' || !v.startsWith('"')) return v
  try {
    return JSON.parse(v)
  } catch {
    return v
  }
}

function agyEntries(file: string, window?: number): TranscriptEntry[] {
  const out: TranscriptEntry[] = []
  for (const raw of tailLines(file, window)) {
    const rec = obj(raw)
    if (!rec) continue
    const at = ms(rec.created_at)
    const stamp = at !== undefined ? { at } : {}
    const content = str(rec.content)
    if (rec.type === 'USER_INPUT') {
      const m = content?.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/)
      const text = (m ? m[1] : content ?? '').trim()
      if (text) out.push({ role: 'user', text: clip(text), ...stamp })
    } else if (rec.type === 'PLANNER_RESPONSE') {
      if (content?.trim()) out.push({ role: 'assistant', text: clip(content), ...stamp })
      if (Array.isArray(rec.tool_calls)) {
        for (const c of rec.tool_calls) {
          const call = obj(c)
          const name = call && str(call.name)
          if (!call || !name) continue
          const args = Object.fromEntries(Object.entries(obj(call.args) ?? {}).map(([k, v]) => [k, unquote(v)]))
          out.push(...toolEntry(name, args, at))
        }
      }
    }
  }
  return out
}

function opencodeEntries(home: string, sessionId: string, limit: number, openDb?: (p: string) => unknown): TranscriptEntry[] {
  const file = path.join(home, '.local', 'share', 'opencode', 'opencode.db')
  if (!openDb || !fs.existsSync(file)) return []
  const db = openDb(file) as TranscriptDb | null
  if (!db) return []
  const msgs = db.prepare('SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created, id').all(sessionId)
  const role = new Map<string, string>()
  for (const m of msgs) {
    const r = obj(m)
    const data = r && safeJson(r.data)
    const who = data && str(data.role)
    if (r && who && typeof r.id === 'string') role.set(r.id, who)
  }
  // Newest parts only (a part is at most one entry, tool parts may fan out, hence the factor), then back to oldest first.
  const parts = db
    .prepare('SELECT id, message_id, time_created, data FROM part WHERE session_id = ? ORDER BY time_created DESC, id DESC LIMIT ?')
    .all(sessionId, limit * 3)
    .reverse()
  const out: TranscriptEntry[] = []
  for (const p of parts) {
    const r = obj(p)
    const data = r && safeJson(r.data)
    if (!r || !data) continue
    const at = ms(r.time_created)
    const who = typeof r.message_id === 'string' ? role.get(r.message_id) : undefined
    if (data.type === 'text' && str(data.text)?.trim() && (who === 'user' || who === 'assistant')) {
      out.push({ role: who, text: clip(data.text as string), ...(at !== undefined ? { at } : {}) })
    } else if (data.type === 'tool' && str(data.tool)) {
      out.push(...toolEntry(data.tool as string, obj(obj(data.state)?.input) ?? {}, at))
    }
  }
  return out
}

/** Hermes keeps OpenAI-style tool calls: [{function: {name, arguments: '<json>'}}]. */
function hermesToolCalls(raw: unknown, at?: number): TranscriptEntry[] {
  if (typeof raw !== 'string' || !raw) return []
  let list: unknown
  try {
    list = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(list)) return []
  return list.flatMap((c) => {
    const call = obj(c)
    const fn = obj(call?.function) ?? call
    const name = fn && str(fn.name)
    if (!fn || !name) return []
    const args = typeof fn.arguments === 'string' ? safeJson(fn.arguments) : obj(fn.arguments)
    return toolEntry(name, args ?? {}, at)
  })
}

function hermesEntries(home: string, sessionId: string, limit: number, openDb?: (p: string) => unknown): TranscriptEntry[] {
  const file = path.join(home, '.hermes', 'state.db')
  if (!openDb || !fs.existsSync(file)) return []
  const db = openDb(file) as TranscriptDb | null
  if (!db) return []
  // Newest messages only (an assistant message may fan out into several tool entries, hence the factor), then oldest first.
  const rows = db
    .prepare('SELECT role, content, tool_calls, timestamp FROM messages WHERE session_id = ? AND active = 1 ORDER BY timestamp DESC, id DESC LIMIT ?')
    .all(sessionId, limit * 3)
    .reverse()
  const out: TranscriptEntry[] = []
  for (const r of rows) {
    const row = obj(r)
    if (!row) continue
    const secs = typeof row.timestamp === 'number' && Number.isFinite(row.timestamp) ? Math.round(row.timestamp * 1000) : undefined
    const at = secs
    const text = str(row.content)
    if ((row.role === 'user' || row.role === 'assistant') && text?.trim()) {
      out.push({ role: row.role, text: clip(text), ...(at !== undefined ? { at } : {}) })
    }
    if (row.role === 'assistant') out.push(...hermesToolCalls(row.tool_calls, at))
    // tool results and system messages are not part of the conversation view
  }
  return out
}

function safeJson(v: unknown): Record<string, unknown> | null {
  if (typeof v !== 'string') return null
  try {
    return obj(JSON.parse(v))
  } catch {
    return null
  }
}

/** The newest `limit` entries (default 200), oldest first. Never throws: [] on any problem. */
export function readTranscript(agent: WatchedAgent, sessionId: string, opts: ReadTranscriptOpts = {}): TranscriptEntry[] {
  try {
    const home = opts.home ?? homedir()
    const limit = Math.max(1, opts.limit ?? DEFAULT_LIMIT)
    let all: TranscriptEntry[] = []
    if (!safeId(sessionId)) return []
    if (agent === 'claude') {
      if (!opts.cwd) return []
      all = claudeEntries(path.join(home, '.claude', 'projects', claudeProjectSlug(opts.cwd), `${sessionId}.jsonl`), opts.tailBytes)
    } else if (agent === 'antigravity') {
      const logs = path.join(home, '.gemini', 'antigravity-cli', 'brain', sessionId, '.system_generated', 'logs')
      all = agyEntries(path.join(logs, 'transcript.jsonl'), opts.tailBytes)
    } else if (agent === 'hermes') {
      all = hermesEntries(home, sessionId, limit, opts.openDb)
    } else {
      all = opencodeEntries(home, sessionId, limit, opts.openDb)
    }
    return all.slice(-limit)
  } catch {
    return []
  }
}

/** The latest non-empty assistant message (for hand-off), or null. */
export function lastAssistantReply(entries: TranscriptEntry[]): string | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]
    if (e.role === 'assistant' && e.text.trim()) return e.text
  }
  return null
}
