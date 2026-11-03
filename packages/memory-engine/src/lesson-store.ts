import { getDb, type DB } from './db';

/** spoken = the user said it; ui = the user's feedback; implicit = how her offers landed;
 *  yuri = she noted it herself (yuri_learn) — never shown as the user's words. */
export type LessonSource = 'spoken' | 'ui' | 'implicit' | 'yuri';
export type LessonStatus = 'active' | 'superseded';

/** One lesson, as persisted. */
export interface StoredLesson {
  id: number;
  text: string;
  source: LessonSource;
  ts: number;
  status: LessonStatus;
  helpful: number;
  not_helpful: number;
  supersededBy?: number;
  detail?: unknown;
}

export interface LessonInput {
  text: string;
  source?: LessonSource;
  ts: number;
  detail?: unknown;
}

/** What a scoring caller may know; a StoredLesson satisfies it. occurrences is
 *  no column — the store keeps one row per distinct active text and bumps
 *  nothing on a repeat — so it defaults to a single occurrence, and callers
 *  that track repeats another way supply it themselves. */
export interface ScoreableLesson {
  ts: number;
  helpful: number;
  not_helpful: number;
  occurrences?: number;
}

/** Lesson text is bounded (the 2026-11-02 DB audit wants no unbounded payloads). */
export const LESSON_TEXT_CAP = 1_000;
const DETAIL_CAP = 4_000;
/** Recency decay unit: past 30 days a lesson sheds one point per full month. */
export const LESSON_MONTH_MS = 30 * 86_400_000;

/**
 * The deterministic lesson score — a model never scores. Helpful/occurrence
 * credit less decay: one full month of age past 30 days costs a point, and
 * decay never drags a score below 0 (a lesson with negative-scarce feedback
 * keeps it, which is how topLessons knows not to surface it).
 */
export function lessonScore(lesson: ScoreableLesson, now: number): number {
  const base = lesson.helpful * 2 - lesson.not_helpful * 2 + (lesson.occurrences ?? 1);
  const age = Math.max(0, now - lesson.ts);
  return Math.max(0, base - Math.floor(age / LESSON_MONTH_MS));
}

export function isSuperseded(lesson: { status?: string | null }): boolean {
  return lesson.status === 'superseded';
}

/**
 * Lessons from feedback, kept so Yuri can compose them into her own prompt.
 * Synchronous (better-sqlite3) and free of network/model deps, like the other
 * stores. ~/.yuri/lessons.md is regenerable from this — the DB is the truth.
 */
export class LessonStore {
  private db: DB;

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  /** An EXACT duplicate of an active lesson's text returns the existing id and
   *  bumps nothing (no counters, no re-stamp); anything new inserts. */
  record(lesson: LessonInput): number {
    // Cap FIRST, then match: the row holds the capped text, so an over-cap
    // lesson recorded twice must find its own first row rather than insert a
    // second, identical-looking one.
    const text = capText(String(lesson.text ?? ''));
    const existing = this.db
      .prepare(`SELECT id FROM lessons WHERE status = 'active' AND text = ? LIMIT 1`)
      .get(text) as { id: number } | undefined;
    if (existing) return existing.id;

    const row = this.db
      .prepare(
        `INSERT INTO lessons (text, source, ts, status, detail_json)
         VALUES (?, ?, ?, 'active', ?)`,
      )
      .run(
        text,
        lesson.source ?? 'implicit',
        lesson.ts,
        lesson.detail === undefined ? null : JSON.stringify(capDetail(lesson.detail)),
      );
    return Number(row.lastInsertRowid);
  }

  /** Bump the helpful or not-helpful counter of a lesson. */
  feedback(id: number, kind: 'helpful' | 'not_helpful'): void {
    if (kind === 'helpful') {
      this.db.prepare('UPDATE lessons SET helpful = helpful + 1 WHERE id = ?').run(id);
    } else {
      this.db.prepare('UPDATE lessons SET not_helpful = not_helpful + 1 WHERE id = ?').run(id);
    }
  }

  /** Retire a lesson whose place another lesson has taken (by that lesson's id). */
  supersede(id: number, by: number): void {
    this.db
      .prepare(`UPDATE lessons SET status = 'superseded', superseded_by = ? WHERE id = ?`)
      .run(by, id);
  }

  /** Active by default, 'superseded' or 'all' on request; newest first. */
  list(status: LessonStatus | 'all' = 'active'): StoredLesson[] {
    const rows =
      status === 'all'
        ? (this.db.prepare('SELECT * FROM lessons ORDER BY ts DESC, id DESC').all() as any[])
        : (this.db.prepare('SELECT * FROM lessons WHERE status = ? ORDER BY ts DESC, id DESC').all(status) as any[]);
    return rows.map(toLesson);
  }

  /** The n lessons worth surfacing: active rows with a positive score, ranked
   *  best first (ties: the newer, then the higher id). Bare stale lessons decay
   *  to 0 and drop out here, though list('active') still shows them. */
  topLessons(n: number, now: number = Date.now()): StoredLesson[] {
    const cap = Math.max(0, Math.floor(n));
    if (cap === 0) return [];
    const scored = this.list('active').map((lesson) => ({ lesson, score: lessonScore(lesson, now) }));
    const positive = scored.filter(({ score }) => score > 0);
    positive.sort(
      ({ lesson: a, score: sa }, { lesson: b, score: sb }) =>
        sb - sa || b.ts - a.ts || b.id - a.id,
    );
    return positive.slice(0, cap).map(({ lesson }) => lesson);
  }

  /** The user's Delete in the lessons list: gone for good, not superseded. True if it existed. */
  delete(id: number): boolean {
    return this.db.prepare('DELETE FROM lessons WHERE id = ?').run(id).changes > 0;
  }

  /** Rows deleted. */
  pruneOlderThan(ts: number): number {
    return this.db.prepare('DELETE FROM lessons WHERE ts < ?').run(ts).changes;
  }
}

function capText(text: string): string {
  return text.length > LESSON_TEXT_CAP ? text.slice(0, LESSON_TEXT_CAP) : text;
}

function toLesson(r: any): StoredLesson {
  return {
    id: r.id,
    text: r.text,
    source: r.source ?? 'implicit',
    ts: r.ts,
    status: r.status ?? 'active',
    helpful: r.helpful,
    not_helpful: r.not_helpful,
    supersededBy: r.superseded_by ?? undefined,
    detail: parseDetail(r.detail_json),
  };
}

// One corrupt row must not fail a whole list.
function parseDetail(json: string | null): unknown {
  if (!json) return undefined;
  try { return JSON.parse(json); } catch { return undefined; }
}

/** Cap any string in a free-form detail block, keeping the JSON valid so it round-trips. */
function capDetail(d: unknown): unknown {
  if (typeof d === 'string') return d.length > DETAIL_CAP ? `${d.slice(0, DETAIL_CAP)}…` : d;
  if (Array.isArray(d)) return d.map(capDetail);
  if (d && typeof d === 'object') return Object.fromEntries(Object.entries(d).map(([k, v]) => [k, capDetail(v)]));
  return d;
}
