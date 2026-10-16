import { create } from 'zustand'

export type GateMode = 'classifier' | 'wakeword' | 'continuous'
export type BargeInMode = 'auto' | 'on' | 'off'

export interface EngagementConfig {
  gateEnabled: boolean
  gateMode: GateMode
  windowMs: number
  bargeIn?: BargeInMode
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

/** Mirrors isContinuousGate in @yuri/shared-types (the renderer does not depend on it). */
export function isContinuousGate(cfg: Pick<EngagementConfig, 'gateEnabled' | 'gateMode'>): boolean {
  return cfg.gateEnabled !== false && cfg.gateMode === 'continuous'
}

interface EngagementState {
  config: EngagementConfig
  setConfig: (config: EngagementConfig) => void
}

export const useEngagementStore = create<EngagementState>((set) => ({
  config: DEFAULT,
  setConfig: (config) => set({ config }),
}))
