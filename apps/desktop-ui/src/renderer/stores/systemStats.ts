import { create } from 'zustand'
import type { SystemStats } from '../lib/home/system'

/** How many CPU readings the sparkline keeps (one per poll, ~2 min at 3 s). */
const HISTORY = 40

interface SystemStatsStore {
  /** null until the daemon has answered a `get_system_stats`. */
  stats: SystemStats | null
  /** Recent CPU %, oldest first, for the sparkline. */
  cpuHistory: number[]
  setStats: (s: SystemStats) => void
}

export const useSystemStatsStore = create<SystemStatsStore>((set) => ({
  stats: null,
  cpuHistory: [],
  setStats: (stats) => set((st) => {
    // Every window gets every answer (the daemon broadcasts); skip a repeat of the same sample.
    if (st.stats?.at === stats.at) return st
    const pct = stats.cpu.pct
    return { stats, cpuHistory: pct == null ? st.cpuHistory : [...st.cpuHistory, pct].slice(-HISTORY) }
  }),
}))
