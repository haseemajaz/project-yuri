import type { HookCall } from '../hook-server.js'
import type { InstallPlan } from '../json-hooks.js'
import type { AgentCapabilities, WatchedAgentName } from '../../types.js'

export type WatchedAgent = WatchedAgentName
export interface AgentQuestion { question: string; header?: string; options: string[]; multiSelect: boolean }
export type AgentEvent =
  | { kind: 'session'; sessionId: string; cwd?: string; state: 'working' | 'idle' | 'waiting' | 'ended'; at: number; term?: string; model?: string }
  | { kind: 'approval'; sessionId: string; cwd?: string; at: number; term?: string; title: string; detail?: string; canAnswer: boolean; canAlways: boolean; nativeId?: string; raw: unknown }
  | { kind: 'question'; sessionId: string; cwd?: string; at: number; term?: string; questions: AgentQuestion[]; nativeId?: string; raw: unknown }
  | { kind: 'resolved'; nativeId: string }
/**
 * A hook agent's install state. OpenCode v2 needs no hook: it is `built-in` while the user's
 * background service is reachable, `not_running` when it is not, and `unsupported` when that
 * service speaks a v2 the watch cannot fully parse.
 */
export type InstallState = 'installed' | 'not_installed' | 'outdated' | 'built-in' | 'not_running' | 'unsupported'
export type Decision = { reply: 'once' | 'always' | 'reject' } | { answers: Record<string, string> } | { release: true }
export interface AgentAdapter {
  agent: WatchedAgent
  /** Static defaults; per-session truth comes from capabilitiesFor(). */
  readonly capabilities: AgentCapabilities
  detect(): Promise<{ installed: boolean; version?: string }>
  plan(home?: string): InstallPlan
  install(home?: string): void
  remove(home?: string): void
  status(home?: string): InstallState
  /**
   * "Reach Yuri": register Yuri's MCP endpoint in the agent's USER-level config. Separate from the hooks
   * (own Install/Remove line). The caller (the daemon) supplies the url and a per-agent bearer token.
   * Optional: only agents that can reach Yuri implement them. The token never appears in plans.
   */
  planReach?(home: string | undefined, url: string): InstallPlan
  installReach?(home: string | undefined, mcp: { url: string; token: string; sameToken?: boolean }): Promise<void>
  removeReach?(home?: string): Promise<void>
  reachStatus?(home: string | undefined, url: string): Promise<'installed' | 'not_installed' | 'outdated'>
  /** Hook payload → events. A payload naming no session gives []. */
  parse(call: HookCall): AgentEvent[]
  /** Immediate response to return to the hook without holding an approval request (e.g. auto-approve). */
  autoResponse?(call: HookCall): unknown | null
  /** What the bridge prints for a decision on a held call (null = nothing). */
  encode(event: AgentEvent, decision: Decision): unknown | null
  /** Model / last activity from the agent's own files. Never throws; null when unknown. */
  readSessionInfo(sessionId: string, cwd?: string, home?: string): { model?: string; updatedAt?: number; contextTokens?: number } | null
}
