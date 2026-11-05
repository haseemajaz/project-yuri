import { describe, it, expect } from 'vitest';
import type { StoredLesson } from '@yuri/memory-engine';
import { scoreLessons, lessonScore, isSuperseded } from './lesson-score';

const DAY = 86_400_000;
/** A fixed "now" so every decay value below is deterministic. */
const NOW = 2_000_000_000_000;

const lesson = (over: Partial<StoredLesson>): StoredLesson => ({
  id: 1,
  text: 'a lesson',
  source: 'spoken',
  ts: NOW,
  status: 'active',
  helpful: 0,
  not_helpful: 0,
  ...over,
});

describe('lesson-score', () => {
  it('scores help×2 with recency decay: fresh, −1 per full month past 30 d, floored at 0', () => {
    const twicedHelpful = { helpful: 2, not_helpful: 0 };
    expect(lessonScore({ ...twicedHelpful, ts: NOW }, NOW)).toBe(5);
    expect(lessonScore({ ...twicedHelpful, ts: NOW - 29 * DAY }, NOW)).toBe(5);
    expect(lessonScore({ ...twicedHelpful, ts: NOW - 30 * DAY }, NOW)).toBe(4);
    expect(lessonScore({ ...twicedHelpful, ts: NOW - 59 * DAY }, NOW)).toBe(4);
    expect(lessonScore({ ...twicedHelpful, ts: NOW - 61 * DAY }, NOW)).toBe(3);
    expect(lessonScore({ ...twicedHelpful, ts: NOW - 150 * DAY }, NOW)).toBe(0);
  });

  it('floors at 0, so purely negative feedback cannot buy more decay', () => {
    expect(lessonScore({ helpful: 1, not_helpful: 3, ts: NOW }, NOW)).toBe(0);
  });

  it('weights occurrences (a repeated lesson outranks a bare one)', () => {
    expect(lessonScore({ helpful: 0, not_helpful: 0, ts: NOW }, NOW)).toBe(1);
    expect(lessonScore({ helpful: 0, not_helpful: 0, occurrences: 3, ts: NOW }, NOW)).toBe(3);
  });

  it('reports supersession', () => {
    expect(isSuperseded(lesson({ status: 'superseded' }))).toBe(true);
    expect(isSuperseded(lesson({ status: 'active' }))).toBe(false);
    expect(isSuperseded(lesson({ status: undefined as unknown as string }))).toBe(false);
  });

  it('ranks best first, ties by recency, superseded dropped, low scores kept at the bottom', () => {
    const newer = lesson({ id: 11, helpful: 2, ts: NOW - DAY });
    expect(lessonScore(newer, NOW)).toBe(5);
    const older = lesson({ id: 12, helpful: 2, ts: NOW - 2 * DAY });
    expect(lessonScore(older, NOW)).toBe(5);
    const stale = lesson({ id: 13, ts: NOW - 40 * DAY });
    const superseded = lesson({ id: 14, status: 'superseded', ts: NOW, helpful: 2 });
    const panned = lesson({ id: 15, not_helpful: 3, ts: NOW - DAY });

    const ranked = scoreLessons([older, superseded, panned, stale, newer], NOW);
    // Superseded (id 14) is history and never ranks. 11 and 12 tie at 5, the
    // newer first; panned and stale both floor at 0, so the same tie-break puts
    // the 1-day-old panned ahead of the 40-day-old stale rather than dropping it.
    expect(ranked.map((r) => r.lesson.id)).toEqual([11, 12, 15, 13]);
    expect(ranked.map((r) => r.score)).toEqual([5, 5, 0, 0]);
    expect(ranked.map((r) => r.lesson.id)).not.toContain(14);
  });
});
