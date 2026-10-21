// DaemonAgentWatch: the daemon's half of the notch's agent watching. It owns one WatchEngine
// (Claude Code / agy hooks, the OpenCode plugin, all over the hook socket) and also feeds it the
// sessions users attach to Yuri's shared OpenCode server, which never touch that socket. Approvals
// ride the existing permission_* channel under `aw-` ids; questions use agent_question*.
import path from 'node:path'
import { homedir } from 'node:os'
import Database from 'better-sqlite3'
import {
  AgentNotchBusy,
  WatchEngine,
  createOpencodeAdapter,
  loadNotchSettings,
  watchNotchSettings,
  type AgentAdapter,
  type AgentEvent,
  type Decision,
  type InstallPlan,
  type ResolvedHow,
  type WatchedAgent,
  type WatchedRequest,
  type WatchOptions,
} from '@yuri/agent-watch/node'
import { isWatchedAgent, type NotchSession, type NotchSettings } from '@yuri/agent-watch'
import type { activityLog } from '../activity-log'
import type { PermissionReply, PermissionRequest } from '../brain/permissions'

export type WatchedPermissionRequest = PermissionRequest & { who: string; watched: true }
export type WatchedQuestionMessage = WatchedRequest & { who: string }
export type WatchStatus = Awaited<ReturnType<WatchEngine['status']>>

const WHO: Record<WatchedAgent, string> = { claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity', hermes: 'Hermes' }

/** The agent an `agent_watch_install|remove|plan` message names, or null (unknown agents are ignored). */
export function watchMessageAgent(payload: unknown): WatchedAgent | null {
  const p = payload as { type?: unknown; agent?: unknown } | null
  if (!p || (p.type !== 'agent_watch_install' && p.type !== 'agent_watch_remove' && p.type !== 'agent_watch_plan')) return null
  return isWatchedAgent(p.agent) ? p.agent : null
}

export function isWatchedId(id: string): boolean {
  return id.startsWith('aw-')
}

export function watchedToPermissionRequest(r: WatchedRequest): WatchedPermissionRequest {
  const text = r.detail ?? r.title
  return {
    id: r.id,
    sessionId: r.sessionId,
    directory: r.cwd ?? '',
    kind: 'agent',
    patterns: [text],
    always: r.canAlways ? [text] : [],
    ...(r.detail !== undefined ? { target: r.detail } : {}),
    action: `wants to use ${r.title}`,
    askedAt: r.askedAt,
    who: WHO[r.agent],
    watched: true,
  }
}

export function watchedToQuestionMessage(r: WatchedRequest): WatchedQuestionMessage {
  return { ...r, who: WHO[r.agent] }
}

/** The slice of the opencode brain this needs (the real one is a singleton; tests inject a fake). */
export interface ForeignBrain {
  onForeignPermission: ((req: PermissionRequest) => void) | null
  onForeignEvent: ((e: { type: string; sessionId: string; directory: string; properties: unknown }) => void) | null
  replyForeignPermission(req: { id: string; sessionId: string; directory: string }, reply: PermissionReply): Promise<boolean>
  replyForeignQuestion(req: { id: string; sessionId: string; directory: string }, answers: string[][]): Promise<boolean>
  isOwnSession(id: string): boolean
}

export interface SessionDb { prepare(sql: string): { get(...args: unknown[]): unknown; all(...args: unknown[]): unknown[] }; close?(): void }

/** A real read-only opener; null when the file is missing or unreadable (opencode never ran). */
export function openReadonlyDb(p: string): SessionDb | null {
  try {
    return new Database(p, { readonly: true, fileMustExist: true }) as unknown as SessionDb
  } catch {
    return null
  }
}

export interface DaemonAgentWatchDeps {
  broadcast(m: Record<string, unknown>): void
  record: typeof activityLog.record
  update: typeof activityLog.update
  openDb(path: string): unknown
  settingsPath?: string
  home?: string
  socketPath?: string
  brain?: ForeignBrain
  /** Wait before a missing session row is looked up once more (default 300 ms). */
  retryDelayMs?: number
  /** While the hook socket is held by another app, how often to try the bind again (default 30 s). */
  bindRetryMs?: number
  /** Agent detection (`<agent> --version`); tests pass a fake so no real CLI runs. */
  run?: WatchOptions['run']
}

const SESSIONS_DEBOUNCE_MS = 150
const MAX_PARENT_CACHE = 500
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export class DaemonAgentWatch {
  private readonly engine: WatchEngine
  private readonly home: string
  private readonly brain: ForeignBrain | null
  private readonly opencode: AgentAdapter
  private settings: NotchSettings | null = null
  private running = false
  private bound = false
  private bindTimer: ReturnType<typeof setInterval> | null = null
  private stopWatching: (() => void) | null = null
  private chain: Promise<void> = Promise.resolve()
  private sessionsTimer: ReturnType<typeof setTimeout> | null = null
  private readonly errorCauses = new Set<string>()
  private readonly dbs = new Map<string, SessionDb | null>()
  private readonly parents = new Map<string, string | null>()
  /** Requests an answer was sent for: an `expired` after that means the agent never got it. */
  private readonly answered = new Set<string>()
  private readonly unsubs: Array<() => void> = []
  private ownForeign: { perm: (req: PermissionRequest) => void; ev: (e: { type: string; sessionId: string; directory: string; properties: unknown }) => void } | null = null

  constructor(private readonly deps: DaemonAgentWatchDeps) {
    this.home = deps.home ?? homedir()
    this.brain = deps.brain ?? null
    this.engine = new WatchEngine({
      home: this.home,
      ...(deps.socketPath ? { socketPath: deps.socketPath } : {}),
      openDb: (p) => this.db(p),
      ...(deps.run ? { run: deps.run } : {}),
    })
    this.opencode = createOpencodeAdapter({ home: this.home, ...(deps.run ? { run: deps.run } : {}) })
    this.unsubs.push(
      this.engine.on('request', (r) => this.onRequest(r)),
      this.engine.on('resolved', (id, how) => this.onResolved(id, how)),
      this.engine.on('sessions', () => this.scheduleSessions()),
    )
  }

  // ---- lifecycle ----

  async start(): Promise<void> {
    // Before the thinker warms (index.ts), so the first foreign events are not lost.
    this.attachBrain()
    try {
      const s = loadNotchSettings(this.deps.settingsPath)
      await this.queue(s)
      this.stopWatching = watchNotchSettings((next) => { void this.queue(next) }, this.deps.settingsPath)
    } catch (err) {
      this.fail('start', err)
    }
  }

  async stop(): Promise<void> {
    this.stopWatching?.()
    this.stopWatching = null
    this.detachBrain()
    await this.chain.catch(() => {})
    await this.halt()
    if (this.sessionsTimer) clearTimeout(this.sessionsTimer)
    this.sessionsTimer = null
    for (const u of this.unsubs.splice(0)) u()
    for (const db of this.dbs.values()) { try { db?.close?.() } catch { /* already closed */ } }
    this.dbs.clear()
  }

  private queue(next: NotchSettings): Promise<void> {
    this.chain = this.chain.then(() => this.apply(next)).catch((err) => this.fail('apply', err))
    return this.chain
  }

  private async apply(next: NotchSettings): Promise<void> {
    this.settings = next
    const want = next.enabled && (next.watch.claude || next.watch.opencode || next.watch.antigravity || next.watch.hermes)
    if (!want) {
      if (this.running) await this.halt()
      return
    }
    if (this.running) {
      this.engine.update(next)
      return
    }
    this.running = true
    try {
      await this.engine.start(next)
      this.bound = true
      this.errorCauses.clear()
    } catch (err) {
      // The engine keeps its settings, so the foreign (shared-server) path still works
      // without a socket; only the hook-based agents are unavailable.
      this.fail(err instanceof AgentNotchBusy ? 'busy' : 'start', err)
      this.scheduleBindRetry()
    }
  }

  /** The other app may let go of the socket later; keep trying without repeating the error record. */
  private scheduleBindRetry(): void {
    if (this.bindTimer) return
    this.bindTimer = setInterval(() => { void this.queueRetry() }, this.deps.bindRetryMs ?? 30_000)
    this.bindTimer.unref?.()
  }

  private clearBindRetry(): void {
    if (this.bindTimer) clearInterval(this.bindTimer)
    this.bindTimer = null
  }

  private queueRetry(): Promise<void> {
    this.chain = this.chain.then(async () => {
      const s = this.settings
      if (!this.running || this.bound || !s) { this.clearBindRetry(); return }
      try {
        await this.engine.start(s)
        this.bound = true
        this.errorCauses.clear()
        this.clearBindRetry()
      } catch (err) {
        this.fail(err instanceof AgentNotchBusy ? 'busy' : 'start', err)
      }
    }).catch(() => {})
    return this.chain
  }

  private async halt(): Promise<void> {
    if (!this.running) return
    this.running = false
    this.bound = false
    this.clearBindRetry()
    this.errorCauses.clear()
    // engine.stop() emits the expired resolutions; onResolved still needs `answered` for them.
    try { await this.engine.stop() } catch (err) { this.fail('stop', err) }
    this.answered.clear()
    this.deps.broadcast({ type: 'agent_sessions_state', sessions: [] })
  }

  /** One activity record per cause, never a throw; a settings tick does not repeat it. */
  private fail(cause: string, err: unknown): void {
    if (this.errorCauses.has(cause)) return
    this.errorCauses.add(cause)
    const detail = err instanceof AgentNotchBusy
      ? 'Another app is already watching your agents.'
      : err instanceof Error ? err.message : String(err)
    try {
      this.deps.record({ kind: 'error', status: 'failed', title: 'agent watch · unavailable', detail })
    } catch { /* logging must not throw */ }
  }

  // ---- UI-facing operations ----

  reply(id: string, reply: PermissionReply): boolean {
    this.answered.add(id)
    const ok = this.engine.answer(id, { reply })
    if (!ok) this.answered.delete(id)
    return ok
  }

  answerQuestion(id: string, answers: Record<string, string>): boolean {
    this.answered.add(id)
    const ok = this.engine.answer(id, { answers })
    if (!ok) this.answered.delete(id)
    return ok
  }

  release(id: string): boolean {
    return this.engine.answer(id, { release: true })
  }

  plan(agent: WatchedAgent): InstallPlan { return this.engine.plan(agent) }

  install(agent: WatchedAgent): void { this.change('install', agent, () => this.engine.install(agent)) }
  remove(agent: WatchedAgent): void { this.change('remove', agent, () => this.engine.remove(agent)) }

  private change(what: string, agent: WatchedAgent, fn: () => void): void {
    try { fn() } catch (err) {
      try {
        this.deps.record({ kind: 'error', status: 'failed', title: 'agent watch · unavailable', detail: `Could not ${what} the ${WHO[agent]} hook: ${err instanceof Error ? err.message : String(err)}` })
      } catch { /* logging must not throw */ }
    }
  }

  /** The synchronous part of a snapshot (the join message list is built synchronously). */
  current(): { sessions: NotchSession[]; requests: WatchedPermissionRequest[]; questions: WatchedQuestionMessage[] } {
    const pending = this.running ? this.engine.pending() : []
    return {
      sessions: this.running ? this.engine.sessions() : [],
      requests: pending.filter((r) => r.kind === 'approval').map(watchedToPermissionRequest),
      questions: pending.filter((r) => r.kind === 'question').map(watchedToQuestionMessage),
    }
  }

  async snapshot(): Promise<{ sessions: NotchSession[]; requests: WatchedPermissionRequest[]; questions: WatchedQuestionMessage[]; status: WatchStatus }> {
    return { ...this.current(), status: await this.engine.status() }
  }

  /** The notch settings last read from notch.json (null before the first read). */
  currentSettings(): NotchSettings | null { return this.settings }

  status(): Promise<WatchStatus> { return this.engine.status() }

  /** Newest pending request; `kind` narrows it (voice approval only ever wants approvals). */
  newestPending(kind?: WatchedRequest['kind']): WatchedRequest | null {
    const p = this.engine.pending().filter((r) => !kind || r.kind === kind)
    return p.length ? p.reduce((a, b) => (b.askedAt >= a.askedAt ? b : a)) : null
  }

  // ---- engine events ----

  private onRequest(r: WatchedRequest): void {
    const who = WHO[r.agent]
    if (r.kind === 'approval') this.deps.broadcast({ type: 'permission_request', request: watchedToPermissionRequest(r) })
    else {
      this.questionIds.add(r.id)
      this.deps.broadcast({ type: 'agent_question', request: watchedToQuestionMessage(r) })
    }
    this.deps.record({
      kind: 'system', status: 'running', title: 'approval needed', refId: `perm-${r.id}`,
      detail: `${who} ${r.kind === 'approval' ? `wants to use ${r.title}` : 'asks a question'}${r.detail ? `: ${r.detail.slice(0, 120)}` : ''}`,
      debug: { facts: { agent: r.agent, request: r.id, session: r.sessionId, directory: r.cwd ?? '' } },
    })
  }

  private onResolved(id: string, how: ResolvedHow): void {
    const wasQuestion = this.questionIds.delete(id)
    if (wasQuestion) this.deps.broadcast({ type: 'agent_question_resolved', id })
    else this.deps.broadcast({ type: 'permission_resolved', id, reply: how })
    const sent = this.answered.delete(id)
    const failed = how === 'reject' || (how === 'expired' && sent)
    this.deps.update(`perm-${id}`, {
      status: failed ? 'failed' : how === 'expired' ? 'info' : 'ok',
      detail: how === 'reject' ? 'Denied'
        : how === 'always' ? 'Allowed (always, for this pattern)'
        : how === 'once' ? 'Allowed once'
        : how === 'answered' ? 'Answered'
        : sent ? 'Could not send the answer' : 'No longer waiting',
    })
  }

  private readonly questionIds = new Set<string>()

  private scheduleSessions(): void {
    if (this.sessionsTimer) return
    this.sessionsTimer = setTimeout(() => {
      this.sessionsTimer = null
      if (this.running) this.deps.broadcast({ type: 'agent_sessions_state', sessions: this.engine.sessions() })
    }, SESSIONS_DEBOUNCE_MS)
    this.sessionsTimer.unref?.()
  }

  // ---- sessions attached to Yuri's shared OpenCode server ----

  private attachBrain(): void {
    const b = this.brain
    if (!b) return
    const perm = (req: PermissionRequest) => this.foreignPermission(req)
    const ev = (e: { type: string; sessionId: string; directory: string; properties: unknown }) => this.foreignEvent(e)
    b.onForeignPermission = perm
    b.onForeignEvent = ev
    this.ownForeign = { perm, ev }
  }

  private detachBrain(): void {
    const b = this.brain
    if (!b || !this.ownForeign) return
    if (b.onForeignPermission === this.ownForeign.perm) b.onForeignPermission = null
    if (b.onForeignEvent === this.ownForeign.ev) b.onForeignEvent = null
    this.ownForeign = null
  }

  /** Foreign surfacing: the watch flag is the consent; the plugin's install status is irrelevant. */
  private foreignOn(): boolean {
    const s = this.settings
    return this.running && !!s && s.enabled && s.watch.opencode
  }

  private foreignPermission(req: PermissionRequest): void {
    try {
      if (!this.foreignOn()) return
      void this.surfacePermission(req).catch((err) => console.error('[YURI:agent-watch] foreign permission failed:', err))
    } catch (err) {
      console.error('[YURI:agent-watch] foreign permission failed:', err)
    }
  }

  private async surfacePermission(req: PermissionRequest): Promise<void> {
    {
      if (await this.isOwnChildRetry(req.sessionId) || !this.foreignOn()) return
      const detail = req.patterns.join(' ') || req.target
      const ev: AgentEvent = {
        kind: 'approval', sessionId: req.sessionId, ...(req.directory ? { cwd: req.directory } : {}),
        at: req.askedAt, title: req.kind, ...(detail ? { detail } : {}),
        canAnswer: true, canAlways: req.always.length > 0, nativeId: req.id, raw: req,
      }
      const brain = this.brain!
      const target = { id: req.id, sessionId: req.sessionId, directory: req.directory }
      this.engine.external('opencode', ev, async (d: Decision) => ('reply' in d ? brain.replyForeignPermission(target, d.reply) : false))
    }
  }

  private foreignEvent(e: { type: string; sessionId: string; directory: string; properties: unknown }): void {
    try {
      if (!this.foreignOn()) return
      const events = this.parseOpencode({ type: e.type, directory: e.directory, properties: e.properties })
      const brain = this.brain!
      for (const ev of events) {
        if (ev.kind === 'question' && ev.nativeId) {
          const target = { id: ev.nativeId, sessionId: ev.sessionId, directory: e.directory }
          const questions = ev.questions
          void this.isOwnChildRetry(ev.sessionId).then((own) => {
            if (own || !this.foreignOn()) return
            this.engine.external('opencode', ev, async (d: Decision) => {
              if (!('answers' in d)) return false
              const ordered = questions.map((q) => (d.answers[q.question] !== undefined ? [d.answers[q.question]] : []))
              return ordered.some((a) => a.length > 0) ? brain.replyForeignQuestion(target, ordered) : false
            })
          }).catch((err) => console.error('[YURI:agent-watch] foreign question failed:', err))
          continue
        }
        if (ev.kind !== 'resolved' && this.isOwnChild(ev.sessionId)) continue
        if (ev.kind === 'approval') {
          // Permissions arrive through onForeignPermission, never this path.
          continue
        } else {
          this.engine.external('opencode', ev, async () => false)
        }
      }
    } catch (err) {
      console.error('[YURI:agent-watch] foreign event failed:', err)
    }
  }

  /** The adapter's own parser, so shared-server events map exactly as the plugin's do. */
  private parseOpencode(body: unknown): AgentEvent[] {
    return this.opencode.parse({ agent: 'opencode', wait: 0, body })
  }

  // ---- H8: Yuri's sub-agent sessions are hers, whatever the stream says ----

  private db(p: string): SessionDb | null {
    if (this.dbs.has(p) && this.dbs.get(p)) return this.dbs.get(p)!
    const db = this.deps.openDb(p) as SessionDb | null
    if (db) this.dbs.set(p, db)
    return db ?? null
  }

  /** undefined = no row (yet) or no DB; null = a root session. */
  private parentOf(sessionId: string): string | null | undefined {
    if (this.parents.has(sessionId)) return this.parents.get(sessionId) ?? null
    try {
      const db = this.db(path.join(this.home, '.local', 'share', 'opencode', 'opencode.db'))
      const row = db?.prepare('SELECT parent_id FROM session WHERE id = ?').get(sessionId)
      if (!isObj(row)) return undefined // not flushed yet / no DB: not cached, asked again next time
      const parent = typeof row.parent_id === 'string' && row.parent_id ? row.parent_id : null
      if (this.parents.size >= MAX_PARENT_CACHE) this.parents.clear()
      this.parents.set(sessionId, parent)
      return parent
    } catch {
      return undefined
    }
  }

  /** A fresh child's row may not be flushed when its first prompt arrives: look once more shortly. */
  private async isOwnChildRetry(sessionId: string): Promise<boolean> {
    if (this.isOwnChild(sessionId)) return true
    if (!this.brain || this.parentOf(sessionId) !== undefined) return false
    await new Promise((r) => setTimeout(r, this.deps.retryDelayMs ?? 300))
    return this.isOwnChild(sessionId)
  }

  private isOwnChild(sessionId: string): boolean {
    const brain = this.brain
    if (!brain) return false
    if (brain.isOwnSession(sessionId)) return true
    let id = sessionId
    for (let depth = 0; depth < 5; depth++) {
      const parent = this.parentOf(id)
      if (!parent) return false
      if (brain.isOwnSession(parent)) {
        console.debug(`[YURI:agent-watch] dropping foreign session ${sessionId}: child of Yuri's ${parent}`)
        return true
      }
      id = parent
    }
    return false
  }
}

