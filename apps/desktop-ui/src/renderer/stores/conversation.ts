import { create } from 'zustand'

export interface ConversationMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: number
}

export interface CurrentSpeaker {
  id: string
  displayName: string | null
  isNew: boolean
}

interface ConversationState {
  messages: ConversationMessage[]
  partialText: string | null
  userTranscript: string
  yuriTranscript: string
  /** Whether Yuri is actively engaged (will respond) or just listening passively. */
  engagement: 'engaged' | 'passive'
  /** Who Yuri currently believes she's speaking with. */
  currentSpeaker: CurrentSpeaker | null
  addMessage: (msg: ConversationMessage) => void
  updatePartial: (text: string) => void
  clearPartial: () => void
  setUserTranscript: (text: string) => void
  setYuriTranscript: (text: string) => void
  setEngagement: (state: 'engaged' | 'passive') => void
  setCurrentSpeaker: (speaker: CurrentSpeaker | null) => void
  clearMessages: () => void
}

export const useConversationStore = create<ConversationState>((set) => ({
  messages: [],
  partialText: null,
  userTranscript: '',
  yuriTranscript: '',
  engagement: 'passive',
  currentSpeaker: null,

  addMessage: (msg) => set((state) => ({
    messages: [...state.messages, msg],
  })),

  updatePartial: (text) => set({ partialText: text }),

  clearPartial: () => set({ partialText: null }),

  setUserTranscript: (userTranscript) => set({ userTranscript }),

  setYuriTranscript: (yuriTranscript) => set({ yuriTranscript }),

  setEngagement: (engagement) => set({ engagement }),

  setCurrentSpeaker: (currentSpeaker) => set({ currentSpeaker }),

  clearMessages: () => set({ messages: [], partialText: null, userTranscript: '', yuriTranscript: '', engagement: 'passive', currentSpeaker: null }),
}))
