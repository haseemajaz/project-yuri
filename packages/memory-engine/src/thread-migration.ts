import type { DB } from './db';
import { ConversationStore, MAIN_CONVERSATION_ID } from './conversation-store';
import { ThreadStore } from './thread-store';
import { addDays, localDayBounds, localDayKey } from './day-key';
import { planThreadMigration, type MigrationConversation, type MigrationMessageCount } from './thread-migration-plan';

const FLAG = 'thread_migrated';
const BATCH = 1000;

/**
 * One-time fold of every old conversation into the single `main` thread. All in one transaction, so a
 * crash leaves the old layout intact; the kv flag makes later runs no-ops.
 */
export function migrateToMainThread(
  db: DB,
  opts: { now?: number; timeZone?: string } = {},
): { ran: boolean; days: number; stitched: number; queued: number } {
  const thread = new ThreadStore(db);
  if (thread.getKv(FLAG) === '1') return { ran: false, days: 0, stitched: 0, queued: 0 };
  const now = opts.now ?? Date.now();
  const tz = opts.timeZone;

  const run = db.transaction(() => {
    // 1. Day keys need the user's time zone, so they are filled here rather than in SQL.
    const pending = db.prepare('SELECT id, ts FROM messages WHERE day IS NULL LIMIT ?');
    const setDay = db.prepare('UPDATE messages SET day = ? WHERE id = ?');
    for (;;) {
      const rows = pending.all(BATCH) as Array<{ id: string; ts: number }>;
      if (rows.length === 0) break;
      for (const r of rows) setDay.run(localDayKey(r.ts, tz), r.id);
    }

    // 2. Plan the days.
    const conversations = (
      db.prepare('SELECT id, started_at, summary FROM conversations WHERE id != ?').all(MAIN_CONVERSATION_ID) as any[]
    ).map((c): MigrationConversation => ({ id: c.id, startedAt: c.started_at, summary: c.summary }));
    const counts = (
      db
        .prepare(
          `SELECT conversation_id, day, COUNT(*) AS n FROM messages
           WHERE conversation_id != ? AND role IN ('user','assistant') GROUP BY conversation_id, day`,
        )
        .all(MAIN_CONVERSATION_ID) as any[]
    ).map((k): MigrationMessageCount => ({ conversationId: k.conversation_id, day: k.day, count: k.n }));
    const plan = planThreadMigration({ conversations, counts, today: localDayKey(now, tz), timeZone: tz });

    // 3. Everything the old per-conversation summaries already covered is not re-extracted.
    if (thread.getKv('memory_extracted_until') === undefined) {
      const covered = db
        .prepare(
          `SELECT MAX(m.ts) AS ts FROM messages m JOIN conversations c ON c.id = m.conversation_id
           WHERE c.id != ? AND c.summary IS NOT NULL AND trim(c.summary) != ''`,
        )
        .get(MAIN_CONVERSATION_ID) as { ts: number | null };
      // A recent conversation that never got its summary would sit behind that mark and never be
      // extracted; yesterday and today are not compacted yet, so start just before the first of them.
      // Older unsummarized days are left to compaction.
      const recentFrom = localDayBounds(addDays(localDayKey(now, tz), -1), tz).startMs;
      const unsummarized = db
        .prepare(
          `SELECT MIN(m.ts) AS ts FROM messages m JOIN conversations c ON c.id = m.conversation_id
           WHERE c.id != ? AND (c.summary IS NULL OR trim(c.summary) = '') AND c.started_at >= ?`,
        )
        .get(MAIN_CONVERSATION_ID, recentFrom) as { ts: number | null };
      const mark = covered.ts ?? 0;
      thread.setWatermark(unsummarized.ts === null ? mark : Math.min(mark, unsummarized.ts - 1));
    }

    // 4. Fold the messages, remembering where each came from.
    const minTs = (db.prepare('SELECT MIN(ts) AS ts FROM messages').get() as { ts: number | null }).ts;
    new ConversationStore(db).ensureMain(minTs ?? now);
    // A main left by an earlier failed run may have been created later than its messages.
    if (minTs !== null) db.prepare('UPDATE conversations SET started_at = ? WHERE id = ? AND started_at > ?').run(minTs, MAIN_CONVERSATION_ID, minTs);
    db.prepare('UPDATE messages SET origin_conversation_id = conversation_id WHERE origin_conversation_id IS NULL').run();
    db.prepare('UPDATE messages SET conversation_id = ? WHERE conversation_id != ?').run(MAIN_CONVERSATION_ID, MAIN_CONVERSATION_ID);

    // 5. Stitch summarized days; the rest stay raw for normal compaction. ifAbsent: never clobber a real compaction.
    for (const d of plan) {
      if (d.summary === null) continue;
      thread.putDaySummary({ day: d.day, summary: d.summary, messageCount: d.messageCount, source: 'migrated', recompact: d.recompact }, { ifAbsent: true });
      thread.archiveDay(d.day);
    }

    // 6. Project links keyed by conversation become keyed by day.
    const links = db.prepare(
      `SELECT cp.conversation_id AS id, c.started_at AS started_at FROM conversation_projects cp
       JOIN conversations c ON c.id = cp.conversation_id WHERE cp.day IS NULL`,
    ).all() as Array<{ id: string; started_at: number }>;
    const setLinkDay = db.prepare('UPDATE conversation_projects SET day = ? WHERE conversation_id = ? AND day IS NULL');
    for (const l of links) setLinkDay.run(localDayKey(l.started_at, tz), l.id);

    // 7. The old per-session rows are empty shells now: their messages are in main, their
    // summaries became day summaries and their project links are keyed by day.
    db.prepare('DELETE FROM conversations WHERE id != ?').run(MAIN_CONVERSATION_ID);

    thread.setKv(FLAG, '1');
    return {
      ran: true,
      days: plan.length,
      stitched: plan.filter((d) => d.summary !== null).length,
      queued: plan.filter((d) => d.summary === null || d.recompact).length,
    };
  });
  return run();
}
