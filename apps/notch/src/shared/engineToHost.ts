// Pure mapping from what the WatchEngine reports (via main, over IPC) to the fields of the
// notch's NotchHost. No Electron, no React, no Node: the renderer and the tests both import it.
// The wire shapes are restated structurally, as desktop-ui's agent-watch store does, because the
// node half of @yuri/agent-watch cannot be bundled into the renderer; main's code is typechecked
// against the engine's real types where it fills these in.
import type { AgentCapabilities, AgentKind, NotchSession, PendingRequest, RequestChoice, RequestQuestion } from '@yuri/agent-watch'

export type AgentId = 'claude' | 'opencode' | 'antigravity' | 'hermes'
export const AGENT_IDS: readonly AgentId[] = ['claude', 'opencode', 'antigravity', 'hermes']

/** The engine's WatchedRequest, as much as the UI reads. */
export interface WireRequest {
  id: string
  agent: AgentId
  sessionId: string
  cwd?: string
  kind: 'approval' | 'question'
  title: string
  detail?: string
  canAnswer: boolean
  canAlways: boolean
  questions?: RequestQuestion[]
  askedAt: number
}

export interface WireAgentStatus {
  installed: 'installed' | 'not_installed' | 'outdated' | 'built-in' | 'not_running' | 'unsupported'
  detected: boolean
  version?: string
  note?: string
  oldPlugin?: boolean
  capabilities?: AgentCapabilities
}
export type WireStatus = Record<AgentId, WireAgentStatus>

export interface WirePlan { file?: string; alreadyInstalled: boolean; summary: string[] }

export interface HostAgentStatus {
  installed: WireAgentStatus['installed']
  detected: boolean
  version?: string
  capabilities: AgentCapabilities
}

/** Nothing here acts on sessions (no iTerm typing, no Yuri to reach), so only watching is claimed. */
const WATCH_ONLY: AgentCapabilities = { watch: true, approve: false, send: false, launch: false, reachYuri: false }

/** The buttons on a watched approval; when the engine cannot answer, the honest choice is the terminal. */
export function approvalChoices(r: { canAnswer: boolean; canAlways: boolean }): RequestChoice[] {
  if (!r.canAnswer) return [{ id: 'release', label: 'Answer in iTerm ↗' }]
  return [
    { id: 'once', label: 'Yes', primary: true },
    ...(r.canAlways ? [{ id: 'always', label: 'Always' }] : []),
    { id: 'reject', label: 'No' },
    { id: 'release', label: 'Answer in terminal ↗' },
  ]
}

export function requestToPending(r: WireRequest): PendingRequest {
  if (r.kind === 'question') {
    return {
      id: r.id,
      kind: 'question',
      title: r.questions?.[0]?.question ?? r.title,
      detail: r.detail,
      choices: [{ id: 'release', label: 'Answer in terminal ↗' }],
      questions: r.questions,
      askedAt: r.askedAt,
    }
  }
  return { id: r.id, kind: 'approval', title: r.title, detail: r.detail, choices: approvalChoices(r), askedAt: r.askedAt }
}

const WHO: Record<AgentId, string> = { claude: 'Claude Code', opencode: 'OpenCode', antigravity: 'Antigravity', hermes: 'Hermes' }

/**
 * The engine's sessions with its waiting requests attached, before the notch groups and sorts
 * them (they order by pending.length). A request whose session the engine has not reported
 * gets a row of its own, named by who is asking. Never mutates its inputs.
 */
export function attachRequests(sessions: NotchSession[], requests: WireRequest[]): NotchSession[] {
  const out = sessions.map((s) => ({ ...s, pending: [...s.pending] }))
  for (const r of requests) {
    const agent: AgentKind = r.agent
    let s = out.find((x) => x.id === `${agent}:${r.sessionId}`)
    if (!s) {
      s = { id: `aw:${r.id}`, agent, source: 'user', name: WHO[r.agent], folder: r.cwd || undefined, state: 'asks', pending: [], startedAt: r.askedAt, updatedAt: r.askedAt }
      out.push(s)
    }
    s.pending.push(requestToPending(r))
    s.state = 'asks'
    s.updatedAt = Math.max(s.updatedAt, r.askedAt)
  }
  for (const s of out) s.pending.sort((a, b) => a.askedAt - b.askedAt)
  return out
}

/**
 * This app runs the WatchEngine alone. OpenCode v2 is watched by the daemon's OpencodeWatch (its
 * events come from the user's service, not the hook socket), so here OpenCode is never "built in".
 */
export function standaloneStatus(s: WireStatus): WireStatus {
  return { ...s, opencode: { ...s.opencode, installed: 'not_running', note: 'OpenCode is watched only inside Yuri' } }
}

export function statusToHost(s: WireStatus): Record<AgentId, HostAgentStatus> {
  const out = {} as Record<AgentId, HostAgentStatus>
  for (const id of AGENT_IDS) {
    const e = s[id]
    out[id] = {
      installed: e.installed,
      detected: e.detected,
      ...(e.version ? { version: e.version } : {}),
      capabilities: { ...(e.capabilities ?? WATCH_ONLY), reachYuri: false },
    }
  }
  return out
}

export function planToHost(p: WirePlan): { summary: string[]; alreadyInstalled: boolean } {
  return { summary: p.summary, alreadyInstalled: p.alreadyInstalled }
}
