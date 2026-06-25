import { create } from 'zustand'

export interface ChatTurn {
  role: 'user' | 'assistant'
  content: string
  ts: number
}

export interface ChatSession {
  id: string
  startedAt: number
  endedAt: number | null
  summary: string | null
  messages: ChatTurn[]
}

interface ChatHistoryState {
  sessions: ChatSession[]
  loaded: boolean
  setSessions: (sessions: ChatSession[]) => void
}

export const useChatHistoryStore = create<ChatHistoryState>((set) => ({
  sessions: [],
  loaded: false,
  setSessions: (sessions) => set({ sessions, loaded: true }),
}))
