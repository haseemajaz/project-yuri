import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type DB } from './db';
import { LessonStore, LESSON_TEXT_CAP, type StoredLesson } from './lesson-store';

const DAY = 86_400_000;
/** A fixed "now" so the recency decay in topLessons is deterministic. */
const NOW = 2_000_000_000_000;

describe('LessonStore', () => {
  let db: DB; let store: LessonStore;
  beforeEach(() => { db = openDb(':memory:'); store = new LessonStore(db); });

  it('records and lists active lessons newest first', () => {
    const older = store.record({ text: 'say the action before doing it', source: 'spoken', ts: 1_000 });
    const newer = store.record({ text: 'confirm before destructive shell', source: 'ui', ts: 2_000 });
    expect(older).toBe(1); expect(newer).toBe(2);
    const rows = store.list();
    expect(rows.map((l) => l.id)).toEqual([2, 1]);
    expect(rows[1]).toMatchObject({
      id: 1, text: 'say the action before doing it', source: 'spoken', ts: 1_000,
      status: 'active', helpful: 0, not_helpful: 0,
    });
    expect(rows[1].supersededBy).toBeUndefined();
  });

  it('delete() removes one lesson for good and reports whether it existed', () => {
    const a = store.record({ text: 'a', source: 'ui', ts: 1 });
    const b = store.record({ text: 'b', source: 'ui', ts: 2 });
    expect(store.delete(a)).toBe(true);
    expect(store.delete(a)).toBe(false);
    expect(store.list('all').map((l) => l.id)).toEqual([b]);
  });

  it('dedupes an EXACT duplicate among active rows: existing id, nothing bumped', () => {
    const first = store.record({ text: 'same text', source: 'spoken', ts: 1_000, detail: { from: 'window-1' } });
    const again = store.record({ text: 'same text', source: 'ui', ts: 2_000, detail: { from: 'window-2' } });
    expect(again).toBe(first); // the existing id, not a new row
    const rows = store.list();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ ts: 1_000, helpful: 0, not_helpful: 0, detail: { from: 'window-1' } });
  });

  it('dedupes only among ACTIVE rows: a superseded lesson recurring is a new lesson', () => {
    const first = store.record({ text: 'same text', source: 'spoken', ts: 1_000 });
    store.supersede(first, 99);
    const second = store.record({ text: 'same text', source: 'spoken', ts: 2_000 });
    expect(second).not.toBe(first);
    expect(store.list('all')).toHaveLength(2);
    expect(store.list('active').map((l) => l.id)).toEqual([second]);
  });

  it('caps lesson text at LESSON_TEXT_CAP on record', () => {
    const id = store.record({ text: 'x'.repeat(1_500), source: 'implicit', ts: 1_000 });
    const rows = store.list();
    expect(LESSON_TEXT_CAP).toBe(1_000);
    expect(rows[0].text.length).toBe(1_000);
    expect(db.prepare('SELECT LENGTH(text) AS len FROM lessons WHERE id = ?').get(id)).toMatchObject({ len: 1_000 });
  });

  it('dedupes an over-cap lesson against its own capped row', () => {
    const long = 'y'.repeat(1_500);
    const first = store.record({ text: long, source: 'spoken', ts: 1_000 });
    const again = store.record({ text: long, source: 'ui', ts: 2_000 });
    expect(again).toBe(first);
    expect(store.list()).toHaveLength(1);
  });

  it('feedback bumps the counters', () => {
    const id = store.record({ text: 'deploy with pnpm, not npm', source: 'spoken', ts: 1_000 });
    store.feedback(id, 'helpful');
    store.feedback(id, 'helpful');
    store.feedback(id, 'not_helpful');
    const row = store.list()[0];
    expect(row).toMatchObject({ helpful: 2, not_helpful: 1 });
  });

  it('supersede sets status and superseded_by and excludes the row from the active list', () => {
    const id = store.record({ text: 'old way', source: 'spoken', ts: 1_000 });
    store.supersede(id, 7);
    expect(store.list()).toHaveLength(0);
    const superseded = store.list('superseded');
    expect(superseded).toHaveLength(1);
    expect(superseded[0]).toMatchObject({ id, status: 'superseded', supersededBy: 7 });
  });

  it('topLessons is pinned by a 4-row fixture: 2 helpful ×2 recent first; the stale and the superseded are out', () => {
    const a = store.record({ text: 'deploy with pnpm, not npm', source: 'spoken', ts: NOW - 1 * DAY });
    const b = store.record({ text: 'plan before edits', source: 'ui', ts: NOW - 2 * DAY });
    const stale = store.record({ text: 'log before deploy', source: 'implicit', ts: NOW - 40 * DAY });
    const old = store.record({ text: 'the superseded old way', source: 'spoken', ts: NOW - 3 * DAY });
    store.feedback(a, 'helpful'); store.feedback(a, 'helpful');
    store.feedback(b, 'helpful'); store.feedback(b, 'helpful');
    store.supersede(old, a);

    const top = store.topLessons(10, NOW);
    // The fresh, twice-helpful pair: equal scores, the newer first.
    // The bare 40-day lesson decays to 0 and drops out; so does the superseded row.
    expect(top.map((l) => l.id)).toEqual([a, b]);
    expect(top.map((l) => l.id)).not.toContain(stale);
    expect(top.map((l) => l.id)).not.toContain(old);
    // …but the stale one is still listed as active.
    expect(store.list('active').map((l) => l.id)).toContain(stale);
    expect(store.list('superseded').map((l) => l.id)).toContain(old);
    expect(store.topLessons(1, NOW).map((l) => l.id)).toEqual([a]);
  });

  it('excludes purely negative-scored lessons from topLessons, which still lists them', () => {
    const good = store.record({ text: 'keep it positive', source: 'ui', ts: NOW - DAY });
    store.feedback(good, 'helpful');
    const bad = store.record({ text: 'a lesson she marked not helpful', source: 'ui', ts: NOW - DAY });
    store.feedback(bad, 'not_helpful');
    store.feedback(bad, 'not_helpful');
    store.feedback(bad, 'not_helpful');

    const top = store.topLessons(10, NOW);
    expect(top.map((l) => l.id)).toEqual([good]);
    const listed = store.list('active').map((l) => l.id);
    expect(listed).toContain(good);
    expect(listed).toContain(bad);
  });

  it('round-trips a capped detail and tolerates a corrupt row', () => {
    const id = store.record({ text: 'a', source: 'ui', ts: 1_000, detail: { error: 'x'.repeat(9_000), ok: 1 } });
    const first = store.list()[0] as StoredLesson & { detail: Record<string, unknown> };
    expect(first.detail.ok).toBe(1);
    expect((first.detail.error as string).length).toBeLessThanOrEqual(4_001);
    db.prepare(`UPDATE lessons SET detail_json = '{bad' WHERE id = ?`).run(id);
    const listed = store.list();
    expect(listed).toHaveLength(1);
    expect(listed[0].detail).toBeUndefined();
  });

  it('caps strings nested in detail objects and arrays, keeping the JSON valid', () => {
    store.record({
      text: 'a', source: 'ui', ts: 1_000,
      detail: { outer: { inner: 'y'.repeat(9_000) }, list: ['z'.repeat(9_000), 1] },
    });
    const e = store.list()[0] as StoredLesson & { detail: { outer: { inner: string }; list: unknown[] } };
    expect(e.detail.outer.inner.length).toBeLessThanOrEqual(4_001);
    expect((e.detail.list[0] as string).length).toBeLessThanOrEqual(4_001);
    expect(e.detail.list[1]).toBe(1);
  });

  it('prunes lessons older than the cutoff and returns the row count', () => {
    store.record({ text: 'ancient', source: 'spoken', ts: NOW - 400 * DAY });
    store.record({ text: 'fresh', source: 'spoken', ts: NOW });
    expect(store.pruneOlderThan(NOW - 365 * DAY)).toBe(1);
    expect(store.list().map((l) => l.text)).toEqual(['fresh']);
  });
});
