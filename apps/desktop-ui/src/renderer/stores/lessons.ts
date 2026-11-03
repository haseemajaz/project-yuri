import { create } from 'zustand'

/** One active lesson as the daemon sends it (`lessons_state`, join snapshot + on every change). */
export interface LessonUI {
  id: number
  text: string
  source: 'spoken' | 'ui' | 'implicit'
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

interface LessonsStore {
  lessons: LessonUI[] | null
  set: (raw: unknown) => void
}

export const useLessonsStore = create<LessonsStore>((set) => ({
  lessons: null,
  set: (raw) => set({ lessons: Array.isArray(raw) ? raw.filter(isLesson) : [] }),
}))
