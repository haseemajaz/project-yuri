import { create } from 'zustand'

export interface ConversationMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: number
}

interface ConversationState {
  messages: ConversationMessage[]
  partialText: string | null
  userTranscript: string
  yuriTranscript: string
  addMessage: (msg: ConversationMessage) => void
  updatePartial: (text: string) => void
  clearPartial: () => void
  setUserTranscript: (text: string) => void
  setYuriTranscript: (text: string) => void
  clearMessages: () => void
}

export const useConversationStore = create<ConversationState>((set) => ({
  messages: [],
  partialText: null,
  userTranscript: '',
  yuriTranscript: '',

  addMessage: (msg) => set((state) => ({
    messages: [...state.messages, msg],
  })),

  updatePartial: (text) => set({ partialText: text }),

  clearPartial: () => set({ partialText: null }),

  setUserTranscript: (userTranscript) => set({ userTranscript }),

  setYuriTranscript: (yuriTranscript) => set({ yuriTranscript }),

  clearMessages: () => set({ messages: [], partialText: null, userTranscript: '', yuriTranscript: '' }),
}))
