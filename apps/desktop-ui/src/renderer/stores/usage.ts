import { create } from 'zustand'

export interface ModelUsageEntry {
  provider: string
  model: string
  role?: string
  requests: number
  tokensIn: number
  tokensOut: number
  errors: number
  /** Known daily request limit, or null if unknown/unmetered. */
  limit: number | null
  lastUsedAt: number | null
  lastErrorAt: number | null
}

export interface OmniRouteAccount {
  provider: string
  name: string
  active: boolean
  status: string
  backoffLevel: number
}

export interface GeminiKeyHealth {
  index: number
  masked: string
  primary: boolean
  coolingModels: string[]
}

export interface UsageSnapshot {
  day: string
  timeZone: string
  /** Epoch ms until which cheap Gemini models are in quota cooldown (0 = not cooling). */
  cooldownUntil: number
  models: ModelUsageEntry[]
  omniroute?: { reachable: boolean; accounts: OmniRouteAccount[] }
  geminiKeys?: GeminiKeyHealth[]
}

interface UsageState {
  snapshot: UsageSnapshot | null
  setSnapshot: (s: UsageSnapshot) => void
  upsertEntry: (e: ModelUsageEntry) => void
}

function keyOf(e: { provider: string; model: string }): string {
  return `${e.provider}/${e.model}`
}

export const useUsageStore = create<UsageState>((set) => ({
  snapshot: null,
  setSnapshot: (s) => set({ snapshot: s }),
  upsertEntry: (e) =>
    set((st) => {
      if (!st.snapshot) {
        return { snapshot: { day: '', timeZone: '', cooldownUntil: 0, models: [e] } }
      }
      const models = [...st.snapshot.models]
      const idx = models.findIndex((m) => keyOf(m) === keyOf(e))
      if (idx >= 0) models[idx] = e
      else models.push(e)
      return { snapshot: { ...st.snapshot, models } }
    }),
}))
