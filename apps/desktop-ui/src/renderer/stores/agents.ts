import { create } from 'zustand'

/** One entry of the daemon's agent registry (shared-types KNOWN_AGENTS). Sent
 *  with the settings, so an agent added later appears in Settings without a
 *  renderer change. */
export interface KnownAgent {
  id: string
  label: string
  description: string
  takesModel: boolean
  defaultModel?: string
}

export interface AgentSettings {
  enabled: boolean
  model?: string
}

export type AgyHookStatus = 'installed' | 'not_installed' | 'outdated'

/** The daemon's `agy_hook_status` (Antigravity "ask before it runs commands"), validated. Null on junk. */
export function parseAgyHookStatus(p: Record<string, unknown>): { status: AgyHookStatus; summary: string[] } | null {
  const st = p.status
  if (st !== 'installed' && st !== 'not_installed' && st !== 'outdated') return null
  const plan = p.plan as { summary?: unknown } | undefined
  const summary = Array.isArray(plan?.summary) ? plan.summary.filter((l): l is string => typeof l === 'string') : []
  return { status: st, summary }
}

interface AgentsState {
  known: KnownAgent[]
  agents: Record<string, AgentSettings>
  /** False until the daemon's first agents_config — the section shows nothing it does not know. */
  loaded: boolean
  set: (known: KnownAgent[], agents: Record<string, AgentSettings>) => void
  /** Antigravity approvals hook: null until the daemon's first agy_hook_status. */
  agyHook: { status: AgyHookStatus; summary: string[] } | null
  setAgyHook: (p: Record<string, unknown>) => void
}

export const useAgentsStore = create<AgentsState>((set) => ({
  known: [],
  agents: {},
  loaded: false,
  set: (known, agents) => set({ known, agents, loaded: true }),
  agyHook: null,
  setAgyHook: (p) => {
    const next = parseAgyHookStatus(p)
    if (next) set({ agyHook: next })
  },
}))
