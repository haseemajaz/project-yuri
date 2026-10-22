import type { NotchSession } from '@yuri/agent-watch'
import type {
  ActionResult, AgentAction, ItermStatus, PendingAction, ReachResult, TranscriptEntry, WatchAgentId, WatchAgentStatus,
} from './host'

// The pieces of the session pane that have logic, kept out of React so they can be tested.

export interface DiffLine { sign: '-' | '+' | ' '; text: string }
const DIFF_CAP = 200

/** A change as `-` / `+` lines (before, then after); capped so one huge write cannot freeze the panel. */
export function diffLines(d: NonNullable<TranscriptEntry['diff']>): DiffLine[] {
  const split = (t?: string) => (t ? t.replace(/\n$/, '').split('\n') : [])
  const all: DiffLine[] = [
    ...split(d.before).map((text) => ({ sign: '-' as const, text })),
    ...split(d.after).map((text) => ({ sign: '+' as const, text })),
  ]
  if (all.length <= DIFF_CAP) return all
  return [...all.slice(0, DIFF_CAP), { sign: ' ', text: `… ${all.length - DIFF_CAP} more lines` }]
}

/** The Changes tab: every transcript entry that edited a file. */
export function changeEntries(entries: TranscriptEntry[]): Array<{ file: string; tool?: string; lines: DiffLine[] }> {
  return entries.flatMap((e) => (e.diff ? [{ file: e.diff.file, tool: e.tool, lines: diffLines(e.diff) }] : []))
}

/**
 * Which actions belong to THIS window. The daemon broadcasts pending actions to every notch
 * window, but only the asker gets `agent_action_result` with the pending id. A window owns
 * exactly the ids that came back to it after it proposed; nothing else is ever its strip.
 */
export interface Ownership {
  /** Pending ids this window proposed and that are still pending. */
  mine: string[]
  /** Every id ever claimed, so a late result for a finished action can still be matched. */
  claimed: string[]
  /** This window proposed something and has not seen its outcome yet (a refusal carries no id). */
  expectResult: boolean
}

export const NO_OWNERSHIP: Ownership = { mine: [], claimed: [], expectResult: false }

export const proposeOwned = (o: Ownership): Ownership => ({ ...o, expectResult: true })

/** The asker's answer: a pending id it was handed becomes ours. A refusal or someone else's never does. */
export function observeResult(o: Ownership, r: ActionResult | null): Ownership {
  if (!r || !o.expectResult || !r.ok || !r.id || o.claimed.includes(r.id)) return o
  return { mine: [...o.mine, r.id], claimed: [...o.claimed, r.id], expectResult: false }
}

export function observePending(o: Ownership, pending: PendingAction[]): Ownership {
  const live = new Set(pending.map((p) => p.id))
  const mine = o.mine.filter((id) => live.has(id))
  return mine.length === o.mine.length ? o : { ...o, mine }
}

export const ownedPending = (o: Ownership, pending: PendingAction[]): PendingAction[] =>
  pending.filter((p) => p.origin !== 'voice' && o.mine.includes(p.id))

/**
 * Actions proposed by voice. No window asked for them, so none owns them: every notch window draws
 * their strip (spec §6.1 "the same strip shows in the notch, so a click also confirms"). Notch
 * proposals stay asker-only, so the 10b race (one window confirming another's) does not come back.
 */
export const voicePending = (pending: PendingAction[]): PendingAction[] =>
  pending.filter((p) => p.origin === 'voice').sort((a, b) => a.createdAt - b.createdAt)

/** The session an action is about (null for a start, which has none). */
export function actionTarget(a: AgentAction): string | null {
  switch (a.type) {
    case 'send': return a.sessionKey
    case 'resume': return 'past' in a ? `${a.past.agent}:${a.past.sessionId}` : a.sessionKey
    case 'handoff': return a.fromKey
    case 'start': return null
  }
}

/** The refusal/result to show in the pane for `paneKey`: ours, and about that pane's session. */
export function visibleResult(o: Ownership, r: ActionResult | null, paneKey: string | null): ActionResult | null {
  if (!r) return null
  const ours = r.id !== undefined ? o.claimed.includes(r.id) : o.expectResult
  if (!ours || !r.action || actionTarget(r.action) !== paneKey) return null
  return r
}

/** Agents a new session can be started in: installed on this Mac and able to launch. */
export function newSessionAgents(status: Record<WatchAgentId, WatchAgentStatus> | null): WatchAgentId[] {
  if (!status) return []
  return (['claude', 'opencode', 'antigravity', 'hermes'] as const).filter((a) => status[a]?.detected && status[a]?.capabilities?.launch === true)
}

/** Folders the user's sessions are in, most recently active first. */
export function knownFolders(sessions: NotchSession[]): string[] {
  const byRecent = sessions.filter((s) => s.source === 'user' && s.cwd).sort((a, b) => b.updatedAt - a.updatedAt)
  return [...new Set(byRecent.map((s) => s.cwd as string))]
}

export function itermStatusText(s: ItermStatus): string {
  if (s === 'denied') return 'Allow Yuri in System Settings › Privacy & Security › Automation'
  if (s === 'granted') return 'Yuri is allowed to control iTerm2.'
  return 'macOS will ask once, the first time Yuri types.'
}

/** One line under an agent's "Reach Yuri" row. */
export function reachLine(agent: WatchAgentId, installed: 'installed' | 'not_installed' | 'outdated' | undefined, last: ReachResult | null): string {
  const base = installed === 'installed' ? 'Set up' : installed === 'outdated' ? 'Needs an update' : 'Not set up'
  return last && last.agent === agent ? `${base} · ${last.message}` : base
}

/** The owned pending actions to draw in the pane showing `sessionKey` (null = the New session view). */
export function stripsFor(owned: PendingAction[], sessionKey: string | null): PendingAction[] {
  return owned.filter((p) => actionTarget(p.action) === sessionKey)
}

/** How the open session's transcript is kept fresh: poll while the agent works, refresh once when it stops. */
export function transcriptPollPlan(prev: NotchSession['state'] | undefined, state: NotchSession['state']): { poll: boolean; refreshNow: boolean } {
  const live = (s: NotchSession['state'] | undefined) => s === 'working' || s === 'asks'
  return { poll: live(state), refreshNow: live(prev) && !live(state) }
}

export const SENT_WAIT_MS = 30_000
const AGENT_NAME: Record<string, string> = { claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity', hermes: 'Hermes', yuri: 'Yuri' }

/** The line above the composer saying what the agent is doing (null = nothing to say). */
export function activityLine(session: Pick<NotchSession, 'state' | 'agent'>, sentAt: number | undefined, now: number): { text: string; busy: boolean } | null {
  const name = AGENT_NAME[session.agent] ?? session.agent
  if (session.state === 'working') return { text: `${name} is working…`, busy: true }
  if (session.state === 'asks') return { text: `${name} is waiting for you`, busy: false }
  if (sentAt !== undefined && now - sentAt <= SENT_WAIT_MS) return { text: `Sent — waiting for ${name}…`, busy: true }
  return null
}

/** True when a scroller is close enough to its end that new content should keep it pinned there. */
export const nearBottom = (el: { scrollHeight: number; scrollTop: number; clientHeight: number }, slack = 48): boolean =>
  el.scrollHeight - el.scrollTop - el.clientHeight <= slack

/** True for the outcome of a send that actually went out: ok, a send, and no longer waiting on a confirmation. */
export function sendConfirmed(r: ActionResult | null, pendingIds: string[]): boolean {
  return !!r && r.ok && r.action?.type === 'send' && !(r.id !== undefined && pendingIds.includes(r.id))
}
