import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { openDb, type DB } from './db';
import { ConversationStore, MAIN_CONVERSATION_ID } from './conversation-store';
import { ThreadStore } from './thread-store';
import { localDayKey } from './day-key';

let db: DB;
let conv: ConversationStore;
let thread: ThreadStore;
beforeEach(() => {
  db = openDb(':memory:');
  conv = new ConversationStore(db);
  thread = new ThreadStore(db);
  conv.ensureMain();
});

// Local-constructor timestamps so day keys don't depend on the machine's zone.
const at = (d: number, h = 12) => new Date(2026, 9, d, h).getTime();
const D1 = localDayKey(at(14));
const D2 = localDayKey(at(15));

/** Insert a message at an explicit ts (addMessage always stamps Date.now()). */
function seed(role: string, content: string, ts: number): string {
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO messages (id, conversation_id, role, content, ts, day) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, MAIN_CONVERSATION_ID, role, content, ts, localDayKey(ts));
  db.prepare('INSERT INTO messages_fts (content, message_id) VALUES (?, ?)').run(content, id);
  return id;
}

describe('ThreadStore', () => {
  it('stamps each message with its local day, unarchived', () => {
    const id = conv.addMessage(MAIN_CONVERSATION_ID, 'user', 'hi');
    const [m] = thread.dayMessages(localDayKey(Date.now()));
    expect(m.id).toBe(id);
    expect(m.day).toBe(localDayKey(Date.now()));
    expect(m.archived).toBe(false);
  });

  it('ensureMain is idempotent and honours startedAt', () => {
    const fresh = new ConversationStore(openDb(':memory:'));
    fresh.ensureMain(123);
    fresh.ensureMain(999);
    const row = (fresh as any).db.prepare('SELECT started_at FROM conversations WHERE id = ?').get(MAIN_CONVERSATION_ID);
    expect(row.started_at).toBe(123);
  });

  it('day stats count dialogue only and track archiving', () => {
    seed('user', 'hello', at(14, 9));
    seed('assistant', 'world!', at(14, 10));
    seed('tool', 'tool output', at(14, 11));
    expect(thread.dayStats()).toEqual([{ day: D1, total: 2, unarchived: 2, dialogueChars: 11, rawRows: 3 }]);
    expect(thread.archiveDay(D1)).toBe(3);
    const [s] = thread.dayStats();
    expect(s.unarchived).toBe(0);
    expect(s.rawRows).toBe(0);
    expect(s.total).toBe(2);
    expect(conv.searchKeyword('hello')).toHaveLength(1); // archive stays searchable
  });

  it('dialogueChars leaves out overheard (passive) speech; the row still counts and stays searchable', () => {
    seed('user', 'hello', at(14, 9));
    const passive = seed('user', 'overheard chatter', at(14, 10));
    db.prepare('UPDATE messages SET meta_json = ? WHERE id = ?').run(JSON.stringify({ passive: true }), passive);
    const other = seed('assistant', 'world!', at(14, 11));
    db.prepare('UPDATE messages SET meta_json = ? WHERE id = ?').run(JSON.stringify({ passive: false }), other);
    expect(thread.dayStats()).toEqual([{ day: D1, total: 3, unarchived: 3, dialogueChars: 11, rawRows: 3 }]);
    expect(conv.searchKeyword('overheard')).toHaveLength(1);
  });

  it('dayStat aggregates one day, and is undefined for a day with no rows', () => {
    seed('user', 'hello', at(14, 9));
    seed('tool', 'tool output', at(14, 11));
    seed('user', 'other day', at(15));
    expect(thread.dayStat(D1)).toEqual({ day: D1, total: 1, unarchived: 1, dialogueChars: 5, rawRows: 2 });
    expect(thread.dayStat(D1)).toEqual(thread.dayStats().find((s) => s.day === D1));
    expect(thread.dayStat('2026-01-01')).toBeUndefined();
  });

  it('latestDaySummaryBefore skips empty summaries and gaps, and never returns the day itself', () => {
    const d = (n: number) => localDayKey(at(n));
    thread.putDaySummary({ day: d(10), summary: 'ten', messageCount: 1, source: 'compaction' });
    thread.putDaySummary({ day: d(12), summary: '', messageCount: 0, source: 'compaction' });
    thread.putDaySummary({ day: d(14), summary: 'fourteen', messageCount: 1, source: 'compaction' });
    expect(thread.latestDaySummaryBefore(d(14))?.summary).toBe('ten');
    expect(thread.latestDaySummaryBefore(d(15))?.summary).toBe('fourteen');
    expect(thread.latestDaySummaryBefore(d(10))).toBeUndefined();
  });

  it('hasCompactionSummaryAfter sees only non-empty compaction summaries after the day', () => {
    const d = (n: number) => localDayKey(at(n));
    thread.putDaySummary({ day: d(12), summary: 'migrated', messageCount: 1, source: 'migrated' });
    thread.putDaySummary({ day: d(13), summary: '', messageCount: 0, source: 'compaction' });
    expect(thread.hasCompactionSummaryAfter(d(11))).toBe(false);
    thread.putDaySummary({ day: d(14), summary: 'real', messageCount: 1, source: 'compaction' });
    expect(thread.hasCompactionSummaryAfter(d(11))).toBe(true);
    expect(thread.hasCompactionSummaryAfter(d(14))).toBe(false);
  });

  it('rawRows counts a day that holds only tool rows', () => {
    seed('tool', 'only a tool row', at(14));
    expect(thread.dayStats()).toEqual([{ day: D1, total: 0, unarchived: 0, dialogueChars: 0, rawRows: 1 }]);
  });

  it('dayStats is ascending and dayMessages is dialogue only, oldest first', () => {
    seed('assistant', 'b', at(15));
    seed('user', 'a2', at(14, 13));
    seed('user', 'a1', at(14, 9));
    seed('tool', 'skip', at(14, 10));
    expect(thread.dayStats().map((s) => s.day)).toEqual([D1, D2]);
    expect(thread.dayMessages(D1).map((m) => m.content)).toEqual(['a1', 'a2']);
  });

  it('upserts a day summary and reads recompact', () => {
    thread.putDaySummary({ day: D1, summary: 'a', messageCount: 3, source: 'migrated', recompact: true });
    expect(thread.getDaySummary(D1)).toMatchObject({ summary: 'a', source: 'migrated', recompact: true });
    thread.putDaySummary({ day: D1, summary: 'b', messageCount: 3, source: 'compaction' });
    expect(thread.getDaySummary(D1)).toMatchObject({ summary: 'b', source: 'compaction', recompact: false });
    expect(thread.listDaySummaries().map((s) => s.day)).toEqual([D1]);
  });

  it('putDaySummary ifAbsent never overwrites, but inserts when absent', () => {
    thread.putDaySummary({ day: D1, summary: 'real', messageCount: 3, source: 'compaction' }, { ifAbsent: true });
    expect(thread.getDaySummary(D1)?.summary).toBe('real');
    thread.putDaySummary({ day: D1, summary: 'migrated', messageCount: 3, source: 'migrated', recompact: true }, { ifAbsent: true });
    expect(thread.getDaySummary(D1)).toMatchObject({ summary: 'real', source: 'compaction', recompact: false });
  });

  it('keeps session summaries per day in order, and a watermark', () => {
    thread.addSessionSummary({ day: D1, fromTs: 2, toTs: 3, summary: 'second' });
    const id = thread.addSessionSummary({ day: D1, fromTs: 1, toTs: 2, summary: 'first' });
    expect(typeof id).toBe('string');
    thread.addSessionSummary({ day: D2, fromTs: 0, toTs: 1, summary: 'other day' });
    expect(thread.sessionSummariesFor([D1]).map((s) => s.summary)).toEqual(['first', 'second']);
    expect(thread.sessionSummariesFor([])).toEqual([]);
    expect(thread.getWatermark()).toBe(0);
    thread.setWatermark(42);
    expect(thread.getWatermark()).toBe(42);
  });

  it('counts compaction calls per calendar day', () => {
    thread.noteCompactionCall('2026-10-16');
    thread.noteCompactionCall('2026-10-16');
    expect(thread.compactionCallsUsed('2026-10-16')).toBe(2);
    expect(thread.compactionCallsUsed('2026-10-17')).toBe(0);
  });

  it('dayPersons lists who spoke on each day', () => {
    db.prepare('INSERT INTO messages (id, conversation_id, role, content, ts, day, person_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('p1', MAIN_CONVERSATION_ID, 'user', 'x', at(14), D1, 'alice');
    seed('user', 'no person', at(14, 13));
    expect(thread.dayPersons()).toEqual([{ day: D1, personId: 'alice' }]);
  });
});

describe('ConversationStore.messagesAfter', () => {
  it('returns the oldest N after a ts, oldest first', () => {
    const ts = [1, 2, 3, 4, 5].map((n) => at(10 + n));
    ts.forEach((t, i) => seed('user', `m${i + 1}`, t));
    expect(conv.messagesAfter(ts[0], 3).map((m) => m.content)).toEqual(['m2', 'm3', 'm4']);
    expect(conv.messagesAfter(ts[0], 10).map((m) => m.content)).toEqual(['m2', 'm3', 'm4', 'm5']);
  });
});

describe('schema upgrade', () => {
  it('re-opening an existing DB adds the new columns without losing rows', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-db-')), 'y.db');
    const first = openDb(file);
    first.exec('DROP INDEX IF EXISTS idx_messages_day; ALTER TABLE messages DROP COLUMN day; ALTER TABLE messages DROP COLUMN archived;');
    first.prepare('INSERT INTO messages (id, conversation_id, role, content, ts) VALUES (?, ?, ?, ?, ?)').run('old', 'c', 'user', 'kept', 5);
    first.close();
    const second = openDb(file);
    const row = second.prepare('SELECT content, day, archived FROM messages WHERE id = ?').get('old') as any;
    expect(row).toEqual({ content: 'kept', day: null, archived: 0 });
    second.close();
  });

  describe('threadPage', () => {
    const D3 = localDayKey(at(16));
    const D4 = localDayKey(at(17));
    const D5 = localDayKey(at(18));
    beforeEach(() => {
      [14, 15, 16, 17, 18].forEach((d) => seed('user', `m${d}`, at(d)));
      thread.putDaySummary({ day: D2, summary: 'day sum', messageCount: 1, source: 'compaction' });
      thread.archiveDay(D2);
      thread.addSessionSummary({ day: D4, fromTs: 1, toTs: 2, summary: 'sess' });
    });

    it('pages days newest-first, returned oldest-first, with recent messages and hasMore', () => {
      const p = thread.threadPage({ limit: 3, recentDays: [D4, D5] });
      expect(p.days.map((d) => d.day)).toEqual([D3, D4, D5]);
      expect(p.days.find((d) => d.day === D4)).toMatchObject({ summary: 'sess', archived: false, messageCount: 1 });
      expect(new Set(p.messages.map((m) => m.day))).toEqual(new Set([D4, D5]));
      expect(p.hasMore).toBe(true);
      const older = thread.threadPage({ before: D3, limit: 3, recentDays: [D4, D5] });
      expect(older.days.map((d) => d.day)).toEqual([D1, D2]);
      expect(older.messages).toEqual([]);
      expect(older.hasMore).toBe(false);
      expect(older.days[1]).toMatchObject({ summary: 'day sum', archived: true });
    });

    it('returns recent messages even when the day is archived', () => {
      thread.archiveDay(D5);
      const p = thread.threadPage({ limit: 3, recentDays: [D4, D5] });
      expect(p.messages.filter((m) => m.day === D5)).toHaveLength(1);
    });

    it('omits dialogue-less days whose summary is empty, but lists ones with a real summary', () => {
      const D6 = localDayKey(at(19));
      const D7 = localDayKey(at(20));
      seed('tool', 'tool only', at(19));
      thread.putDaySummary({ day: D6, summary: '', messageCount: 0, source: 'compaction' });
      thread.putDaySummary({ day: D7, summary: 'kept', messageCount: 0, source: 'compaction' });
      const p = thread.threadPage({ limit: 60, recentDays: [] });
      const listed = p.days.map((d) => d.day);
      expect(listed).not.toContain(D6);
      expect(p.days.find((d) => d.day === D7)).toMatchObject({ summary: 'kept', messageCount: 0, archived: true });
    });
  });
});
