// The daemon's gate between "an agent action was asked for" and "it happened". Nothing here acts
// without an explicit confirm for that exact pending action, and nothing ever types into a tab
// other than the one proposed: the target is re-resolved from the live session at confirm time.
import { randomUUID } from 'node:crypto'
import { basename } from 'node:path'
import type { NotchSession, NotchSettings } from '@yuri/agent-watch'
import {
  canHandOff, capabilitiesFor, itermUuid, launchCommand, promptState, lastAssistantReply,
  type TranscriptEntry, type WatchedAgent, type createITerm,
} from '@yuri/agent-watch/node'

export type AgentAction =
  | { type: 'send'; sessionKey: string; text: string; anyway?: boolean }
  | { type: 'start'; agent: WatchedAgent; cwd: string }
  | { type: 'resume'; sessionKey: string }
  /** A session from the Recent list: not live, so its {agent, sessionId, cwd} is pinned at propose. */
  | { type: 'resume'; past: { agent: WatchedAgent; sessionId: string; cwd: string } }
  | { type: 'handoff'; fromKey: string; toAgent: WatchedAgent; cwd?: string }

/** `voice`: proposed by Yuri's voice tool — no window owns it, so every notch window draws its strip. */
export type ActionOrigin = 'voice' | 'notch'
export interface PendingAction { id: string; action: AgentAction; summary: string; text?: string; origin: ActionOrigin; createdAt: number; expiresAt: number }
export type ActionFail = 'expired' | 'used' | 'unknown' | 'disabled' | 'gone' | 'typing' | 'denied' | 'not_supported' | 'failed' | 'refused'
export type ActionResult = { ok: true; message: string } | { ok: false; reason: ActionFail; message: string }

export interface ActionBrokerDeps {
  iterm: ReturnType<typeof createITerm>
  sessions(): NotchSession[]
  settings(): NotchSettings | null
  /** Send into a session on the user's OpenCode v2 service (OpencodeWatch.prompt). */
  promptServer(sessionId: string, text: string): Promise<boolean>
  /** Synchronous: a hand-off's source transcript, read ahead by the caller. */
  transcript(s: NotchSession): TranscriptEntry[]
  exists(path: string): boolean
  writeTaskFile(text: string): string
  discardTaskFile(file: string): void
  detected(agent: WatchedAgent): boolean
  /** Fired once per action when it ends: confirmed, cancelled or expired (the voice layer closes its floor here). */
  onResolved?(id: string): void
  onAutomationDenied?(app: 'iTerm'): void
  now?: () => number
  broadcast(m: Record<string, unknown>): void
}

export const ACTION_TTL_MS = 60_000
const TOMBSTONE_MS = 10 * 60_000
export const DENIED_MSG = 'Allow Yuri to control iTerm2 in System Settings › Privacy & Security › Automation.'
const AGENT_NAME: Record<string, string> = { claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity', hermes: 'Hermes', yuri: 'Yuri' }
// eslint-disable-next-line no-control-regex
const LINE_BREAK_RE = new RegExp('[\\r\\n\\u2028\\u2029\\u0085]')
// eslint-disable-next-line no-control-regex
const BAD_PATH_RE = new RegExp('[\\u0000-\\u001f\\u007f\\u0085\\u2028\\u2029]')

const fail = (reason: ActionFail, message: string): Extract<ActionResult, { ok: false }> => ({ ok: false, reason, message })
const TOMB_FAIL: Record<'used' | 'expired' | 'cancelled' | 'refused', Extract<ActionResult, { ok: false }>> = {
  used: fail('used', 'That one was already sent.'),
  expired: fail('expired', 'That one has expired.'),
  refused: fail('refused', "That one didn't go through — ask again."),
  cancelled: fail('unknown', 'That one was cancelled.'),
}
const SAFE_ID = /^[A-Za-z0-9._-]+$/
const RESUMABLE: readonly string[] = ['claude', 'opencode', 'antigravity', 'hermes']
const nameOf = (a: string) => AGENT_NAME[a] ?? a

export class ActionBroker {
  private readonly open = new Map<string, PendingAction & { uuid?: string; resume?: { agent: WatchedAgent; sessionId: string; cwd: string } }>()
  private readonly tombs = new Map<string, { kind: 'used' | 'expired' | 'cancelled' | 'refused'; until: number }>()
  private readonly now: () => number
  private onAutomationDenied?: (app: 'iTerm') => void

  constructor(private readonly d: ActionBrokerDeps) {
    this.now = d.now ?? Date.now
    this.onAutomationDenied = d.onAutomationDenied
  }

  setAutomationDeniedHandler(fn: ((app: 'iTerm') => void) | undefined): void { this.onAutomationDenied = fn }

  private denied(): Extract<ActionResult, { ok: false }> {
    try { this.onAutomationDenied?.('iTerm') } catch { /* a notice must not change the action result */ }
    return fail('denied', DENIED_MSG)
  }

  pending(): PendingAction[] {
    this.sweep()
    return [...this.open.values()].map(({ uuid: _u, resume: _r, ...p }) => p)
  }

  /** Expires overdue pending actions (broadcast + onResolved). Called by every entry point; a server timer may call it too. */
  sweep(): void {
    const t = this.now()
    for (const [id, tomb] of this.tombs) if (tomb.until <= t) this.tombs.delete(id)
    for (const p of [...this.open.values()]) if (t > p.expiresAt) this.finish(p.id, 'expired', TOMB_FAIL.expired)
  }

  propose(a: AgentAction, origin: ActionOrigin = 'notch'): { ok: true; pending: PendingAction } | Extract<ActionResult, { ok: false }> {
    this.sweep()
    if (!this.d.settings()?.typeIntoITerm) return this.disabled()
    const prep = this.prepare(a)
    if (!prep.ok) return prep
    const createdAt = this.now()
    const pending: PendingAction & { uuid?: string; resume?: { agent: WatchedAgent; sessionId: string; cwd: string } } = {
      id: `act-${randomUUID().slice(0, 12)}`, action: prep.action, summary: prep.summary, origin: origin === 'voice' ? 'voice' : 'notch', createdAt, expiresAt: createdAt + ACTION_TTL_MS,
      ...(prep.text !== undefined ? { text: prep.text } : {}), ...(prep.uuid ? { uuid: prep.uuid } : {}), ...(prep.resume ? { resume: prep.resume } : {}),
    }
    this.open.set(pending.id, pending)
    const { uuid: _u, resume: _r, ...view } = pending
    try {
      this.d.broadcast({ type: 'agent_action_pending', pending: view })
    } catch { /* see announce */ }
    return { ok: true, pending: view }
  }

  cancel(id: string): boolean {
    this.sweep()
    if (!this.open.has(id)) return false
    this.finish(id, 'cancelled', { ok: false, reason: 'unknown', message: 'Cancelled.' })
    return true
  }

  async confirm(id: string): Promise<ActionResult> {
    this.sweep()
    const p = this.open.get(id)
    if (!p) {
      const tomb = this.tombs.get(id)
      return tomb ? TOMB_FAIL[tomb.kind] : fail('unknown', "I don't have that one.")
    }
    // Consume first: whatever happens next, this id can never run twice (a refusal costs a fresh propose).
    this.open.delete(id)
    this.tombs.set(id, { kind: 'refused', until: this.now() + TOMBSTONE_MS })
    let result: ActionResult
    try {
      result = this.d.settings()?.typeIntoITerm ? await this.execute(p) : this.disabled()
    } catch (err) {
      void err // never forwarded: messages can carry paths
      result = fail('failed', "That didn't work.")
    }
    if (result.ok) this.tombs.set(id, { kind: 'used', until: this.now() + TOMBSTONE_MS })
    this.announce(id, result)
    return result
  }

  async focus(sessionKey: string): Promise<ActionResult> {
    // Sends no input, so it is not behind typeIntoITerm (it still needs Automation).
    const s = this.d.sessions().find((x) => x.id === sessionKey)
    const uuid = itermUuid(s?.term)
    if (!s || !uuid) return fail('gone', 'That iTerm tab is gone.')
    return this.mapTab(await this.d.iterm.focus(uuid), 'Opened in iTerm.')
  }

  // ---- internals ----

  private disabled() {
    return fail('disabled', "Turn on 'Type into iTerm2 sessions' in notch settings.")
  }

  private mapTab(r: 'ok' | 'gone' | 'denied' | 'failed', okMsg: string): ActionResult {
    if (r === 'ok') return { ok: true, message: okMsg }
    if (r === 'gone') return fail('gone', 'That iTerm tab is gone.')
    if (r === 'denied') return this.denied()
    return fail('failed', "That didn't work.")
  }

  private finish(id: string, kind: 'used' | 'expired' | 'cancelled' | 'refused', result: Extract<ActionResult, { ok: false }>): void {
    this.open.delete(id)
    this.tombs.set(id, { kind, until: this.now() + TOMBSTONE_MS })
    this.announce(id, result)
  }

  private announce(id: string, r: ActionResult): void {
    try {
      this.d.broadcast({ type: 'agent_action_resolved', id, ok: r.ok, ...(r.ok ? {} : { reason: r.reason }), message: r.message, result: r })
    } catch { /* a broken listener must not undo or hide what already happened */ }
    try {
      this.d.onResolved?.(id)
    } catch { /* same */ }
  }

  private cleanCwd(cwd: unknown): string | null {
    return typeof cwd === 'string' && cwd.startsWith('/') && !BAD_PATH_RE.test(cwd) ? cwd : null
  }

  /** Checks an action against the live world; used at propose (to refuse early) and at confirm (to re-check). */
  private prepare(a: AgentAction):
    | { ok: true; action: AgentAction; summary: string; text?: string; uuid?: string; resume?: { agent: WatchedAgent; sessionId: string; cwd: string } }
    | Extract<ActionResult, { ok: false }> {
    const sessions = this.d.sessions()
    switch (a.type) {
      case 'send': {
        const text = typeof a.text === 'string' ? a.text.trim() : ''
        if (!text) return fail('failed', 'Nothing to send.')
        if (LINE_BREAK_RE.test(text)) return fail('failed', 'Send one line at a time.')
        const s = sessions.find((x) => x.id === a.sessionKey)
        if (!s) return fail('gone', 'That session is gone.')
        // The agent exited ('done' = its session ended): the tab is a plain shell now.
        if (s.state === 'done') return fail('gone', 'That session has ended.')
        const route = s.agent === 'yuri' ? false : capabilitiesFor(s.agent, s).send
        if (!route) return fail('not_supported', "I can't type into that session.")
        const uuid = route === 'iterm' ? (itermUuid(s.term) ?? undefined) : undefined
        return {
          ok: true, action: { type: 'send', sessionKey: a.sessionKey, text, ...(a.anyway ? { anyway: true } : {}) },
          summary: `Send to ${nameOf(s.agent)} (${s.name}): ${text}`, text, ...(uuid ? { uuid } : {}),
        }
      }
      case 'start': {
        const cwd = this.cleanCwd(a.cwd)
        if (!cwd) return fail('failed', "That folder isn't valid.")
        if (!this.d.detected(a.agent)) return fail('not_supported', `${nameOf(a.agent)} isn't installed`)
        return { ok: true, action: { type: 'start', agent: a.agent, cwd }, summary: `Start ${nameOf(a.agent)} in ${basename(cwd) || cwd}` }
      }
      case 'resume': {
        if ('past' in a) {
          const pa = a.past
          const cwd = this.cleanCwd(pa?.cwd)
          const id = pa?.sessionId
          if (!pa || !RESUMABLE.includes(pa.agent) || typeof id !== 'string' || !SAFE_ID.test(id) || id === '.' || id === '..') return fail('not_supported', "I can't resume that session.")
          if (!cwd) return fail('failed', "That folder isn't valid.")
          if (!this.d.detected(pa.agent)) return fail('not_supported', `${nameOf(pa.agent)} isn't installed`)
          if (!this.d.exists(cwd)) return fail('gone', 'That folder no longer exists.')
          return {
            ok: true, action: { type: 'resume', past: { agent: pa.agent, sessionId: id, cwd } },
            summary: `Resume ${nameOf(pa.agent)} session in ${basename(cwd) || cwd}`,
            resume: { agent: pa.agent, sessionId: id, cwd },
          }
        }
        const s = sessions.find((x) => x.id === a.sessionKey)
        if (!s) return fail('gone', 'That session is gone.')
        if (s.agent === 'yuri' || !s.sessionId || !this.cleanCwd(s.cwd)) return fail('not_supported', "I can't resume that session.")
        if (!this.d.detected(s.agent)) return fail('not_supported', `${nameOf(s.agent)} isn't installed`)
        return {
          ok: true, action: { type: 'resume', sessionKey: a.sessionKey }, summary: `Resume ${nameOf(s.agent)} session "${s.name}"`,
          resume: { agent: s.agent, sessionId: s.sessionId, cwd: s.cwd! },
        }
      }
      case 'handoff': {
        const from = sessions.find((x) => x.id === a.fromKey)
        if (!from) return fail('gone', 'That session is gone.')
        if (!canHandOff(a.toAgent)) return fail('not_supported', `${nameOf(a.toAgent)} can't take a hand-off: it has no way to start with a first message.`)
        if (!this.d.detected(a.toAgent)) return fail('not_supported', `${nameOf(a.toAgent)} isn't installed`)
        const cwd = this.cleanCwd(a.cwd ?? from.cwd)
        if (!cwd) return fail('failed', "That folder isn't valid.")
        const reply = lastAssistantReply(this.d.transcript(from))
        if (!reply) return fail('failed', 'That session has no reply to hand off yet.')
        // Always starts with a letter, so the task file can never look like a CLI flag.
        const text = `Handed off from ${nameOf(from.agent)} (${basename(cwd) || cwd}):\n\n${reply}`
        return {
          ok: true, action: { type: 'handoff', fromKey: a.fromKey, toAgent: a.toAgent, cwd }, text,
          summary: `Hand off ${nameOf(from.agent)} "${from.name}" to ${nameOf(a.toAgent)}:\n${text}`,
        }
      }
    }
  }

  private async execute(p: PendingAction & { uuid?: string; resume?: { agent: WatchedAgent; sessionId: string; cwd: string } }): Promise<ActionResult> {
    const a = p.action
    if (a.type === 'resume' && p.resume) {
      // Pinned at propose: a past session id stays resumable even once it left the live list.
      if (!this.d.detected(p.resume.agent)) return fail('not_supported', `${nameOf(p.resume.agent)} isn't installed`)
      return this.openAgentTab(p.resume.agent, p.resume.cwd, { kind: 'resume', sessionId: p.resume.sessionId }, 'Resumed.')
    }
    // Re-check the world as it is now (the session may have moved, the agent been uninstalled, ...).
    const prep = this.prepare(a)
    if (!prep.ok) return prep
    switch (a.type) {
      case 'send': return this.execSend(a, p.uuid, prep.uuid)
      case 'start': return this.openAgentTab(a.agent, a.cwd, { kind: 'start' }, 'Started.')
      case 'resume': return fail('failed', "That didn't work.")
      case 'handoff': return this.execHandoff(a, p.text!)
    }
  }

  private async execSend(a: Extract<AgentAction, { type: 'send' }>, proposedUuid: string | undefined, nowUuid: string | undefined): Promise<ActionResult> {
    const s = this.d.sessions().find((x) => x.id === a.sessionKey)!
    const text = a.text.trim()
    if (s.viaServer && s.agent === 'opencode') {
      if (!s.sessionId) return fail('gone', 'That session is gone.')
      const ok = await this.d.promptServer(s.sessionId, text)
      return ok ? { ok: true, message: 'Sent.' } : fail('failed', "OpenCode didn't take that.")
    }
    // Never a different tab than the one that was proposed.
    if (!proposedUuid || proposedUuid !== nowUuid) return fail('gone', 'That iTerm tab is gone.')
    const c = await this.d.iterm.contents(proposedUuid)
    if (!c.ok) return c.reason === 'denied' ? this.denied() : fail('gone', 'That iTerm tab is gone.')
    // Send anyway overrides ONLY "you seem to be typing" — never "this isn't the agent's prompt".
    const state = promptState(c.text, s.agent as WatchedAgent)
    if (state === 'not_agent') return fail('gone', `That tab isn't showing ${nameOf(s.agent)} anymore.`)
    if (state === 'typing' && !a.anyway) return fail('typing', "You seem to be typing in that tab — I didn't send it.")
    // 'failed' (timeout / unknown error) is never retried: it may already have landed.
    const w = await this.d.iterm.writeText(proposedUuid, text)
    if (w === 'failed') return fail('failed', "I'm not sure it was sent — check the tab before trying again.")
    return this.mapTab(w, 'Sent.')
  }

  private async openAgentTab(agent: WatchedAgent, cwd: string, kind: Parameters<typeof launchCommand>[1], okMsg: string): Promise<ActionResult> {
    if (!this.d.exists(cwd)) return fail('gone', 'That folder no longer exists.')
    const r = await this.d.iterm.openTab(cwd, launchCommand(agent, kind))
    if (r === 'ok') return { ok: true, message: okMsg }
    return r === 'denied' ? this.denied() : fail('failed', "I couldn't open a new tab.")
  }

  private async execHandoff(a: Extract<AgentAction, { type: 'handoff' }>, text: string): Promise<ActionResult> {
    const cwd = a.cwd!
    if (!this.d.exists(cwd)) return fail('gone', 'That folder no longer exists.')
    let file: string | null = null
    try {
      file = this.d.writeTaskFile(text)
      const r = await this.openAgentTab(a.toAgent, cwd, { kind: 'handoff', taskFile: file }, 'Handed off.')
      if (!r.ok) this.d.discardTaskFile(file)
      return r
    } catch (err) {
      if (file) this.d.discardTaskFile(file)
      void err
      return fail('failed', "I couldn't hand that off.")
    }
  }
}
