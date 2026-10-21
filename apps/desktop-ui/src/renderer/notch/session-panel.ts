import type { NotchSession, NotchSettings } from '@yuri/agent-watch'
import type { ActionResult, PendingAction, WatchAgentId, WatchAgentStatus } from './host'

// What the session panel shows, decided away from React so it can be tested. Controls whose
// capability is false are hidden, not greyed (spec §5).

const NAMES: Record<string, string> = { claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity', hermes: 'Hermes', yuri: 'Yuri' }
const nameOf = (a: string) => NAMES[a] ?? a
const AGENTS: readonly WatchAgentId[] = ['claude', 'opencode', 'antigravity', 'hermes']
// Hermes has no interactive first-prompt flag, so it can be started or resumed but never handed a task.
const HANDOFF_TARGETS: readonly WatchAgentId[] = ['claude', 'opencode', 'antigravity']

export interface SessionPanelModel {
  kind: 'yuri' | 'user'
  /** The message box: the agent can take text, there is somewhere to send it, and typing is switched on. */
  composer: boolean
  /** The box would show but the "Type into iTerm2 sessions" switch is off: say how to turn it on. */
  consentNeeded: boolean
  /** "Open in iTerm" — needs a tab, not the typing switch (it sends no input, R27). */
  focus: boolean
  /** Agents offered in "Hand off to…": can launch, installed, not the one it is already in. */
  handoffAgents: WatchAgentId[]
  /** "Resume…" in a new tab: the row has an id and a folder, its agent can launch and is installed, typing is on. */
  resume: boolean
  where: string
}

export function sessionWhere(s: NotchSession): string {
  if (s.viaServer) return "attached to Yuri's server"
  return s.where ?? (s.term ? 'iTerm' : 'Terminal')
}

export function sessionPanelModel(
  session: NotchSession,
  status: Record<WatchAgentId, WatchAgentStatus> | null,
  settings: Pick<NotchSettings, 'typeIntoITerm'>,
): SessionPanelModel {
  const where = sessionWhere(session)
  // Yuri's own jobs keep their Phase 1/2 view: no composer, no tab, no hand-off.
  if (session.source !== 'user' || session.agent === 'yuri') {
    return { kind: 'yuri', composer: false, consentNeeded: false, focus: false, handoffAgents: [], resume: false, where }
  }
  const agentStatus = status?.[session.agent as WatchAgentId]
  const caps = agentStatus?.capabilities
  // An ended session ('done') left a plain shell in its tab: never offer to type into it.
  const canSend = !!caps && !!caps.send && (!!session.term || !!session.viaServer) && session.state !== 'done'
  const consent = settings.typeIntoITerm === true
  const launchable = status
    ? AGENTS.filter((a) => a !== session.agent && status[a]?.capabilities?.launch === true && status[a]?.detected === true)
    : []
  const handoffAgents = consent ? launchable.filter((a) => HANDOFF_TARGETS.includes(a)) : []
  return {
    kind: 'user',
    composer: canSend && consent,
    // Also when only hand-off (or a new session) would be possible: say why those are missing.
    consentNeeded: !consent && (canSend || launchable.length > 0),
    focus: !!session.term,
    handoffAgents,
    resume: consent && !!session.sessionId && !!session.cwd && caps?.launch === true && agentStatus?.detected === true,
    where,
  }
}

export interface InstallConfirmModel { heading: string; canInstall: boolean; lines: string[] }

/** The install confirm card: a blocked plan keeps its lines (to paste by hand) but cannot be installed. */
export function installConfirmModel(plan: { summary: string[]; alreadyInstalled: boolean; blocked?: boolean; blockedReason?: string } | null | undefined): InstallConfirmModel {
  if (!plan) return { heading: 'Working out what this changes…', canInstall: false, lines: [] }
  if (plan.blocked) return { heading: plan.blockedReason ?? 'Yuri can’t install this itself.', canInstall: false, lines: plan.summary }
  return { heading: plan.alreadyInstalled ? 'Already set up. This will re-apply:' : 'This will change:', canInstall: true, lines: plan.summary }
}

export interface ConfirmStrip { title: string; body?: string; confirmLabel: string; canEdit: boolean }

/** The strip above a pending action: what will happen, exactly. */
export function confirmStripText(p: PendingAction, sessions: NotchSession[]): ConfirmStrip {
  const t = stripText(p, sessions)
  // A voice proposal: say where it came from; no Edit (no composer of its own to edit it in).
  return p.origin === 'voice' ? { ...t, title: `${t.title} (asked by voice)`, canEdit: false } : t
}

function stripText(p: PendingAction, sessions: NotchSession[]): ConfirmStrip {
  const a = p.action
  switch (a.type) {
    case 'send': {
      const s = sessions.find((x) => x.id === a.sessionKey)
      const m = /^Send to (.+?) \((.*)\): /s.exec(p.summary)
      const agent = s ? nameOf(s.agent) : m?.[1] ?? 'the agent'
      const name = s ? s.name : m?.[2]
      return { title: `Send this to ${agent}${name ? ` · ${name}` : ''}?`, body: p.text ?? a.text, confirmLabel: 'Send', canEdit: true }
    }
    case 'start':
      return { title: `${p.summary}?`, confirmLabel: 'Start', canEdit: false }
    case 'resume':
      return { title: `${p.summary}?`, confirmLabel: 'Resume', canEdit: false }
    case 'handoff': {
      const nl = p.summary.indexOf('\n')
      const head = (nl < 0 ? p.summary : p.summary.slice(0, nl)).replace(/:$/, '')
      return { title: `${head}?`, ...(nl >= 0 ? { body: p.summary.slice(nl + 1) } : {}), confirmLabel: 'Hand off', canEdit: false }
    }
  }
}

export interface RefusalModel { message: string; sendAnyway: boolean }

/** A failed action as one line; "Send anyway" only when it was refused for mid-typing. */
export function refusalModel(r: ActionResult | null): RefusalModel | null {
  if (!r || r.ok) return null
  return { message: r.message, sendAnyway: r.reason === 'typing' }
}

/** Checked in the notch so a bad send never reaches the daemon (which refuses it too). */
export function sendTextProblem(text: string): string | null {
  const t = text.replace(/[\r\n]+$/, '')
  if (t.trim() === '') return 'Type something to send.'
  if (/[\r\n\u2028\u2029\u0085]/.test(t)) return 'Send one line at a time.'
  return null
}
