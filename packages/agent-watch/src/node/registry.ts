import { basename } from 'node:path'
import type { NotchSession, SessionState } from '../types.js'
import type { AgentEvent, WatchedAgent } from './adapters/types.js'

export const ENDED_LINGER_MS = 30_000
export const SILENT_DROP_MS = 6 * 3600_000
/** OpenCode and agy never report a session end, so an idle row goes after this long unused. */
export const IDLE_DROP_MS = 30 * 60_000

interface Entry {
  agent: WatchedAgent
  sessionId: string
  cwd?: string
  term?: string
  viaServer?: boolean
  model?: string
  state: SessionState
  startedAt: number
  updatedAt: number
  /** Registry-clock time of the last sign of life (drives the silent drop). */
  lastSeen: number
  endedAt?: number
  requests: Set<string>
}

/**
 * The user's own agent sessions as the notch lists them, built from adapter events.
 * Pending requests are tracked by id only — the renderer attaches the cards.
 */
/** Claude Code's placeholder model name for turns it generates itself; never shown. */
const SYNTHETIC_MODEL = '<synthetic>'

export class SessionRegistry {
  private sessions = new Map<string, Entry>()
  private requestOwner = new Map<string, string>()
  private listeners = new Set<() => void>()
  private readonly home: string

  constructor(home: string, private now: () => number = Date.now) {
    this.home = home.length > 1 ? home.replace(/\/+$/, '') : home
  }

  apply(agent: WatchedAgent, e: AgentEvent): void {
    if (e.kind === 'resolved') return
    this.mutate(() => {
      const key = `${agent}:${e.sessionId}`
      let s = this.sessions.get(key)
      if (!s) {
        s = { agent, sessionId: e.sessionId, state: 'working', startedAt: e.at, updatedAt: e.at, lastSeen: this.now(), requests: new Set() }
        this.sessions.set(key, s)
      }
      s.lastSeen = this.now()
      const endedAt = s.endedAt
      s.endedAt = undefined
      s.updatedAt = e.at
      if (e.cwd) s.cwd = e.cwd
      if (e.term !== undefined) s.term = e.term
      if (e.kind === 'session') {
        if (e.model && e.model !== SYNTHETIC_MODEL) s.model = e.model
        if (e.state === 'ended') {
          s.state = 'done'
          s.endedAt = endedAt ?? this.now() // repeated 'ended' does not extend the linger
          // The agent has exited: its requests can no longer be answered.
          for (const id of s.requests) this.requestOwner.delete(id)
          s.requests.clear()
        } else s.state = e.state
      }
    })
  }

  /** Sticky: the session was seen on the user's OpenCode v2 service (sends go through its API). */
  markViaServer(agent: WatchedAgent, sessionId: string): void {
    this.mutate(() => {
      const s = this.sessions.get(`${agent}:${sessionId}`)
      if (s) s.viaServer = true
    })
  }

  setInfo(agent: WatchedAgent, sessionId: string, info: { model?: string; updatedAt?: number }): void {
    this.mutate(() => {
      const s = this.sessions.get(`${agent}:${sessionId}`)
      if (!s) return
      if (info.model && info.model !== SYNTHETIC_MODEL) s.model = info.model
      if (info.updatedAt !== undefined) s.updatedAt = info.updatedAt
    })
  }

  addRequest(agent: WatchedAgent, sessionId: string, requestId: string): void {
    this.mutate(() => {
      const key = `${agent}:${sessionId}`
      const s = this.sessions.get(key)
      if (!s) return
      s.lastSeen = this.now()
      s.requests.add(requestId)
      this.requestOwner.set(requestId, key)
    })
  }

  removeRequest(requestId: string): void {
    this.mutate(() => {
      const key = this.requestOwner.get(requestId)
      if (key === undefined) return
      this.requestOwner.delete(requestId)
      const s = this.sessions.get(key)
      if (!s) return
      s.requests.delete(requestId)
      s.lastSeen = this.now()
    })
  }

  /** Every row of one agent goes (its watch was turned off), with the requests it held. */
  dropAgent(agent: WatchedAgent): void {
    this.mutate(() => {
      for (const [key, s] of this.sessions) {
        if (s.agent !== agent) continue
        for (const id of s.requests) this.requestOwner.delete(id)
        this.sessions.delete(key)
      }
    })
  }

  list(): NotchSession[] {
    return [...this.sessions].map(([id, s]) => ({
      id,
      agent: s.agent,
      source: 'user' as const,
      name: s.cwd ? basename(s.cwd) || s.cwd : s.agent,
      folder: s.cwd ? this.tildify(s.cwd) : undefined,
      where: s.term ? 'iTerm' : 'Terminal',
      state: s.requests.size > 0 ? 'asks' : s.state,
      model: s.model,
      pending: [],
      sessionId: s.sessionId,
      ...(s.cwd ? { cwd: s.cwd } : {}),
      // A server row's route is the server; the server process's env must not name a tab.
      ...(s.term && !s.viaServer ? { term: s.term } : {}),
      ...(s.viaServer ? { viaServer: true } : {}),
      startedAt: s.startedAt,
      updatedAt: s.updatedAt,
    }))
  }

  onChange(cb: () => void): () => void {
    this.listeners.add(cb)
    return () => { this.listeners.delete(cb) }
  }

  prune(): void {
    const now = this.now()
    let removed = false
    for (const [key, s] of this.sessions) {
      const silent = now - s.lastSeen
      const idleDrop = s.agent !== 'claude' && s.state === 'idle' && silent >= IDLE_DROP_MS
      const gone = (s.endedAt !== undefined && now - s.endedAt >= ENDED_LINGER_MS) || (s.requests.size === 0 && (idleDrop || silent >= SILENT_DROP_MS))
      if (!gone) continue
      for (const id of s.requests) this.requestOwner.delete(id)
      this.sessions.delete(key)
      removed = true
    }
    if (removed) this.emit()
  }

  private tildify(cwd: string): string {
    const h = this.home
    if (h && (cwd === h || cwd.startsWith(h + '/'))) return '~' + cwd.slice(h.length)
    return cwd
  }

  /** Run a mutation; notify only if the visible list actually changed. */
  private mutate(fn: () => void): void {
    const before = JSON.stringify(this.list())
    fn()
    if (JSON.stringify(this.list()) !== before) this.emit()
  }

  private emit(): void {
    for (const cb of [...this.listeners]) cb()
  }
}
