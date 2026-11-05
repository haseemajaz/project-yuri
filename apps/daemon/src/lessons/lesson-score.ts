// Deterministic lesson ranking — a model never scores.
//
// The formula itself (`lessonScore`, `isSuperseded`) lives beside the lesson
// store in @yuri/memory-engine, so `topLessons` and this module rank with one
// function instead of drifting; this is the daemon-side surface the prompt
// block and consolidator compose from.
import { isSuperseded, lessonScore, type StoredLesson } from '@yuri/memory-engine';

export { isSuperseded, lessonScore };

export interface RankedLesson {
  lesson: StoredLesson;
  score: number;
}

/**
 * Rank lessons best first (ties: the newer, then the higher id). Superseded
 * rows are history and drop out; low scores stay, ranked last — callers slice
 * or filter as their view needs.
 */
export function scoreLessons(rows: StoredLesson[], now: number): RankedLesson[] {
  return rows
    .filter((l) => !isSuperseded(l))
    .map((l) => ({ lesson: l, score: lessonScore(l, now) }))
    .sort((a, b) => b.score - a.score || b.lesson.ts - a.lesson.ts || b.lesson.id - a.lesson.id);
}
