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
    /** Voice match threshold on the speaker model's (ResNet34) scale. */
    matchThreshold?: number
    /** Keep local copies of identified clips in ~/.yuri/voice-clips (14 days). */
    saveClips?: boolean
  }
}

/** Mirror DEFAULT_SPEAKER_THRESHOLD / SPEAKER_THRESHOLD_MIN / _MAX in @yuri/shared-types (change both). */
export const SPEAKER_THRESHOLD = { default: 0.5, min: 0.3, max: 0.75 } as const

const DEFAULT: EngagementConfig = {
  gateEnabled: true,
  gateMode: 'classifier',
  windowMs: 20000,
  capturePassive: true,
  speakerId: { enabled: true, matchThreshold: 0.5 },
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
