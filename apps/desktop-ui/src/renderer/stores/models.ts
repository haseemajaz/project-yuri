import { create } from 'zustand'

export interface ModelsConfig {
  provider: 'gemini'
  primaryModel: string
}

export interface AvailableModels {
  gemini: string[]
}

interface ModelsState {
  config: ModelsConfig | null
  available: AvailableModels
  setConfig: (c: ModelsConfig) => void
  setAvailable: (a: AvailableModels) => void
}

export const useModelsStore = create<ModelsState>((set) => ({
  config: null,
  available: { gemini: [] },
  setConfig: (config) => set({ config }),
  setAvailable: (available) => set({ available }),
}))
