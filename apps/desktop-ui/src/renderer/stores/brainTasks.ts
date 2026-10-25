import { create } from 'zustand'
import type { BrainProgress } from '../lib/brain-progress'

interface BrainTasksStore {
  tasks: BrainProgress[]
  /** The daemon sends the whole list (throttled to 4/s), so this replaces. */
  setTasks: (tasks: BrainProgress[]) => void
}

export const useBrainTasksStore = create<BrainTasksStore>((set) => ({
  tasks: [],
  setTasks: (tasks) => set({ tasks: Array.isArray(tasks) ? tasks : [] }),
}))
