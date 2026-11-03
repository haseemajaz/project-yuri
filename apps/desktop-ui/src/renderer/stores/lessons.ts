import { create } from 'zustand'

/** One active lesson as the daemon sends it (`lessons_state`, join snapshot + on every change). */
export interface LessonUI {
  id: number
  text: string
  source: 'spoken' | 'ui' | 'implicit' | 'yuri'
  ts: number
  helpful: number
  not_helpful: number
  /** lesson-store lessonScore: what decides whether it reaches her prompt. */
  score: number
}

const isLesson = (v: unknown): v is LessonUI => {
  const r = v as Record<string, unknown> | null
  return !!r && typeof r.id === 'number' && typeof r.text === 'string' && typeof r.ts === 'number'
}

/** One change Yuri made to her own playbook (daemon `playbook_changes`, last 7 days). */
export interface PlaybookChangeUI {
  id: number
  ts: number
  section: string
  kind: 'append' | 'rewrite'
  revertedAt?: number
}

const isChange = (v: unknown): v is PlaybookChangeUI => {
  const r = v as Record<string, unknown> | null
  return !!r && typeof r.id === 'number' && typeof r.ts === 'number' && typeof r.section === 'string'
}

interface LessonsStore {
  lessons: LessonUI[] | null
  changes: PlaybookChangeUI[]
  set: (raw: unknown) => void
  setChanges: (raw: unknown) => void
}

export const useLessonsStore = create<LessonsStore>((set) => ({
  lessons: null,
  changes: [],
  set: (raw) => set({ lessons: Array.isArray(raw) ? raw.filter(isLesson) : [] }),
  setChanges: (raw) => set({ changes: Array.isArray(raw) ? raw.filter(isChange) : [] }),
}))
