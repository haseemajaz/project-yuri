import { create } from 'zustand'
import { classifyContent, isLikelyFilePath, type ShowcaseType } from '../lib/showcase/classifier'

export type ShowcaseDisplayMode = 'modal' | 'docked' | 'minimized'

export interface ShowcaseState {
  isOpen: boolean
  title: string
  content: string
  type: ShowcaseType
  displayMode: ShowcaseDisplayMode
  previousMode: 'modal' | 'docked'
  sourcePath: string | null
  fileError: string | null
  isLoading: boolean

  openShowcase: (title: string, content: string, explicitType?: string) => void
  closeShowcase: () => void
  setDisplayMode: (mode: ShowcaseDisplayMode) => void
  dock: () => void
  undock: () => void
  minimize: () => void
  restore: () => void
}

export const useShowcaseStore = create<ShowcaseState>((set, get) => ({
  isOpen: false,
  title: '',
  content: '',
  type: 'text',
  displayMode: 'modal',
  previousMode: 'modal',
  sourcePath: null,
  fileError: null,
  isLoading: false,

  openShowcase: (title: string, content: string, explicitType?: string) => {
    const rawContent = (content || '').trim()
    const detectedType = classifyContent(rawContent, explicitType)
    const isPath = isLikelyFilePath(rawContent)

    set({
      isOpen: true,
      title: title || (isPath ? rawContent.split('/').pop() || 'Showcase' : 'From Yuri'),
      content: rawContent,
      type: detectedType,
      displayMode: 'modal',
      previousMode: 'modal',
      sourcePath: isPath ? rawContent : null,
      fileError: null,
      isLoading: false,
    })

    // If it's a local data / code / markdown file, try reading it asynchronously so the rich viewer gets the file content
    if (isPath && (detectedType === 'data' || detectedType === 'markdown' || detectedType === 'code' || detectedType === 'text')) {
      const yuriApi = (window as any)?.yuri
      if (yuriApi?.readLocalFile) {
        set({ isLoading: true })
        void yuriApi.readLocalFile(rawContent).then((res: { ok: boolean; content?: string; error?: string }) => {
          if (res?.ok && typeof res.content === 'string') {
            set({ content: res.content, isLoading: false, fileError: null })
          } else if (res?.error) {
            set({ fileError: res.error, isLoading: false })
          } else {
            set({ isLoading: false })
          }
        }).catch((err: any) => {
          set({ fileError: err?.message || String(err), isLoading: false })
        })
      }
    }
  },

  closeShowcase: () => set({ isOpen: false }),

  setDisplayMode: (mode: ShowcaseDisplayMode) => {
    const current = get().displayMode
    set({
      displayMode: mode,
      previousMode: current !== 'minimized' ? current : get().previousMode,
    })
  },

  dock: () => set((s) => ({ displayMode: 'docked', previousMode: s.displayMode !== 'minimized' ? s.displayMode : 'modal' })),

  undock: () => set({ displayMode: 'modal', previousMode: 'modal' }),

  minimize: () => set((s) => ({
    displayMode: 'minimized',
    previousMode: s.displayMode !== 'minimized' ? s.displayMode : 'modal',
  })),

  restore: () => set((s) => ({
    displayMode: s.previousMode || 'modal',
  })),
}))
