// WatchEngine: the hook server, the three adapters and the session registry, plus the pending
// `aw-` requests. Handler paths never throw: a broken payload or adapter means "print nothing"
// and the agent asks in its terminal.
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { WATCHED_AGENTS, type NotchSession } from '../types.js'
import type { NotchSettings } from '../settings.js'
import { createAntigravityAdapter } from './adapters/antigravity.js'
import { createClaudeAdapter } from './adapters/claude.js'
import { createHermesAdapter } from './adapters/hermes.js'
import { createOpencodeAdapter } from './adapters/opencode.js'
import type { AgentAdapter, AgentEvent, AgentQuestion, Decision, InstallState, WatchedAgent } from './adapters/types.js'
import { startHookServer, type HookCall, type HookServer } from './hook-server.js'
import type { InstallPlan } from './json-hooks.js'
import { refreshBridge } from './bridge.js'
import { hookSocketPath } from './paths.js'
import { SessionRegistry } from './registry.js'

export interface WatchOptions {
  home?: string
  socketPath?: string
  adapters?: Partial<Record<WatchedAgent, AgentAdapter>>
  /** Passed to the default antigravity and hermes adapters (their DB readers). */
  openDb?: (path: string) => unknown
  /** Runs `<agent> --version` for detection in the default adapters; tests pass a fake. */
  run?: (cmd: string, args: string[], timeoutMs: number) => Promise<{ stdout: string; code: number | null }>
  now?: () => number
  /** Cap on an external (OpenCode service) answer call; default 30 s. */
  externalAnswerMs?: number
}

export interface WatchedRequest {
  id: string
  agent: WatchedAgent
  sessionId: string
  cwd?: string
  kind: 'approval' | 'question'
  title: string
  detail?: string
  canAnswer: boolean
  canAlways: boolean
  questions?: AgentQuestion[]
  askedAt: number
}
export type ResolvedHow = 'once' | 'always' | 'reject' | 'answered' | 'expired'

type AgentStatus = {
  installed: InstallState
  detected: boolean
  version?: string
  /** One line for the agent's settings row (OpenCode: why the watch is down or degraded). */
  note?: string
  /** OpenCode: our v1 plugin file is still on disk ("Remove old plugin" is offered). */
  oldPlugin?: boolean
}
type RequestEvent = Extract<AgentEvent, { kind: 'approval' | 'question' }>

interface Pending {
  req: WatchedRequest
  event: RequestEvent
  adapter: AgentAdapter
  nativeId?: string
  /** Set once an answer is on its way (external answers resolve asynchronously). */
  answering: boolean
  done: boolean
  /** Ends the held call (held requests only). */
  finish?: (value: unknown | null) => void
  external?: (d: Decision) => Promise<boolean>
  timer?: ReturnType<typeof setTimeout>
  cleanup?: () => void
}

const AGENTS: WatchedAgent[] = [...WATCHED_AGENTS]
const INFO_THROTTLE_MS = 5000
const PRUNE_MS = 30_000
const AGY_MAX_HOLD_S = 140

export class WatchEngine {
  private readonly home: string
  private readonly now: () => number
  private readonly adapters: Record<WatchedAgent, AgentAdapter>
  private readonly registry: SessionRegistry
  private settings: NotchSettings | null = null
  private stopping = false
  private server: HookServer | null = null
  private prune: ReturnType<typeof setInterval> | null = null
  private unsub: (() => void) | null = null
  private readonly pendings = new Map<string, Pending>()
  private readonly infoAt = new Map<string, number>()
  private readonly listeners = {
    request: new Set<(r: WatchedRequest) => void>(),
    resolved: new Set<(id: string, how: ResolvedHow) => void>(),
    sessions: new Set<() => void>(),
  }

  constructor(private readonly opts: WatchOptions = {}) {
    this.home = opts.home ?? homedir()
    this.now = opts.now ?? Date.now
    const openDb = opts.openDb as ((p: string) => never) | undefined
    const run = opts.run ? { run: opts.run } : {}
    this.adapters = {
      claude: opts.adapters?.claude ?? createClaudeAdapter({ home: this.home, ...run }),
      antigravity: opts.adapters?.antigravity ?? createAntigravityAdapter({ home: this.home, ...run, ...(openDb ? { openDb } : {}) }),
      opencode: opts.adapters?.opencode ?? createOpencodeAdapter({ home: this.home, ...run }),
      hermes: opts.adapters?.hermes ?? createHermesAdapter({ home: this.home, ...run, ...(openDb ? { openDb } : {}) }),
    }
    this.registry = new SessionRegistry(this.home, this.now)
  }

  async start(settings: NotchSettings): Promise<void> {
    this.settings = settings
    this.stopping = false
    try {
      refreshBridge(this.home) // installs from before a bridge change keep the old script otherwise
    } catch {
      /* a read-only home must not stop the watch */
    }
    this.server = await startHookServer(this.opts.socketPath ?? hookSocketPath(this.home), (call, signal) => this.handle(call, signal))
    this.unsub = this.registry.onChange(() => this.emit('sessions'))
    this.prune = setInterval(() => this.registry.prune(), PRUNE_MS)
    this.prune.unref?.()
  }

  update(settings: NotchSettings): void {
    this.settings = settings
    for (const p of [...this.pendings.values()]) {
      if (!settings.watch[p.req.agent]) this.resolve(p, 'expired', null)
    }
  }

  /** One agent is no longer watched: its requests expire and its rows are dropped. */
  forget(agent: WatchedAgent): void {
    for (const p of [...this.pendings.values()]) {
      if (p.req.agent === agent) this.resolve(p, 'expired', null)
    }
    this.registry.dropAgent(agent)
  }

  async stop(): Promise<void> {
    this.stopping = true
    for (const p of [...this.pendings.values()]) this.resolve(p, 'expired', null)
    if (this.prune) clearInterval(this.prune)
    this.prune = null
    this.unsub?.()
    this.unsub = null
    const s = this.server
    this.server = null
    // Let the empty responses of the ended held calls flush before the connections are closed.
    await new Promise((r) => setTimeout(r, 20))
    await s?.close()
  }

  sessions(): NotchSession[] {
    return this.registry.list()
  }

  pending(): WatchedRequest[] {
    return [...this.pendings.values()].map((p) => p.req)
  }

  // Inherent: an answer accepted after the client disconnected but before the server noticed
  // (res 'close') reports 'resolved' although nothing was delivered.
  answer(id: string, d: Decision): boolean {
    const p = this.pendings.get(id)
    if (!p || p.done || p.answering) return false
    if ('release' in d) {
      this.resolve(p, 'expired', null)
      return true
    }
    const isQuestion = p.req.kind === 'question'
    if (isQuestion !== ('answers' in d)) return false
    let decision: Decision = d
    if ('reply' in d && d.reply === 'always' && !p.req.canAlways) decision = { reply: 'once' }
    const how: ResolvedHow = 'answers' in decision ? 'answered' : decision.reply
    if (p.external) {
      p.answering = true
      const call = p.external
      void (async () => {
        let ok = false
        let cap: ReturnType<typeof setTimeout> | undefined
        try {
          ok = await Promise.race([
            call(decision),
            new Promise<boolean>((r) => { cap = setTimeout(() => r(false), this.opts.externalAnswerMs ?? 30_000) }),
          ])
        } catch { ok = false }
        if (cap) clearTimeout(cap)
        // If the request was expired meanwhile (watch off, session end, native resolved) resolve()
        // is a no-op and 'expired' stands, although the upstream reply may still have landed.
        this.resolve(p, ok ? how : 'expired', null)
      })()
      return true
    }
    let value: unknown | null = null
    try { value = p.adapter.encode(p.event, decision) } catch { value = null }
    p.answering = true
    this.resolve(p, value === null || value === undefined ? 'expired' : how, value ?? null)
    return true
  }

  /** Events from outside the socket (the user's OpenCode sessions, read from their v2 service). */
  external(agent: 'opencode', e: AgentEvent, answer: (d: Decision) => Promise<boolean>): void {
    try {
      if (this.stopping || !this.settings?.watch[agent]) return
      this.ingest(agent, e)
      if (e.kind !== 'resolved') this.registry.markViaServer(agent, e.sessionId)
      if (e.kind === 'approval' || e.kind === 'question') {
        this.createPending(agent, e, { external: answer })
      }
    } catch {
      /* never throws */
    }
  }

  plan(agent: WatchedAgent): InstallPlan { return this.adapters[agent].plan(this.home) }
  install(agent: WatchedAgent): void { this.adapters[agent].install(this.home) }
  remove(agent: WatchedAgent): void { this.adapters[agent].remove(this.home) }

  async status(): Promise<Record<WatchedAgent, AgentStatus>> {
    const out = {} as Record<WatchedAgent, AgentStatus>
    await Promise.all(AGENTS.map(async (agent) => {
      const a = this.adapters[agent]
      let det: { installed: boolean; version?: string } = { installed: false }
      try { det = await a.detect() } catch { /* not detected */ }
      let installed: AgentStatus['installed'] = 'not_installed'
      try { installed = a.status(this.home) } catch { /* unknown → not installed */ }
      out[agent] = { installed, detected: det.installed, ...(det.version ? { version: det.version } : {}) }
    }))
    return out
  }

  on(ev: 'request', cb: (r: WatchedRequest) => void): () => void
  on(ev: 'resolved', cb: (id: string, how: ResolvedHow) => void): () => void
  on(ev: 'sessions', cb: () => void): () => void
  on(ev: 'request' | 'resolved' | 'sessions', cb: never): () => void {
    const set = this.listeners[ev] as Set<unknown>
    set.add(cb)
    return () => { set.delete(cb) }
  }

  // ---- internals ----

  private emit(ev: 'request', r: WatchedRequest): void
  private emit(ev: 'resolved', id: string, how: ResolvedHow): void
  private emit(ev: 'sessions'): void
  private emit(ev: 'request' | 'resolved' | 'sessions', ...args: unknown[]): void {
    for (const cb of [...(this.listeners[ev] as Set<(...a: unknown[]) => void>)]) {
      try { cb(...args) } catch { /* a listener must not break the engine */ }
    }
  }

  /** Apply one event to the registry / pending set. */
  private ingest(agent: WatchedAgent, e: AgentEvent): void {
    if (e.kind === 'resolved') {
      for (const p of [...this.pendings.values()]) {
        // An external answer in flight settles the request itself (its own `replied` event can
        // arrive before the reply call returns), so only an unanswered request expires here.
        if (p.req.agent === agent && p.nativeId === e.nativeId && !(p.external && p.answering)) this.resolve(p, 'expired', null)
      }
      return
    }
    this.registry.apply(agent, e)
    if (e.kind === 'session' && e.state === 'ended') {
      for (const p of [...this.pendings.values()]) {
        if (p.req.agent === agent && p.req.sessionId === e.sessionId) this.resolve(p, 'expired', null)
      }
      this.infoAt.delete(`${agent}:${e.sessionId}`)
    }
  }

  private createPending(
    agent: WatchedAgent,
    e: RequestEvent,
    how: { external?: (d: Decision) => Promise<boolean> },
    prepare?: (p: Pending) => void,
  ): Pending {
    const adapter = this.adapters[agent]
    const req: WatchedRequest = {
      id: `aw-${randomUUID()}`,
      agent,
      sessionId: e.sessionId,
      ...(e.cwd ? { cwd: e.cwd } : {}),
      kind: e.kind,
      title: e.kind === 'approval' ? e.title : e.questions[0]?.question ?? 'Question',
      ...(e.kind === 'approval'
        ? { detail: e.detail, canAnswer: e.canAnswer, canAlways: e.canAlways }
        : { canAnswer: true, canAlways: false, questions: e.questions }),
      askedAt: this.now(),
    }
    if (req.detail === undefined) delete req.detail
    const p: Pending = { req, event: e, adapter, answering: false, done: false, external: how.external, ...(e.nativeId ? { nativeId: e.nativeId } : {}) }
    this.pendings.set(req.id, p)
    // apply() ran first, so the registry knows the session and shows it as asking.
    this.registry.addRequest(agent, e.sessionId, req.id)
    // The held call's finish/timer/abort hook must exist before listeners run: one may answer
    // synchronously from the 'request' callback.
    prepare?.(p)
    this.emit('request', req)
    return p
  }

  private resolve(p: Pending, how: ResolvedHow, value: unknown | null): void {
    if (p.done) return
    p.done = true
    if (p.timer) clearTimeout(p.timer)
    p.cleanup?.()
    this.pendings.delete(p.req.id)
    this.registry.removeRequest(p.req.id)
    this.emit('resolved', p.req.id, how)
    try { p.finish?.(value) } catch { /* the call already ended */ }
  }

  private refreshInfo(agent: WatchedAgent, sessionId: string, cwd: string | undefined, adapter: AgentAdapter): void {
    const key = `${agent}:${sessionId}`
    const t = this.now()
    const last = this.infoAt.get(key)
    if (last !== undefined && t - last < INFO_THROTTLE_MS) return
    this.infoAt.set(key, t)
    if (this.infoAt.size > 64) {
      // Bound the map: entries older than the throttle carry no information (agy has no end event).
      for (const [k, at] of this.infoAt) if (t - at >= INFO_THROTTLE_MS) this.infoAt.delete(k)
    }
    setImmediate(() => {
      try {
        const info = adapter.readSessionInfo(sessionId, cwd, this.home)
        if (info) this.registry.setInfo(agent, sessionId, info)
      } catch { /* best effort */ }
    })
  }

  private async handle(call: HookCall, signal: AbortSignal): Promise<unknown | null> {
    try {
      const agent = call.agent
      const settings = this.settings
      if (!settings || !settings.watch[agent]) return null
      if (this.stopping) return null
      const adapter = this.adapters[agent]
      let events: AgentEvent[]
      try { events = adapter.parse(call) } catch { return null }

      let ask: RequestEvent | null = null
      for (const e of events) {
        this.ingest(agent, e)
        if (!ask && (e.kind === 'approval' || e.kind === 'question') && (e.kind === 'question' || e.canAnswer)) ask = e
      }
      const first = events.find((e): e is Exclude<AgentEvent, { kind: 'resolved' }> => e.kind !== 'resolved')
      if (first) this.refreshInfo(agent, first.sessionId, first.cwd, adapter)
      if (signal.aborted) return null
      if (!ask) return adapter.autoResponse ? adapter.autoResponse(call) : null

      return await new Promise<unknown | null>((resolve) => {
        this.createPending(agent, ask, {}, (p) => {
          p.finish = resolve
          const expire = () => this.resolve(p, 'expired', null)
          if (agent === 'claude') p.timer = setTimeout(expire, Math.max(0, settings.holdSeconds) * 1000)
          // agy's hook times out at 150 s (bridge curl cap 145): give up first so its own prompt shows.
          else if (agent === 'antigravity') p.timer = setTimeout(expire, Math.min(Math.max(0, settings.holdSeconds), AGY_MAX_HOLD_S) * 1000)
          // OpenCode has no hold cap: the TUI shows in parallel; the server's wait clamp aborts us.
          signal.addEventListener('abort', expire, { once: true })
          p.cleanup = () => signal.removeEventListener('abort', expire)
          if (signal.aborted) expire()
        })
      })
    } catch {
      return null
    }
  }
}
