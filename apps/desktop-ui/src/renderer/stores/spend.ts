import { create } from 'zustand'

/** Mirrors apps/daemon/src/spend/ledger.ts — the renderer never imports daemon code. */
export type SpendSource = 'think' | 'job' | 'routine' | 'delegated' | 'brain-job' | 'judge'

export interface SpendSourceRow {
  source: SpendSource
  agent: string
  runs: number
  costUsd: number
  tokens: number
  unpriced: number
}

export interface SpendTop {
  refId: string
  label: string
  source: SpendSource
  agent?: string
  costUsd: number
}

export interface SpendPeriod {
  costUsd: number
  tokens: number
  unpriced: number
  bySource: SpendSourceRow[]
  top: SpendTop[]
  geminiTokens: number
}

export interface SpendState {
  day: string
  budgetUsd: number | null
  today: SpendPeriod
  week: SpendPeriod
  days: { day: string; costUsd: number }[]
  usualDayUsd: number | null
}

export type SpendWindow = 'day' | 'week'

interface SpendStore {
  state: SpendState | null
  open: boolean
  period: SpendWindow
  setState: (s: SpendState) => void
  setOpen: (open: boolean) => void
  setPeriod: (p: SpendWindow) => void
}

export const useSpendStore = create<SpendStore>((set) => ({
  state: null,
  open: false,
  period: 'day',
  setState: (state) => set({ state }),
  setOpen: (open) => set({ open }),
  setPeriod: (period) => set({ period }),
}))
