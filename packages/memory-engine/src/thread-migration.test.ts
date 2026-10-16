import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type DB } from './db';
import { ThreadStore } from './thread-store';
import { VaultIndex } from './vault-index';
import { migrateToMainThread } from './thread-migration';
import { localDayKey } from './day-key';
import { planThreadMigration, type MigrationConversation, type MigrationMessageCount } from './thread-migration-plan';
import { localDayBounds } from './day-key';

const D10 = '2026-10-10';
const D12 = '2026-10-12';
const D13 = '2026-10-13';

// Mid-morning of the local day, so the day key holds in every time zone.
const at = (day: string) => localDayBounds(day).startMs + 10 * 3_600_000;
const c = (id: string, day: string, summary: string | null): MigrationConversation => ({
  id,
  startedAt: at(day),
  summary,
});
const n = (conversationId: string, day: string, count: number): MigrationMessageCount => ({
  conversationId,
  day,
  count,
});

describe('planThreadMigration', () => {
  it('stitches summaries onto the day each conversation started, no call needed', () => {
    const out = planThreadMigration({
      conversations: [c('a', D10, 'Built graph.'), c('b', D10, 'Fixed login.')],
      counts: [n('a', D10, 6), n('b', D10, 4)],
      today: D13,
    });
    expect(out).toEqual([
      { day: D10, summary: 'Built graph. Fixed login.', archive: true, recompact: false, messageCount: 10 },
    ]);
  });

  it('queues a partly summarized day for recompaction at >= 10 unsummarized messages', () => {
    const plan = (k: number) =>
      planThreadMigration({
        conversations: [c('a', D10, 'S'), c('b', D10, null)],
        counts: [n('a', D10, 3), n('b', D10, k)],
        today: D13,
      })[0];
    expect(plan(9).recompact).toBe(false);
    expect(plan(10).recompact).toBe(true);
    expect(plan(10).archive).toBe(true);
  });

  it('counts a summary-less conversation toward the day its messages fall on, even if it started earlier', () => {
    const D9 = '2026-10-09';
    const out = planThreadMigration({
      conversations: [c('old', D9, null), c('new', D10, 'S')],
      counts: [n('old', D10, 12), n('new', D10, 3)],
      today: D13,
    });
    expect(out.find((d) => d.day === D10)).toMatchObject({ recompact: true, archive: true });
  });

  it('trims each summary before joining them', () => {
    const out = planThreadMigration({
      conversations: [c('a', D10, '  Built graph. '), c('b', D10, 'Fixed login.  ')],
      counts: [n('a', D10, 1), n('b', D10, 1)],
      today: D13,
    });
    expect(out[0].summary).toBe('Built graph. Fixed login.');
  });

  it('leaves days with no summary raw for normal compaction', () => {
    expect(
      planThreadMigration({
        conversations: [c('x', D10, null)],
        counts: [n('x', D10, 4)],
        today: D13,
      })[0],
    ).toMatchObject({ summary: null, archive: false, recompact: false, messageCount: 4 });
  });

  it('never plans yesterday or today', () => {
    expect(
      planThreadMigration({
        conversations: [c('y', D12, 'S'), c('t', D13, 'S')],
        counts: [n('y', D12, 2), n('t', D13, 2)],
        today: D13,
      }),
    ).toEqual([]);
  });

  it('returns only past days, ascending', () => {
    const out = planThreadMigration({
      conversations: [c('late', '2026-10-09', 'L'), c('early', D10, null)],
      counts: [n('late', '2026-10-09', 2), n('early', D10, 2)],
      today: D13,
    });
    expect(out.map((d) => d.day)).toEqual(['2026-10-09', D10]);
  });

  it('treats an empty summary as no summary', () => {
    expect(
      planThreadMigration({
        conversations: [c('e', D10, '')],
        counts: [n('e', D10, 5)],
        today: D13,
      })[0],
    ).toMatchObject({ summary: null, archive: false });
  });
});

describe('migrateToMainThread', () => {
  const HOUR = 3_600_000;
  const local = (d: number, h = 12) => new Date(2026, 9, d, h).getTime();
  const now = local(13);
  const dayA = localDayKey(local(10));
  const dayB = localDayKey(local(11));
  const lastTsOfA = local(10) + 2 * 60_000;
  let db: DB;
  let thread: ThreadStore;
  let vault: VaultIndex;

  function msg(convId: string, role: string, ts: number): void {
    db.prepare('INSERT INTO messages (id, conversation_id, role, content, ts) VALUES (?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), convId, role, `m${ts}`, ts);
  }
  function seedConv(id: string, startedAt: number, summary: string | null, n: number): void {
    db.prepare('INSERT INTO conversations (id, started_at, summary) VALUES (?, ?, ?)').run(id, startedAt, summary);
    for (let i = 0; i < n; i++) msg(id, i % 2 ? 'assistant' : 'user', startedAt + i * 60_000);
  }
  function snapshot(d: DB): unknown {
    return ['conversations', 'messages', 'day_summaries', 'kv', 'conversation_projects'].map((t) =>
      d.prepare(`SELECT * FROM ${t} ORDER BY 1, 2`).all(),
    );
  }

  beforeEach(() => {
    db = openDb(':memory:');
    thread = new ThreadStore(db);
    vault = new VaultIndex(db);
    seedConv('a', local(10), 'S', 3);
    seedConv('b', local(11), null, 4);
    seedConv('t', local(13) - HOUR, null, 2);
    // A pre-thread link, as the retired linkConversationProject wrote it (no day yet).
    db.prepare('INSERT INTO conversation_projects (conversation_id, project_slug) VALUES (?, ?)').run('a', 'app');
  });

  it('folds old conversations into main, stitches summarized days, keeps origins', () => {
    const r = migrateToMainThread(db, { now });
    expect(r).toMatchObject({ ran: true, stitched: 1 });
    expect(db.prepare("SELECT COUNT(*) n FROM messages WHERE conversation_id != 'main'").get()).toEqual({ n: 0 });
    expect(thread.getDaySummary(dayA)).toMatchObject({ summary: 'S', source: 'migrated' });
    expect(thread.dayStats().find((d) => d.day === dayA)!.unarchived).toBe(0);
    expect(thread.dayStats().find((d) => d.day === dayB)!.unarchived).toBe(4);
    expect(db.prepare("SELECT COUNT(*) n FROM messages WHERE origin_conversation_id = 'a'").get()).toEqual({ n: 3 });
    expect(thread.getWatermark()).toBe(lastTsOfA);
    expect(vault.dayProjects()).toContainEqual({ day: dayA, projectSlug: 'app' });
    expect(db.prepare("SELECT started_at s FROM conversations WHERE id = 'main'").get()).toEqual({ s: local(10) });
    // The old per-session rows are empty shells once their messages and summaries moved on.
    expect(db.prepare('SELECT id FROM conversations').all()).toEqual([{ id: 'main' }]);
    expect(r.days).toBe(2);
    expect(r.queued).toBe(1);
  });

  it('starts the watermark before a recent unsummarized conversation older than the newest summarized one', () => {
    // 't' (today, unsummarized) began before 'z' (today, summarized): MAX(ts) of 'z' would skip 't'.
    seedConv('z', local(13) - HOUR / 2, 'Z', 2);
    migrateToMainThread(db, { now });
    expect(thread.getWatermark()).toBe(local(13) - HOUR - 1);
  });

  it('ignores an unsummarized conversation older than yesterday when setting the watermark', () => {
    // 'b' (Oct 11, unsummarized) is before yesterday: compaction covers it, extraction need not.
    seedConv('z', local(12), 'Z', 2);
    db.prepare("DELETE FROM messages WHERE conversation_id = 't'").run();
    db.prepare("DELETE FROM conversations WHERE id = 't'").run();
    migrateToMainThread(db, { now });
    expect(thread.getWatermark()).toBe(local(12) + 60_000);
  });

  it('is idempotent: a second run changes nothing', () => {
    migrateToMainThread(db, { now });
    const before = snapshot(db);
    expect(migrateToMainThread(db, { now }).ran).toBe(false);
    expect(snapshot(db)).toEqual(before);
  });

  it('never overwrites a compaction summary that already exists', () => {
    thread.putDaySummary({ day: dayA, summary: 'COMPACTED', messageCount: 3, source: 'compaction' });
    migrateToMainThread(db, { now });
    expect(thread.getDaySummary(dayA)).toMatchObject({ summary: 'COMPACTED', source: 'compaction' });
  });

  it('lowers a main row created by an earlier failed run to the earliest message', () => {
    db.prepare('INSERT INTO conversations (id, started_at) VALUES (?, ?)').run('main', now);
    migrateToMainThread(db, { now });
    expect(db.prepare("SELECT started_at s FROM conversations WHERE id = 'main'").get()).toEqual({ s: local(10) });
  });

  it('leaves messages already in main out of the plan', () => {
    db.prepare('INSERT INTO conversations (id, started_at) VALUES (?, ?)').run('main', local(10));
    for (let i = 0; i < 12; i++) msg('main', 'user', local(10) + 5 * HOUR + i * 60_000);
    migrateToMainThread(db, { now });
    // Counted, main's 12 rows would be "unsummarized" and force recompaction.
    expect(thread.getDaySummary(dayA)).toMatchObject({ summary: 'S', recompact: false, messageCount: 3 });
  });
});
