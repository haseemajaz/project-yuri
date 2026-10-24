import type { ComponentType } from 'react'
import type { MochiMood } from '../lib/mochi'
import type { UsageSnapshotLike } from './recent'
import type { AgentCapabilities, NotchSession, NotchSettings } from '@yuri/agent-watch'

/**
 * Everything the notch UI knows about the world. The notch components import only this,
 * the agent-watch types and the style tokens — never Yuri's stores or socket — so the
 * notch could run under another host (a standalone app) unchanged. Yuri's
 * implementation is useYuriNotchHost.
 */

/** The voice states the notch draws. Same values as Yuri's DisplayState, kept local on purpose. */
export type VoiceState = 'disconnected' | 'connecting' | 'listening' | 'speaking' | 'watching'

export type LinkState = 'up' | 'connecting' | 'down'

export interface NotchHostYuri {
  state: VoiceState
  /** Which body to draw, still, in the folded ear. */
  body: 'orb' | 'mochi'
  muted: boolean
  toggleVoice(): void
  toggleMute(): void
  /** Her animated body, for the open panel's header only (the folded notch stays still). */
  Avatar: ComponentType<{ size: 'ear' | 'header' | 'stage'; mood?: MochiMood | null }>
}

/** What the install confirm card needs from a plan; `blocked` means Install would refuse (the lines are for the user to paste). */
export interface InstallPlanView { summary: string[]; alreadyInstalled: boolean; blocked?: boolean; blockedReason?: string }

export type WatchAgentId = 'claude' | 'opencode' | 'antigravity' | 'hermes'

export interface WatchAgentStatus {
  /** OpenCode v2 needs no hook: built-in while the user's service is up, else not_running / unsupported. */
  installed: 'installed' | 'not_installed' | 'outdated' | 'built-in' | 'not_running' | 'unsupported'
  detected: boolean
  version?: string
  /** One line for the row (OpenCode: why its watch is down or degraded). */
  note?: string
  /** OpenCode: our old v1 plugin file is still on disk. */
  oldPlugin?: boolean
  /** What the notch can do with this agent; absent from an older daemon (then only watching is assumed). */
  capabilities?: AgentCapabilities
  /** The agent's "Reach Yuri" MCP entry (claude/opencode only). */
  reachYuri?: 'installed' | 'not_installed' | 'outdated'
}

export type ItermStatus = 'granted' | 'denied' | 'unknown'

/** What the user can ask the host to do to an agent session. Every one needs a confirm. */
export type AgentAction =
  | { type: 'send'; sessionKey: string; text: string; anyway?: boolean }
  | { type: 'start'; agent: WatchAgentId; cwd: string }
  | { type: 'resume'; sessionKey: string }
  /** A past session from the Recent tab, pinned by id and folder. */
  | { type: 'resume'; past: { agent: WatchAgentId; sessionId: string; cwd: string } }
  | { type: 'handoff'; fromKey: string; toAgent: WatchAgentId; cwd?: string }

/** An action waiting for its exact yes (60 s). */
export interface PendingAction {
  id: string
  action: AgentAction
  summary: string
  /** The exact text a send would type. */
  text?: string
  /** `voice`: proposed by voice — owned by no window, so every notch window shows its strip. */
  origin?: 'voice' | 'notch'
  createdAt: number
  expiresAt: number
}

export type ActionFailReason = 'expired' | 'used' | 'unknown' | 'disabled' | 'gone' | 'typing' | 'denied' | 'not_supported' | 'failed' | 'refused'

/** How an action (or a focus) ended; `action` is what it was when known. */
export interface ActionResult {
  id?: string
  ok: boolean
  reason?: ActionFailReason
  message: string
  action?: AgentAction
}

export interface TranscriptEntry {
  role: 'user' | 'assistant' | 'tool'
  text: string
  tool?: string
  diff?: { file: string; before?: string; after?: string }
  at?: number
}

/** A question an agent put to the user through Yuri, waiting for a typed reply. */
export interface AgentAsk { id: string; agent: string; question: string }

/** A past session the Recent tab lists (newest first). */
export interface RecentSession { agent: WatchAgentId; sessionId: string; title: string; cwd?: string; updatedAt: number }

export interface ReachResult { agent: string; action: 'install' | 'remove'; ok: boolean; message: string }

/** Watching the user's own agent sessions: what is installed and who "me" is for voice approvals. */
export interface NotchHostAgents {
  /** null until the host has heard (the row shows "checking"). */
  status: Record<WatchAgentId, WatchAgentStatus> | null
  /** What installing would change, once `requestPlan` has been answered. */
  plan(agent: WatchAgentId): InstallPlanView | null
  requestPlan(agent: WatchAgentId): void
  install(agent: WatchAgentId): void
  remove(agent: WatchAgentId): void
  owner: { ownerId: string | null; people: Array<{ id: string; displayName: string }> } | null
  setOwner(id: string | null): void
  /** Whether macOS lets Yuri control iTerm2 ("unknown" until typing is switched on). */
  iterm: ItermStatus
  /** Install / remove the agent's "Reach Yuri" MCP entry; separate from the hooks. */
  reach: {
    /** What installing would change; null = none available (no port, or the agent cannot reach Yuri); undefined = not asked yet. */
    plan(agent: WatchAgentId): InstallPlanView | null | undefined
    requestPlan(agent: WatchAgentId): void
    install(agent: WatchAgentId): void
    remove(agent: WatchAgentId): void
    lastResult: ReachResult | null
  }
  /** Ask again for the voice owner (the settings view calls it on open). */
  refresh(): void
}

export interface NotchHost {
  sessions: NotchSession[]
  link: LinkState
  settings: NotchSettings
  setSettings(patch: Partial<NotchSettings>): Promise<{ shortcutError?: string }>
  /** Why the saved shortcut is not working right now (taken at launch, say), or null. */
  shortcutProblem: string | null
  /** Bring up the full app window. */
  openApp?(): void
  answer(requestId: string, choiceId: string): void
  /** Answer a question card: one chosen label per question text (picks joined); `picks` keeps a multi-select's labels as a list. */
  answerQuestion?(requestId: string, answers: Record<string, string>, picks?: Record<string, string[]>): void
  agents?: NotchHostAgents
  /** Acting on the user's own agent sessions. Absent on a host that cannot (then no controls show). */
  actions?: NotchHostActions
  /** Yuri's Gemini usage for the strip; absent on a host that has none. */
  usage?: { snapshot: UsageSnapshotLike | null; request(): void }
  /** Present when Yuri is the host: her voice and her body. */
  yuri?: NotchHostYuri
  /** Whether Yuri's main window is the focused, visible window (then the notch shows no cue or bubble). False on a host with no main window. */
  mainFocused: boolean
}

/** Confirm-first actions on the user's own sessions, plus what they need to be shown. */
export interface NotchHostActions {
  /** Ask for an action; the daemon answers with a pending one (see `pendingActions`) or a refusal (`lastResult`). */
  proposeAction(action: AgentAction): void
  confirmAction(id: string): void
  cancelAction(id: string): void
  /** Bring the session's iTerm tab forward. Sends no input. */
  focus(sessionKey: string): void
  requestTranscript(sessionKey: string): void
  transcripts: Record<string, TranscriptEntry[]>
  /** Oldest first. */
  pendingActions: PendingAction[]
  /** How the latest action or focus ended (null after a new proposal). */
  lastResult: ActionResult | null
  /** Questions agents asked through Yuri, oldest first. */
  asks: AgentAsk[]
  replyAsk(id: string, text: string): void
  /** Past sessions (Recent tab), newest first; filled by `requestRecent`. */
  recent: RecentSession[]
  requestRecent(): void
  /** Read a past session's transcript (it lands in `transcripts[`${agent}:${sessionId}`]`). */
  requestPastTranscript(past: { agent: WatchAgentId; sessionId: string; cwd: string }): void
}
