import { create } from 'zustand'

/**
 * Whether Yuri's "thinker" can run.
 *
 * The thinker is the user's OWN opencode CLI, driven through its SDK — Yuri does
 * not ship or install it, so their providers, models, agents and MCP config all
 * apply. That makes `not-installed` a genuinely different state from `failed`:
 * one is a one-step install the UI can offer, the other is a fault to report.
 */
export type ThinkerStatus =
  | { state: 'ready'; binary: string | null }
  | { state: 'idle'; binary: string | null }
  | { state: 'not-installed'; binary: null; installUrl: string }
  | { state: 'failed'; binary: string | null; detail?: string }

interface ThinkerState {
  status: ThinkerStatus
  setStatus: (status: ThinkerStatus) => void
}

export const useThinkerStore = create<ThinkerState>((set) => ({
  // Assume idle until the daemon says otherwise: claiming "not installed" before
  // the snapshot arrives would flash a scary, wrong prompt on every connect.
  status: { state: 'idle', binary: null },
  setStatus: (status) => set({ status }),
}))
