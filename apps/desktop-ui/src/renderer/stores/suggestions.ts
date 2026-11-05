import { create } from 'zustand'
import { addSuggestion, markRated, resolveSuggestion, type SuggestionUI } from '../lib/suggestions'

/** Yuri's proactive offers (daemon `suggestion` / `suggestion_resolved`), filled by the socket. */
interface SuggestionsStore {
  list: SuggestionUI[]
  add: (s: SuggestionUI) => void
  resolve: (id: string) => void
  rated: (id: string) => void
}

export const useSuggestionsStore = create<SuggestionsStore>((set) => ({
  list: [],
  add: (s) => set((st) => ({ list: addSuggestion(st.list, s) })),
  resolve: (id) => set((st) => ({ list: resolveSuggestion(st.list, id) })),
  rated: (id) => set((st) => ({ list: markRated(st.list, id) })),
}))
