import { create } from 'zustand'

interface RunDrawerState {
  taskId: string | null
  open: (taskId: string) => void
  close: () => void
}

export const useRunDrawerStore = create<RunDrawerState>((set) => ({
  taskId: null,
  open: (taskId) => set({ taskId }),
  close: () => set({ taskId: null }),
}))
