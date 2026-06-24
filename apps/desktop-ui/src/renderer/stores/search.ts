import { create } from 'zustand'

export interface WebSearchResult {
  query: string
  timestamp: number
  summary: string
}

interface SearchState {
  results: WebSearchResult[]
  addResult: (result: WebSearchResult) => void
  clearResults: () => void
}

export const useSearchStore = create<SearchState>((set) => ({
  results: [],

  addResult: (result) => set((s) => ({
    results: [result, ...s.results],
  })),

  clearResults: () => set({ results: [] }),
}))
