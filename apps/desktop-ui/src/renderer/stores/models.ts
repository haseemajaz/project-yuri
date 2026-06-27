import { create } from 'zustand'

export interface ModelsConfig {
  provider: 'gemini' | 'omniroute'
  primaryModel: string
}

export interface AvailableModels {
  gemini: string[]
  omniroute: string[]
}

interface ModelsState {
  config: ModelsConfig | null
  available: AvailableModels
  setConfig: (c: ModelsConfig) => void
  setAvailable: (a: AvailableModels) => void
}

export const useModelsStore = create<ModelsState>((set) => ({
  config: null,
  available: { gemini: [], omniroute: [] },
  setConfig: (config) => set({ config }),
  setAvailable: (available) => set({ available }),
}))
