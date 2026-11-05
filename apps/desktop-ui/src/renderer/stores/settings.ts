import { create } from 'zustand'
import type { AgentInfo, BrainSetting } from '../lib/brain-choice'

/**
 * The values that used to be environment variables, owned by ~/.yuri/config.json
 * and edited on the Settings page. Mirrors SettingsDto in @yuri/shared-types
 * (the renderer does not depend on that package).
 */
export interface SettingsConfig {
  server: { port: number; host: string }
  voice: { language: string; voiceName: string; systemPrompt: string }
  thinker: { providerID?: string; modelID?: string }
  /** `ai.brain` as saved; absent = opencode alone (today's setup). */
  brain?: BrainSetting
  opencode: { port?: number }
  /** Ambient awareness: the master switch, and whether browser page addresses are recorded. */
  awareness?: { enabled: boolean; urls: boolean }
}

/** A change sent to the daemon; `opencode.port: null` means "pick one automatically". */
export interface SettingsUpdate {
  server?: Partial<SettingsConfig['server']>
  voice?: Partial<SettingsConfig['voice']>
  thinker?: { providerID?: string; modelID?: string }
  /** `null` clears it (opencode only). */
  brain?: BrainSetting | null
  opencode?: { port?: number | string | null }
  awareness?: { enabled?: boolean; urls?: boolean }
}

interface SettingsState {
  /** null until the daemon has sent them — the page shows nothing rather than guesses. */
  settings: SettingsConfig | null
  /** From the last save: fields the daemon rejected, and what needs a restart. */
  errors: string[]
  restart: string[]
  set: (settings: SettingsConfig, errors?: string[], restart?: string[]) => void
  /** What the user's opencode can run (Settings → Her thinker). null until asked;
   *  `available: false` when opencode can't be reached — the page falls back to text fields. */
  thinkerModels: ThinkerModels | null
  setThinkerModels: (m: ThinkerModels) => void
}

/** The daemon's `thinker_models` answer: opencode's providers (as before) plus every brain's models. */
export interface ThinkerModels { available: boolean; providers: ThinkerProvider[]; agents: AgentInfo[] }

/** Mirrors the daemon's ThinkerProviderModels (brain/thinker-model.ts). */
export interface ThinkerProvider { id: string; name: string; models: Array<{ id: string; name: string }> }

export const useSettingsStore = create<SettingsState>((set) => ({
  settings: null,
  errors: [],
  restart: [],
  set: (settings, errors = [], restart = []) => set({ settings, errors, restart }),
  thinkerModels: null,
  setThinkerModels: (thinkerModels) => set({ thinkerModels }),
}))
