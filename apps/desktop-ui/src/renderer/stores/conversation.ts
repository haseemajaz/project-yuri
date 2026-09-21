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

/** How many committed turns the dock keeps. The full history lives in the
 *  daemon's SQLite and is browsable from the Conversation view — this is the
 *  live thread, not the archive. */
const CAP = 120

interface ConversationState {
  /** The committed thread the dock renders: everything that has been said, in
   *  order. A turn is committed when the other speaker starts, which is the
   *  only signal the live session gives us that one has finished. */
  messages: ConversationMessage[]
  partialText: string | null
  /** What is being said RIGHT NOW by each side. Rendered as the tail of the
   *  thread and cleared into `messages` on the next flip. */
  userTranscript: string
  yuriTranscript: string
  /** Whether Yuri is actively engaged (will respond) or just listening passively. */
  engagement: 'engaged' | 'passive'
  /** Who Yuri currently believes she's speaking with. */
  currentSpeaker: CurrentSpeaker | null
  addMessage: (msg: ConversationMessage) => void
  updatePartial: (text: string) => void
  clearPartial: () => void
  /** A delta of the user's speech. `replace` is for a typed message, which
   *  arrives whole and has already been echoed by the sending window. */
  pushUserText: (text: string, replace?: boolean) => void
  /** A delta of Yuri's speech. */
  pushYuriText: (text: string) => void
  setUserTranscript: (text: string) => void
  setYuriTranscript: (text: string) => void
  setEngagement: (state: 'engaged' | 'passive') => void
  setCurrentSpeaker: (speaker: CurrentSpeaker | null) => void
  clearMessages: () => void
}

function commit(
  messages: ConversationMessage[],
  role: ConversationMessage['role'],
  content: string,
): ConversationMessage[] {
  const text = content.trim()
  if (!text) return messages
  const next = [...messages, { id: crypto.randomUUID(), role, content: text, timestamp: Date.now() }]
  return next.length > CAP ? next.slice(-CAP) : next
}

export const useConversationStore = create<ConversationState>((set) => ({
  messages: [],
  partialText: null,
  userTranscript: '',
  yuriTranscript: '',
  engagement: 'passive',
  currentSpeaker: null,

  addMessage: (msg) => set((state) => ({ messages: commit(state.messages, msg.role, msg.content) })),

  updatePartial: (text) => set({ partialText: text }),
  clearPartial: () => set({ partialText: null }),

  // The speaker flipping is what ends a turn: the live session streams deltas
  // and never says "that was the end of it". Committing Yuri's line the moment
  // the user starts talking is both correct and what a reader expects to see.
  pushUserText: (text, replace = false) => set((s) => ({
    messages: commit(s.messages, 'assistant', s.yuriTranscript),
    yuriTranscript: '',
    userTranscript: replace ? text : (s.userTranscript ? `${s.userTranscript} ${text}` : text),
  })),

  pushYuriText: (text) => set((s) => ({
    messages: commit(s.messages, 'user', s.userTranscript),
    userTranscript: '',
    yuriTranscript: s.yuriTranscript ? `${s.yuriTranscript} ${text}` : text,
  })),

  setUserTranscript: (userTranscript) => set({ userTranscript }),
  setYuriTranscript: (yuriTranscript) => set({ yuriTranscript }),

  setEngagement: (engagement) => set({ engagement }),
  setCurrentSpeaker: (currentSpeaker) => set({ currentSpeaker }),

  clearMessages: () => set({
    messages: [], partialText: null, userTranscript: '', yuriTranscript: '',
    engagement: 'passive', currentSpeaker: null,
  }),
}))
