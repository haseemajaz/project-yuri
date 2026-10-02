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

interface AgentsState {
  known: KnownAgent[]
  agents: Record<string, AgentSettings>
  /** False until the daemon's first agents_config — the section shows nothing it does not know. */
  loaded: boolean
  set: (known: KnownAgent[], agents: Record<string, AgentSettings>) => void
}

export const useAgentsStore = create<AgentsState>((set) => ({
  known: [],
  agents: {},
  loaded: false,
  set: (known, agents) => set({ known, agents, loaded: true }),
}))
