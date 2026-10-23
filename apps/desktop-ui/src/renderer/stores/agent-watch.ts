import { create } from 'zustand'
import type { AgentCapabilities, NotchSession, RequestQuestion } from '@yuri/agent-watch'

// The renderer's view of the notch's agent watching (daemon notch/agent-watch.ts). The
// node-only half of @yuri/agent-watch cannot be bundled here, so the wire shapes are
// restated, and only as much of them as the UI reads.

export type WatchedAgentId = 'claude' | 'opencode' | 'antigravity' | 'hermes'
export const WATCHED_AGENTS: readonly WatchedAgentId[] = ['claude', 'opencode', 'antigravity', 'hermes']

export interface AgentWatchStatusEntry {
  /** OpenCode v2 needs no hook: built-in while the user's service is up, else not_running / unsupported. */
  installed: 'installed' | 'not_installed' | 'outdated' | 'built-in' | 'not_running' | 'unsupported'
  detected: boolean
  version?: string
  /** One line for the row (OpenCode: why its watch is down or degraded). */
  note?: string
  /** OpenCode: our old v1 plugin file is still on disk. */
  oldPlugin?: boolean
  /** What the notch can do with this agent (daemon capabilitiesFor); absent from an older daemon. */
  capabilities?: AgentCapabilities
  /** The agent's "Reach Yuri" MCP entry (claude/opencode only). */
  reachYuri?: 'installed' | 'not_installed' | 'outdated'
}
export type ItermStatus = 'granted' | 'denied' | 'unknown'
export type AgentWatchStatus = Record<WatchedAgentId, AgentWatchStatusEntry>

export interface InstallPlanUI {
  file: string
  alreadyInstalled: boolean
  summary: string[]
  blocked?: boolean
  blockedReason?: string
}

/** A question the user's agent asked and is waiting on (the `agent_question` message). */
export interface WatchedRequestUI {
  id: string
  agent: WatchedAgentId
  who: string
  sessionId: string
  cwd?: string
  kind: 'question'
  title: string
  detail?: string
  canAnswer: boolean
  canAlways: boolean
  questions?: RequestQuestion[]
  askedAt: number
}

/** What the user can ask the daemon to do to an agent session (daemon notch/actions.ts AgentAction). */
export type AgentActionUI =
  | { type: 'send'; sessionKey: string; text: string; anyway?: boolean }
  | { type: 'start'; agent: WatchedAgentId; cwd: string }
  | { type: 'resume'; sessionKey: string }
  /** A past session from the Recent tab (not in the live list), pinned by id and folder. */
  | { type: 'resume'; past: { agent: WatchedAgentId; sessionId: string; cwd: string } }
  | { type: 'handoff'; fromKey: string; toAgent: WatchedAgentId; cwd?: string }

/** An action waiting for its exact yes (expires after 60 s, daemon side). */
export interface PendingActionUI {
  id: string
  action: AgentActionUI
  summary: string
  /** The exact text a send would type. */
  text?: string
  /** `voice`: proposed by voice — owned by no window, so every notch window shows its strip. */
  origin?: 'voice' | 'notch'
  createdAt: number
  expiresAt: number
}

export type ActionFailReason = 'expired' | 'used' | 'unknown' | 'disabled' | 'gone' | 'typing' | 'denied' | 'not_supported' | 'failed' | 'refused'

/** How an action (or a focus) ended; `action` is what it was, when known (for "Send anyway"). */
export interface ActionResultUI {
  id?: string
  ok: boolean
  reason?: ActionFailReason
  message: string
  action?: AgentActionUI
}

export interface TranscriptEntryUI {
  role: 'user' | 'assistant' | 'tool'
  text: string
  tool?: string
  diff?: { file: string; before?: string; after?: string }
  at?: number
}

/** A question an agent put to the user through Yuri's MCP (no voice session, or still waiting). */
export interface AgentAskUI { id: string; agent: string; question: string }

export interface ReachResultUI { agent: string; action: 'install' | 'remove'; ok: boolean; message: string }

/** A past session (daemon `agent_recent`), newest first. */
export interface RecentSessionUI {
  agent: WatchedAgentId
  sessionId: string
  title: string
  cwd?: string
  updatedAt: number
}

export interface VoiceOwnerUI {
  ownerId: string | null
  people: Array<{ id: string; displayName: string; lastSeen?: number }>
}

function sameOwner(a: VoiceOwnerUI | null, b: VoiceOwnerUI): boolean {
  return !!a && a.ownerId === b.ownerId && a.people.length === b.people.length
    && a.people.every((p, i) => p.id === b.people[i].id && p.displayName === b.people[i].displayName && p.lastSeen === b.people[i].lastSeen)
}

interface AgentWatchState {
  /** The user's own sessions, as the daemon sent them (pending is always empty here). */
  sessions: NotchSession[]
  status: AgentWatchStatus | null
  questions: Record<string, WatchedRequestUI>
  plans: Partial<Record<WatchedAgentId, InstallPlanUI>>
  owner: VoiceOwnerUI | null
  iterm: ItermStatus
  pendingActions: Record<string, PendingActionUI>
  /** Every action seen lately, kept after it resolves so a late result can still name its action. */
  seenActions: Record<string, AgentActionUI>
  lastProposed: AgentActionUI | null
  lastResult: ActionResultUI | null
  asks: Record<string, AgentAskUI>
  transcripts: Record<string, TranscriptEntryUI[]>
  /** null = the daemon has no plan (no endpoint / agent can't reach Yuri). */
  reachPlans: Partial<Record<WatchedAgentId, InstallPlanUI | null>>
  reachResult: ReachResultUI | null
  recent: RecentSessionUI[]
  setSessions: (s: NotchSession[]) => void
  setStatus: (s: AgentWatchStatus, iterm?: ItermStatus) => void
  setPlan: (agent: WatchedAgentId, plan: InstallPlanUI) => void
  addQuestion: (q: WatchedRequestUI) => void
  resolveQuestion: (id: string) => void
  clearQuestions: () => void
  setOwner: (o: VoiceOwnerUI) => void
  clearPlan: (agent: WatchedAgentId) => void
  addPendingAction: (p: PendingActionUI) => void
  /** agent_action_resolved: the pending one is gone; record how it ended. */
  resolveAction: (r: { id: string; ok: boolean; reason?: ActionFailReason; message: string }) => void
  /** agent_action_result (answer to propose / confirm / cancel / focus). */
  setActionResult: (r: { id?: string; ok: boolean; reason?: ActionFailReason; message: string; pending?: PendingActionUI }) => void
  /** The UI is about to propose this; clears the last outcome. */
  setProposed: (a: AgentActionUI) => void
  clearActionsAndAsks: () => void
  addAsk: (a: AgentAskUI) => void
  resolveAsk: (id: string) => void
  setTranscript: (sessionKey: string, entries: TranscriptEntryUI[]) => void
  setReachPlan: (agent: WatchedAgentId, plan: InstallPlanUI | null) => void
  clearReachPlan: (agent: WatchedAgentId) => void
  setReachResult: (r: ReachResultUI) => void
  setRecent: (rows: RecentSessionUI[]) => void
  reset: () => void
}

const SEEN_CAP = 20
const INITIAL = {
  sessions: [] as NotchSession[],
  status: null as AgentWatchStatus | null,
  questions: {} as Record<string, WatchedRequestUI>,
  plans: {} as Partial<Record<WatchedAgentId, InstallPlanUI>>,
  owner: null as VoiceOwnerUI | null,
  iterm: 'unknown' as ItermStatus,
  pendingActions: {} as Record<string, PendingActionUI>,
  seenActions: {} as Record<string, AgentActionUI>,
  lastProposed: null as AgentActionUI | null,
  lastResult: null as ActionResultUI | null,
  asks: {} as Record<string, AgentAskUI>,
  transcripts: {} as Record<string, TranscriptEntryUI[]>,
  reachPlans: {} as Partial<Record<WatchedAgentId, InstallPlanUI | null>>,
  reachResult: null as ReachResultUI | null,
  recent: [] as RecentSessionUI[],
}

function remember(seen: Record<string, AgentActionUI>, p: PendingActionUI): Record<string, AgentActionUI> {
  const next = { ...seen, [p.id]: p.action }
  const keys = Object.keys(next)
  for (const k of keys.slice(0, Math.max(0, keys.length - SEEN_CAP))) delete next[k]
  return next
}

export const useAgentWatchStore = create<AgentWatchState>((set) => ({
  ...INITIAL,
  setSessions: (sessions) => set({ sessions }),
  setStatus: (status, iterm) => set({ status, iterm: iterm ?? 'unknown' }),
  setPlan: (agent, plan) => set((s) => ({ plans: { ...s.plans, [agent]: plan } })),
  addQuestion: (q) => set((s) => ({ questions: { ...s.questions, [q.id]: q } })),
  resolveQuestion: (id) => set((s) => {
    const { [id]: _gone, ...questions } = s.questions
    return { questions }
  }),
  clearQuestions: () => set({ questions: {} }),
  // An identical reply keeps the same object: a re-render here would re-ask and loop.
  setOwner: (owner) => set((s) => (sameOwner(s.owner, owner) ? s : { owner })),
  clearPlan: (agent) => set((s) => {
    const { [agent]: _gone, ...plans } = s.plans
    return { plans }
  }),
  addPendingAction: (p) => set((s) => ({
    pendingActions: { ...s.pendingActions, [p.id]: p },
    seenActions: remember(s.seenActions, p),
  })),
  resolveAction: (r) => set((s) => {
    const { [r.id]: _gone, ...pendingActions } = s.pendingActions
    const action = s.pendingActions[r.id]?.action ?? s.seenActions[r.id]
    return { pendingActions, lastResult: { id: r.id, ok: r.ok, reason: r.reason, message: r.message, ...(action ? { action } : {}) } }
  }),
  setActionResult: (r) => set((s) => {
    const seenActions = r.pending ? remember(s.seenActions, r.pending) : s.seenActions
    const action = (r.id ? s.pendingActions[r.id]?.action ?? s.seenActions[r.id] : undefined) ?? r.pending?.action ?? s.lastProposed ?? undefined
    return {
      seenActions,
      ...(r.pending ? { pendingActions: { ...s.pendingActions, [r.pending.id]: r.pending } } : {}),
      lastResult: { ...(r.id ?? r.pending?.id ? { id: r.id ?? r.pending?.id } : {}), ok: r.ok, reason: r.reason, message: r.message, ...(action ? { action } : {}) },
    }
  }),
  setProposed: (action) => set({ lastProposed: action, lastResult: null }),
  clearActionsAndAsks: () => set({ pendingActions: {}, asks: {} }),
  addAsk: (a) => set((s) => ({ asks: { ...s.asks, [a.id]: a } })),
  resolveAsk: (id) => set((s) => {
    const { [id]: _gone, ...asks } = s.asks
    return { asks }
  }),
  setTranscript: (sessionKey, entries) => set((s) => ({ transcripts: { ...s.transcripts, [sessionKey]: entries } })),
  setReachPlan: (agent, plan) => set((s) => ({ reachPlans: { ...s.reachPlans, [agent]: plan } })),
  clearReachPlan: (agent) => set((s) => {
    const { [agent]: _gone, ...reachPlans } = s.reachPlans
    return { reachPlans }
  }),
  setReachResult: (reachResult) => set({ reachResult }),
  setRecent: (recent) => set({ recent }),
  reset: () => set({ ...INITIAL }),
}))

/** Oldest first; the one nearest its expiry is shown first. */
export function pendingActionList(s: Pick<AgentWatchState, 'pendingActions'>): PendingActionUI[] {
  return Object.values(s.pendingActions).sort((a, b) => a.createdAt - b.createdAt)
}

/** Oldest first, like approvals. */
export function pendingQuestions(s: Pick<AgentWatchState, 'questions'>): WatchedRequestUI[] {
  return Object.values(s.questions).sort((a, b) => a.askedAt - b.askedAt)
}
