import { create } from 'zustand'

export interface ToolCallLog {
  id: string
  name: string
  args: Record<string, unknown>
  timestamp: number
  status: 'pending' | 'success' | 'failed'
  result?: unknown
  /** When the call reached a terminal status (for the activity banner's fade-out). */
  endedAt?: number
}

interface ToolsState {
  logs: ToolCallLog[]
  addLog: (log: ToolCallLog) => void
  updateLog: (id: string, updates: Partial<ToolCallLog>) => void
  clearLogs: () => void
}

export const useToolsStore = create<ToolsState>((set) => ({
  logs: [],

  addLog: (log) => set((s) => ({
    logs: [log, ...s.logs],
  })),

  updateLog: (id, updates) => set((s) => ({
    logs: s.logs.map((l) => l.id === id ? { ...l, ...updates } : l),
  })),

  clearLogs: () => set({ logs: [] }),
}))
