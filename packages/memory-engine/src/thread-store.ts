import type { DB } from './db';
import { getDb } from './db';
import type { StoredMessage } from './conversation-store';
import { rowToMessage } from './conversation-store';

export interface DaySummary {
  day: string;
  summary: string;
  messageCount: number;
  compactedAt: number;
  source: 'compaction' | 'migrated';
  recompact: boolean;
}

export interface SessionSummary {
  id: string;
  day: string;
  fromTs: number;
  toTs: number;
  summary: string;
}

/** `total`, `unarchived` and `dialogueChars` count user/assistant rows only; `rawRows` counts every unarchived row. */
export interface DayStat {
  day: string;
  total: number;
  unarchived: number;
  dialogueChars: number;
  rawRows: number;
}

export interface ThreadDay {
  day: string;
  summary?: string;
  messageCount: number;
  archived: boolean;
}

export interface ThreadPage {
  days: ThreadDay[];
  messages: StoredMessage[];
  hasMore: boolean;
}

const DIALOGUE = "role IN ('user','assistant')";
// Overheard speech (capturePassive) is kept for recall, but it is not her conversation: it must not
// push yesterday out of the raw prompt window early.
const SPOKEN_TO_HER = `${DIALOGUE} AND COALESCE(json_extract(meta_json, '$.passive'), 0) = 0`;
const DAY_STAT_SELECT = `SELECT day,
    SUM(CASE WHEN ${DIALOGUE} THEN 1 ELSE 0 END) AS total,
    SUM(CASE WHEN ${DIALOGUE} AND archived = 0 THEN 1 ELSE 0 END) AS unarchived,
    SUM(CASE WHEN ${SPOKEN_TO_HER} THEN length(content) ELSE 0 END) AS chars,
    SUM(CASE WHEN archived = 0 THEN 1 ELSE 0 END) AS raw
  FROM messages`;

/** Day-level bookkeeping for the one continuous conversation: archiving, summaries, watermark, counters. */
export class ThreadStore {
  private db: DB;

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  getKv(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as any)?.value;
  }

  setKv(key: string, value: string): void {
    this.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  getWatermark(): number {
    return Number(this.getKv('memory_extracted_until') ?? 0) || 0;
  }

  setWatermark(ts: number): void {
    this.setKv('memory_extracted_until', String(ts));
  }

  dayStats(): DayStat[] {
    return (this.db.prepare(`${DAY_STAT_SELECT} WHERE day IS NOT NULL GROUP BY day ORDER BY day`).all() as any[]).map(rowToDayStat);
  }

  /** One day's aggregate — what a single compaction needs, without scanning every day. */
  dayStat(day: string): DayStat | undefined {
    const r = this.db.prepare(`${DAY_STAT_SELECT} WHERE day = ? GROUP BY day`).get(day) as any;
    return r ? rowToDayStat(r) : undefined;
  }

  dayMessages(day: string): StoredMessage[] {
    const rows = this.db
      .prepare(`SELECT * FROM messages WHERE day = ? AND ${DIALOGUE} ORDER BY ts, rowid`)
      .all(day) as any[];
    return rows.map(rowToMessage);
  }

  /**
   * One page of the Chat thread: up to `limit` days strictly before `before`, newest chosen then
   * returned ascending. Days with no dialogue and no non-empty summary are skipped (they would render
   * as empty cards). Messages come only for `recentDays` inside the page, archived or not.
   */
  threadPage(o: { before?: string; limit: number; recentDays: [string, string] }): ThreadPage {
    const counts = new Map(this.dayStats().map((d) => [d.day, d.total]));
    const daySummaries = new Map(this.listDaySummaries().map((d) => [d.day, d.summary]));
    const sessions = new Map<string, string[]>();
    const sessionRows = this.db.prepare('SELECT day, summary FROM session_summaries ORDER BY from_ts').all() as any[];
    for (const r of sessionRows) sessions.set(r.day, [...(sessions.get(r.day) ?? []), r.summary]);

    const all = new Set<string>([...counts.keys(), ...daySummaries.keys(), ...sessions.keys()]);
    const eligible: ThreadDay[] = [];
    for (const day of [...all].sort()) {
      const messageCount = counts.get(day) ?? 0;
      const joined = (sessions.get(day) ?? []).filter((t) => t).join('\n\n');
      const summary = daySummaries.get(day) || joined || undefined;
      if (messageCount === 0 && !summary) continue;
      eligible.push({ day, ...(summary ? { summary } : {}), messageCount, archived: daySummaries.has(day) });
    }
    const candidates = o.before ? eligible.filter((d) => d.day < o.before!) : eligible;
    const days = candidates.slice(-o.limit);
    const inPage = new Set(days.map((d) => d.day));
    const messages = o.recentDays.filter((d) => inPage.has(d)).flatMap((d) => this.dayMessages(d));
    return { days, messages, hasMore: candidates.length > days.length };
  }

  /** Marks every row of the day archived (still searchable, no longer replayed raw). Returns rows changed. */
  archiveDay(day: string): number {
    return this.db.prepare('UPDATE messages SET archived = 1 WHERE day = ? AND archived = 0').run(day).changes;
  }

  /** Upserts by default; `ifAbsent` never overwrites an existing row. */
  putDaySummary(
    s: { day: string; summary: string; messageCount: number; source: 'compaction' | 'migrated'; recompact?: boolean; compactedAt?: number },
    opts: { ifAbsent?: boolean } = {},
  ): void {
    const verb = opts.ifAbsent ? 'INSERT OR IGNORE' : 'INSERT OR REPLACE';
    this.db
      .prepare(`${verb} INTO day_summaries (day, summary, message_count, compacted_at, source, recompact) VALUES (?, ?, ?, ?, ?, ?)`)
      .run(s.day, s.summary, s.messageCount, s.compactedAt ?? Date.now(), s.source, s.recompact ? 1 : 0);
  }

  getDaySummary(day: string): DaySummary | undefined {
    const r = this.db.prepare('SELECT * FROM day_summaries WHERE day = ?').get(day) as any;
    return r ? rowToDaySummary(r) : undefined;
  }

  /** The newest non-empty summary of a day before `day`, however far back — days can be skipped. */
  latestDaySummaryBefore(day: string): DaySummary | undefined {
    const r = this.db
      .prepare("SELECT * FROM day_summaries WHERE day < ? AND trim(summary) != '' ORDER BY day DESC LIMIT 1")
      .get(day) as any;
    return r ? rowToDaySummary(r) : undefined;
  }

  /** Whether a real (compacted, non-empty) summary exists for any day after `day`. */
  hasCompactionSummaryAfter(day: string): boolean {
    return !!this.db
      .prepare("SELECT 1 FROM day_summaries WHERE day > ? AND source = 'compaction' AND trim(summary) != '' LIMIT 1")
      .get(day);
  }

  listDaySummaries(): DaySummary[] {
    return (this.db.prepare('SELECT * FROM day_summaries ORDER BY day').all() as any[]).map(rowToDaySummary);
  }

  addSessionSummary(s: { day: string; fromTs: number; toTs: number; summary: string }): string {
    const id = crypto.randomUUID();
    this.db
      .prepare('INSERT INTO session_summaries (id, day, from_ts, to_ts, summary) VALUES (?, ?, ?, ?, ?)')
      .run(id, s.day, s.fromTs, s.toTs, s.summary);
    return id;
  }

  sessionSummariesFor(days: string[]): SessionSummary[] {
    if (days.length === 0) return [];
    const marks = days.map(() => '?').join(',');
    return (this.db.prepare(`SELECT * FROM session_summaries WHERE day IN (${marks}) ORDER BY from_ts`).all(...days) as any[]).map((r) => ({
      id: r.id,
      day: r.day,
      fromTs: r.from_ts,
      toTs: r.to_ts,
      summary: r.summary,
    }));
  }

  /** Who spoke on each day (graph "about" links). */
  dayPersons(): Array<{ day: string; personId: string }> {
    return (this.db.prepare('SELECT DISTINCT day, person_id FROM messages WHERE day IS NOT NULL AND person_id IS NOT NULL').all() as any[]).map((r) => ({
      day: r.day,
      personId: r.person_id,
    }));
  }

  compactionCallsUsed(day: string): number {
    return Number(this.getKv(`compaction_calls:${day}`) ?? 0) || 0;
  }

  noteCompactionCall(day: string): void {
    this.setKv(`compaction_calls:${day}`, String(this.compactionCallsUsed(day) + 1));
  }
}

function rowToDayStat(r: any): DayStat {
  return { day: r.day, total: r.total, unarchived: r.unarchived, dialogueChars: r.chars, rawRows: r.raw };
}

function rowToDaySummary(r: any): DaySummary {
  return {
    day: r.day,
    summary: r.summary,
    messageCount: r.message_count ?? 0,
    compactedAt: r.compacted_at ?? 0,
    source: r.source,
    recompact: !!r.recompact,
  };
}
