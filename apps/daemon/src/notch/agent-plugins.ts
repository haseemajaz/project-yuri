// The daemon's wiring of "act on my own agent sessions" and "agents reach Yuri": ONE ActionBroker,
// ONE VoiceFloor and ONE AgentAskQueue behind the agent_* WebSocket messages, the three voice tools,
// the Reach Yuri install/remove lines and the agent_watch_status extras. server.ts only forwards
// messages here and calls start()/dispose(); every effect is injected so this is testable with fakes.
// Runs inside the Live session (no model call, CLAUDE.md §6) and is deliberately NOT reset in
// closeSession(): background agents and pending cards outlive the voice session.
import type { NotchSession, NotchSettings } from '@yuri/agent-watch'
import {
  agentCapabilities, listRecentSessions, readTranscript, type OpencodeHistory, type RecentSession, type AgentAdapter, type TranscriptEntry, type WatchedAgent, type createITerm,
} from '@yuri/agent-watch/node'
import type { activityLog } from '../activity-log'
import { ActionBroker, type AgentAction } from './actions'
import { AgentAskQueue, makeAnswerAgentQuestion } from './agent-asks'
import type { AgentName } from './agent-tokens'
import type { WatchStatus } from './agent-watch'
import { VoiceFloor, agentActionTool, confirmAgentActionTool, type VoiceActionDeps } from './voice-actions'

export type ReachAdapter = Pick<AgentAdapter, 'planReach' | 'installReach' | 'removeReach' | 'reachStatus'>
const PAST_AGENTS: readonly string[] = ['claude', 'opencode', 'antigravity', 'hermes']
const PAST_ID = /^[A-Za-z0-9._-]+$/
const PAST_BAD_PATH = /[\u0000-\u001f\u007f]/
type Msg = Record<string, unknown>
type Reply = (m: object) => void
type VoiceInputs = Pick<VoiceActionDeps, 'voiceApprovals' | 'ownerId' | 'speakerAvailable' | 'continuous' | 'speakerFresh' | 'currentPerson' | 'lastOwnerUtteranceAt'>

export interface AgentPluginsDeps {
  broadcast(m: Msg): void
  record: typeof activityLog.record
  sessions(): NotchSession[]
  settings(): NotchSettings | null
  watchStatus(): Promise<WatchStatus>
  iterm: ReturnType<typeof createITerm>
  /** Send into a session on the user's OpenCode v2 service (OpencodeWatch.prompt). */
  promptServer(sessionId: string, text: string): Promise<boolean>
  /** A read-only sqlite opener (agy / Hermes history); null when the file is missing. */
  openDb(path: string): { prepare(sql: string): { all(...a: unknown[]): unknown[]; get(...a: unknown[]): unknown }; close?(): void } | null
  /** OpenCode's past sessions and transcripts, from the user's v2 service (OpencodeWatch). */
  opencode?: OpencodeHistory
  /** Past sessions of all agents (read-only); defaults to listRecentSessions over home. */
  listRecent?(): RecentSession[] | Promise<RecentSession[]>
  home: string
  exists(path: string): boolean
  writeTaskFile(text: string): string
  discardTaskFile(file: string): void
  /** Yuri's configured project dirs: a spoken folder may resolve to one with no live session. */
  projectDirs(): string[]
  /** The answer_approval owner-check inputs, verbatim. */
  voice: VoiceInputs
  asks: { voiceUp(): boolean; isResponding(): boolean; speak(text: string): void }
  reach: {
    adapters: Partial<Record<AgentName, ReachAdapter>>
    /** The connector endpoint, or null when it never started (install is then refused, R12). */
    endpoint(): { url: string } | null
    tokens: {
      mint(agent: AgentName): string; revoke(agent: AgentName): void; has(agent: AgentName): boolean
      /** The current token (opaque) before a re-mint, and its restore: a failed reinstall keeps the old one. */
      snapshot(agent: AgentName): string | undefined; restore(agent: AgentName, snap: string | undefined): void
    }
  }
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (h: unknown) => void
}

const SWEEP_MS = 5_000
const DETECT_CACHE_MS = 10_000
const RECENT_CACHE_MS = 30_000
/** A hand-off's source transcript, read ahead of its propose: longer than ACTION_TTL_MS so the confirm re-check finds it. */
const HANDOFF_READ_MS = 2 * 60_000
const ITERM_PERMISSION_CACHE_MS = 30_000
const AGENTS: readonly WatchedAgent[] = ['claude', 'opencode', 'antigravity', 'hermes']
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isAgent = (v: unknown): v is WatchedAgent => typeof v === 'string' && (AGENTS as readonly string[]).includes(v)
const isReachAgent = (v: unknown): v is AgentName => v === 'claude' || v === 'opencode'
const ACTION_TYPES = ['send', 'start', 'resume', 'handoff']
const WHO: Record<WatchedAgent, string> = { claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity', hermes: 'Hermes' }
const refuse = (message: string) => ({ type: 'agent_action_result', ok: false, reason: 'refused', message })

export class AgentPlugins {
  readonly floor = new VoiceFloor()
  readonly broker: ActionBroker
  readonly queue: AgentAskQueue
  /** The one "send anyway" memo shared by the voice tools (owner: this instance). */
  private readonly memo: VoiceActionDeps['memo'] = {}
  private detected: Partial<Record<WatchedAgent, boolean>> = {}
  private sweepTimer: ReturnType<typeof setInterval> | null = null
  private disposed = false
  private detectedAt = -Infinity
  private recent: { at: number; rows: RecentSession[] } | null = null
  /** Session key → its transcript, read before a hand-off is proposed (the broker's checks are synchronous). */
  private readonly handoffReads = new Map<string, { at: number; entries: TranscriptEntry[] }>()
  /** R6: the Automation probe is an osascript run; status is rebuilt often (join, refresh, reach). */
  private itermPermission: { at: number; value: 'granted' | 'denied' | 'unknown' } | null = null

  constructor(private readonly d: AgentPluginsDeps) {
    this.broker = new ActionBroker({
      iterm: d.iterm,
      sessions: () => this.userSessions(),
      settings: d.settings,
      promptServer: d.promptServer,
      transcript: (s) => this.transcriptOf(s),
      exists: d.exists,
      writeTaskFile: d.writeTaskFile,
      discardTaskFile: d.discardTaskFile,
      detected: (agent) => this.detected[agent] === true,
      onResolved: (id) => this.floor.close(id),
      ...(d.now ? { now: d.now } : {}),
      broadcast: (m) => d.broadcast(m),
    })
    this.queue = new AgentAskQueue({
      floor: this.floor,
      voiceUp: d.asks.voiceUp,
      isResponding: d.asks.isResponding,
      speak: d.asks.speak,
      broadcast: (m) => d.broadcast(m),
      setTimer: d.setTimer ?? ((fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t }),
      clearTimer: d.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>)),
      ...(d.now ? { now: d.now } : {}),
    })
  }

  // ---- lifecycle ----

  /** Starts the expiry sweep (a pending confirm must expire even when nobody touches the broker). */
  start(): void {
    if (this.sweepTimer || this.disposed) return
    this.sweepTimer = setInterval(() => this.broker.sweep(), SWEEP_MS)
    this.sweepTimer.unref?.()
  }

  /** Daemon shutdown: no timer stays live; open asks resolve with no answer. */
  dispose(): void {
    this.disposed = true
    if (this.sweepTimer) clearInterval(this.sweepTimer)
    this.sweepTimer = null
    this.queue.dispose()
  }

  private userSessions(): NotchSession[] {
    return this.d.sessions().filter((s) => s.source === 'user' && s.agent !== 'yuri')
  }

  // ---- WebSocket ----

  /** True when the message was an agent_* one handled here. `reply` answers the asking window only. */
  handle(p: unknown, reply: Reply): boolean {
    if (!isObj(p) || typeof p.type !== 'string') return false
    switch (p.type) {
      case 'agent_action_propose': {
        const t = isObj(p.action) ? p.action.type : undefined
        const go = () => this.propose(p.action, reply)
        // A throw here (a dead socket in reply, say) must not become an unhandled rejection: nothing catches those.
        const failed = () => { try { reply(refuse("That didn't work.")) } catch { /* the asker is gone */ } }
        if (t === 'handoff') this.refreshDetection().then(() => this.readHandoffSource(p.action)).then(go).catch(failed)
        else if (t === 'start' || t === 'resume') this.refreshDetection().then(go).catch(failed)
        else go()
        return true
      }
      case 'agent_action_confirm':
        if (typeof p.id === 'string') void this.broker.confirm(p.id).then((r) => reply({ type: 'agent_action_result', id: p.id, ...r }), () => undefined)
        else reply(refuse("I don't have that one."))
        return true
      case 'agent_action_cancel':
        if (typeof p.id === 'string') {
          const ok = this.broker.cancel(p.id)
          reply({ type: 'agent_action_result', id: p.id, ok, ...(ok ? {} : { reason: 'unknown' }), message: ok ? 'Cancelled.' : "I don't have that one." })
        }
        return true
      case 'agent_focus':
        if (typeof p.sessionKey === 'string') void this.broker.focus(p.sessionKey).then((r) => reply({ type: 'agent_action_result', ...r }), () => undefined)
        return true
      case 'agent_transcript_get': {
        const limit = typeof p.limit === 'number' && Number.isFinite(p.limit) ? Math.min(500, Math.max(1, Math.floor(p.limit))) : 200
        if (isObj(p.past)) { // a past session (Recent tab): not in the live list, so name it outright
          const { agent, sessionId, cwd } = p.past
          const ok = typeof agent === 'string' && PAST_AGENTS.includes(agent) && typeof sessionId === 'string' && PAST_ID.test(sessionId)
            && sessionId !== '.' && sessionId !== '..' && typeof cwd === 'string' && cwd.startsWith('/') && !PAST_BAD_PATH.test(cwd)
          const key = ok ? `${agent}:${sessionId}` : ''
          const entries = ok ? this.pastTranscript(agent as WatchedAgent, sessionId, cwd, limit) : Promise.resolve([])
          void entries.then((e) => reply({ type: 'agent_transcript', sessionKey: key, entries: e })).catch(() => undefined)
          return true
        }
        const key = typeof p.sessionKey === 'string' ? p.sessionKey : ''
        const s = this.userSessions().find((x) => x.id === key)
        void this.liveTranscript(s, limit).then((entries) => reply({ type: 'agent_transcript', sessionKey: key, entries })).catch(() => undefined)
        return true
      }
      case 'agent_recent_get':
        void this.recentSessions().then((sessions) => reply({ type: 'agent_recent', sessions })).catch(() => undefined)
        return true
      case 'agent_ask_reply':
        if (typeof p.id === 'string' && typeof p.text === 'string') this.queue.replyFromNotch(p.id, p.text)
        return true
      case 'agent_reach_plan': this.reachPlan(p.agent, reply); return true
      case 'agent_reach_install': this.reachInstall(p.agent, reply).catch(() => undefined); return true
      case 'agent_reach_remove': this.reachRemove(p.agent, reply).catch(() => undefined); return true
      default: return false
    }
  }

  /** All recent rows (the UI filters); cached 30 s so a typing user does not rescan the disk. */
  private async recentSessions(): Promise<RecentSession[]> {
    const t = (this.d.now ?? Date.now)()
    if (this.recent && t - this.recent.at < RECENT_CACHE_MS) return this.recent.rows
    let rows: RecentSession[] = []
    const opened: Array<{ close?(): void }> = [] // listRecentSessions leaves its handles to the caller
    try {
      rows = this.d.listRecent
        ? await this.d.listRecent()
        : await listRecentSessions({
          home: this.d.home, ...(this.d.opencode ? { opencode: this.d.opencode } : {}), ...(this.d.now ? { now: this.d.now } : {}),
          openDb: (p) => { const db = this.d.openDb(p); if (db) opened.push(db); return db },
        })
    } catch { rows = [] }
    for (const db of opened) { try { db.close?.() } catch { /* already closed */ } }
    this.recent = { at: t, rows }
    return rows
  }

  private propose(action: unknown, reply: Reply): void {
    if (!isObj(action) || typeof action.type !== 'string' || !ACTION_TYPES.includes(action.type)) {
      reply(refuse("That isn't something I can do."))
      return
    }
    const held = this.floor.current()
    const r = this.broker.propose(action as AgentAction)
    if (!r.ok) { reply({ type: 'agent_action_result', ...r }); return }
    delete this.memo.typing // a new request supersedes any "send anyway" offer
    // The user just acted: it takes the floor from a question (re-queued by the ask queue). An action
    // already holding it keeps it, and this one is answerable by click only.
    if (held?.kind === 'question') { this.floor.preempt('action', r.pending.id); this.queue.pump() }
    else if (!held) this.floor.open('action', r.pending.id)
    reply({ type: 'agent_action_result', ok: true, pending: r.pending, message: r.pending.summary })
  }

  /** What a joining window needs: pending actions and open asks. */
  join(): Msg[] {
    return [
      ...this.broker.pending().map((pending) => ({ type: 'agent_action_pending', pending })),
      ...this.queue.open().map((a) => ({ type: 'agent_ask', ...a })),
    ]
  }

  // ---- transcripts ----

  /** For the broker's synchronous hand-off checks: what readHandoffSource read for this session. */
  private transcriptOf(s: NotchSession): TranscriptEntry[] {
    const r = this.handoffReads.get(s.id)
    return r && (this.d.now ?? Date.now)() - r.at < HANDOFF_READ_MS ? r.entries : []
  }

  /** Reads the source of a proposed hand-off ahead of propose (and keeps it for the confirm's re-check). */
  private async readHandoffSource(action: unknown): Promise<void> {
    if (!isObj(action) || typeof action.fromKey !== 'string') return
    const s = this.userSessions().find((x) => x.id === action.fromKey)
    const t = (this.d.now ?? Date.now)()
    for (const [k, r] of this.handoffReads) if (t - r.at >= HANDOFF_READ_MS) this.handoffReads.delete(k)
    if (!s) return
    this.handoffReads.set(s.id, { at: t, entries: await this.liveTranscript(s, 200) })
  }

  private liveTranscript(s: NotchSession | undefined, limit: number): Promise<TranscriptEntry[]> {
    if (!s || s.agent === 'yuri' || !s.sessionId) return Promise.resolve([])
    return this.pastTranscript(s.agent, s.sessionId, s.cwd, limit)
  }

  /** Read-only transcript of any named session; readTranscript re-validates the id and never rejects. */
  private async pastTranscript(agent: WatchedAgent, sessionId: string, cwd: string | undefined, limit: number): Promise<TranscriptEntry[]> {
    const opened: Array<{ close?(): void }> = []
    try {
      return await readTranscript(agent, sessionId, {
        home: this.d.home, limit, ...(cwd ? { cwd } : {}), ...(this.d.opencode ? { opencode: this.d.opencode } : {}),
        openDb: (p) => { const db = this.d.openDb(p); if (db) opened.push(db); return db },
      })
    } finally {
      for (const db of opened) { try { db.close?.() } catch { /* already closed */ } }
    }
  }

  // ---- voice ----

  private voiceDeps(): VoiceActionDeps {
    return {
      broker: this.broker,
      sessions: () => this.userSessions(),
      floor: this.floor,
      ...this.d.voice,
      memo: this.memo,
      ...(this.d.now ? { now: this.d.now } : {}),
    }
  }

  readonly agentAction = async (args: Record<string, unknown>): Promise<string> => {
    if (args.action === 'resume') await this.refreshDetection()
    return agentActionTool(this.voiceDeps(), args)
  }

  /** Re-reads which agents are installed (cached 10 s): a just-installed agent must not be refused as missing. */
  private async refreshDetection(): Promise<void> {
    if ((this.d.now ?? Date.now)() - this.detectedAt < DETECT_CACHE_MS) return
    try { await this.statusMessage() } catch { /* keep the last answer */ }
  }
  readonly confirmAgentAction = (decision: string): Promise<string> => confirmAgentActionTool(this.voiceDeps(), decision)
  readonly answerAgentQuestion = (answer: string): string =>
    makeAnswerAgentQuestion({ queue: this.queue, ...this.d.voice, voiceApprovals: this.d.voice.voiceApprovals })(answer)

  // ---- status ----

  async statusMessage(): Promise<Msg> {
    const base = await this.d.watchStatus()
    this.detectedAt = (this.d.now ?? Date.now)()
    const ep = this.d.reach.endpoint()
    const status: Record<string, unknown> = {}
    for (const agent of AGENTS) {
      const caps = agentCapabilities(agent)
      this.detected[agent] = base[agent]?.detected === true
      status[agent] = {
        ...base[agent], capabilities: caps,
        ...(caps.reachYuri ? { reachYuri: await this.reachState(agent, ep?.url ?? null) } : {}),
      }
    }
    let iterm: 'granted' | 'denied' | 'unknown' = 'unknown'
    // Never prompt for Automation (or launch iTerm) unless the user turned typing on (R6).
    if (this.d.settings()?.typeIntoITerm) {
      const t = (this.d.now ?? Date.now)()
      if (this.itermPermission && t - this.itermPermission.at < ITERM_PERMISSION_CACHE_MS) iterm = this.itermPermission.value
      else {
        try { iterm = await this.d.iterm.permission() } catch { iterm = 'unknown' }
        this.itermPermission = { at: t, value: iterm }
      }
    }
    return { type: 'agent_watch_status', status, iterm }
  }

  private async reachState(agent: WatchedAgent, url: string | null): Promise<'installed' | 'not_installed' | 'outdated'> {
    const a = isReachAgent(agent) ? this.d.reach.adapters[agent] : undefined
    if (!a?.reachStatus || !url) return 'not_installed'
    let st: 'installed' | 'not_installed' | 'outdated' = 'not_installed'
    try { st = await a.reachStatus(this.d.home, url) } catch { return 'not_installed' }
    // Registered, but its token is gone (revoked or never minted by this install): the agent is locked out.
    return st === 'installed' && !this.d.reach.tokens.has(agent as AgentName) ? 'outdated' : st
  }

  // ---- Reach Yuri ----

  private reachPlan(agent: unknown, reply: Reply): void {
    if (!isReachAgent(agent)) return
    const ep = this.d.reach.endpoint()
    const a = this.d.reach.adapters[agent]
    let plan: unknown = null
    try { plan = ep && a?.planReach ? a.planReach(this.d.home, ep.url) : null } catch { plan = null }
    reply({ type: 'agent_reach_plan', agent, plan })
  }

  private async reachInstall(agent: unknown, reply: Reply): Promise<void> {
    const done = async (a: string, ok: boolean, message: string) => {
      reply({ type: 'agent_reach_result', agent: a, action: 'install', ok, message })
      await this.broadcastStatus()
    }
    if (!isAgent(agent)) return
    const a = isReachAgent(agent) ? this.d.reach.adapters[agent] : undefined
    if (!isReachAgent(agent) || !a?.installReach) return done(agent, false, `${WHO[agent]} can't reach Yuri.`)
    const ep = this.d.reach.endpoint()
    if (!ep) return done(agent, false, "Yuri's agent port isn't available — restart Yuri, then try again.")
    const prior = this.d.reach.tokens.snapshot(agent)
    const token = this.d.reach.tokens.mint(agent)
    try {
      await a.installReach(this.d.home, { url: ep.url, token })
    } catch (err) {
      // Only this attempt's token goes: a previous working install keeps its own.
      this.d.reach.tokens.restore(agent, prior)
      const detail = err instanceof Error ? err.message : String(err)
      this.d.record({ kind: 'error', status: 'failed', title: 'agent plugin · install failed', detail: `Could not let ${WHO[agent]} reach Yuri: ${detail.slice(0, 200)}` })
      return done(agent, false, `Couldn't set up ${WHO[agent]}: ${detail.slice(0, 200)}`)
    }
    return done(agent, true, `${WHO[agent]} can now reach Yuri.`)
  }

  private async reachRemove(agent: unknown, reply: Reply): Promise<void> {
    const done = async (a: string, ok: boolean, message: string) => {
      reply({ type: 'agent_reach_result', agent: a, action: 'remove', ok, message })
      await this.broadcastStatus()
    }
    if (!isAgent(agent)) return
    const a = isReachAgent(agent) ? this.d.reach.adapters[agent] : undefined
    if (!isReachAgent(agent) || !a?.removeReach) return done(agent, false, `${WHO[agent]} can't reach Yuri.`)
    try {
      await a.removeReach(this.d.home)
    } catch (err) {
      // Still registered: its token must keep working, so it is not revoked.
      const detail = err instanceof Error ? err.message : String(err)
      this.d.record({ kind: 'error', status: 'failed', title: 'agent plugin · remove failed', detail: `Could not remove Yuri from ${WHO[agent]}: ${detail.slice(0, 200)}` })
      return done(agent, false, `Couldn't remove it: ${detail.slice(0, 200)}`)
    }
    this.d.reach.tokens.revoke(agent)
    return done(agent, true, `${WHO[agent]} can no longer reach Yuri.`)
  }

  private async broadcastStatus(): Promise<void> {
    try { this.d.broadcast(await this.statusMessage()) } catch { /* the status is a refresh, never a failure */ }
  }
}
