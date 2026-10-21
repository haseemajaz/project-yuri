// The preload API (`window.agentNotch`) and the state main pushes, shared by main, preload and renderer.
import type { NotchSession, NotchSettings } from '@yuri/agent-watch'
import type { AgentId, WireRequest, WirePlan, WireStatus } from './engineToHost'

export interface EngineState {
  sessions: NotchSession[]
  requests: WireRequest[]
  /** Whether the hook socket is bound; false while another app holds it. */
  bound: boolean
  /** Why it is not (shown nowhere yet beyond the link going down). */
  error?: string
}

export interface NotchLayoutWire { [k: string]: unknown }

export interface AgentNotchApi {
  getState(): Promise<EngineState>
  onState(cb: (s: EngineState) => void): () => void
  getStatus(): Promise<WireStatus>
  getPlan(agent: AgentId): Promise<WirePlan | null>
  install(agent: AgentId): Promise<WireStatus>
  remove(agent: AgentId): Promise<WireStatus>
  answer(id: string, choiceId: string): void
  answerQuestion(id: string, answers: Record<string, string>): void
  getSettings(): Promise<NotchSettings>
  setSettings(patch: Partial<NotchSettings>): Promise<{ settings: NotchSettings; shortcutError?: string }>
  onSettings(cb: (s: NotchSettings) => void): () => void
  getShortcutError(): Promise<string | null>
  // Window plumbing (channels owned by desktop-ui's notch-window.ts, reused as is).
  getLayout(): Promise<unknown>
  onLayout(cb: (l: unknown) => void): () => void
  onCommand(cb: (c: 'toggle' | 'open' | 'fold') => void): () => void
  setInteractive(b: boolean): void
  focus(): void
  blur(): void
}
