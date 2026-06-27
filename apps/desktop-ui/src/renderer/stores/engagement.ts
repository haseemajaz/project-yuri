import { create } from 'zustand'

export interface EngagementConfig {
  gateEnabled: boolean
  gateMode: 'classifier' | 'wakeword'
  windowMs: number
  capturePassive: boolean
  classifierModel?: string
  speakerId: {
    enabled: boolean
    sameSpeakerThreshold: number
    knownPersonThreshold: number
  }
}

const DEFAULT: EngagementConfig = {
  gateEnabled: true,
  gateMode: 'classifier',
  windowMs: 20000,
  capturePassive: true,
  speakerId: { enabled: true, sameSpeakerThreshold: 0.7, knownPersonThreshold: 0.75 },
}

interface EngagementState {
  config: EngagementConfig
  setConfig: (config: EngagementConfig) => void
}

export const useEngagementStore = create<EngagementState>((set) => ({
  config: DEFAULT,
  setConfig: (config) => set({ config }),
}))
