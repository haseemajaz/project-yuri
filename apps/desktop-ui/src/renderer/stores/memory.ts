import { create } from 'zustand'

export interface MemoryItem {
  key: string
  value: string
  timestamp: string
}

function loadMemories(): MemoryItem[] {
  try {
    const stored = localStorage.getItem('yuri_memories')
    return stored ? JSON.parse(stored) : []
  } catch {
    return []
  }
}

function saveMemories(memories: MemoryItem[]) {
  try {
    localStorage.setItem('yuri_memories', JSON.stringify(memories))
  } catch {}
}

interface MemoryState {
  memories: MemoryItem[]
  addMemory: (item: MemoryItem) => void
  deleteMemory: (key: string) => void
  purgeMemories: () => void
  setMemories: (memories: MemoryItem[]) => void
}

export const useMemoryStore = create<MemoryState>((set) => ({
  memories: loadMemories(),

  addMemory: (item) => set((s) => {
    const updated = [...s.memories.filter((m) => m.key.toLowerCase() !== item.key.toLowerCase()), item]
    saveMemories(updated)
    return { memories: updated }
  }),

  deleteMemory: (key) => set((s) => {
    const updated = s.memories.filter((m) => m.key !== key)
    saveMemories(updated)
    return { memories: updated }
  }),

  purgeMemories: () => {
    saveMemories([])
    set({ memories: [] })
  },
  setMemories: (memories) => {
    saveMemories(memories)
    set({ memories })
  },
}))
