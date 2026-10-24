import { getDb, type DB } from './db';

/** One Activity log entry, as persisted. Kind/status are plain strings here:
 *  the daemon owns the unions, this store just keeps what it is given. */
export interface StoredActivity {
  id: string;
  ts: number;
  kind: string;
  title: string;
  detail?: string;
  status: string;
  refId?: string;
  debug?: unknown;
}

export interface ActivityPageQuery {
  /** Cursor: the last row of the previous page. */
  before?: { ts: number; id: string };
  kinds?: string[];
  statuses?: string[];
  /** Case-insensitive substring of title or detail. */
  query?: string;
  limit?: number;
}

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;

/**
 * The Activity log across restarts. Synchronous (better-sqlite3) and free of
 * network/model deps, like the other stores.
 */
export class ActivityStore {
  private db: DB;

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  /** Insert or replace by id — an entry is rewritten as it moves running → done. */
  upsert(e: StoredActivity): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO activity_events (id, ts, kind, title, detail, status, ref_id, debug_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(e.id, e.ts, e.kind, e.title, e.detail ?? null, e.status, e.refId ?? null, e.debug === undefined ? null : JSON.stringify(e.debug));
  }

  /** The newest n, oldest first — the order the in-memory ring keeps. */
  newest(n: number): StoredActivity[] {
    const rows = this.db.prepare('SELECT * FROM activity_events ORDER BY ts DESC, id DESC LIMIT ?').all(n) as any[];
    return rows.reverse().map(toEvent);
  }

  /** Newest first, cursor-paged on (ts, id) so equal timestamps never skip or repeat. */
  page(q: ActivityPageQuery): { events: StoredActivity[]; hasMore: boolean } {
    const limit = Math.min(Math.max(Math.floor(q.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.before) { where.push('(ts < ? OR (ts = ? AND id < ?))'); args.push(q.before.ts, q.before.ts, q.before.id); }
    if (q.kinds?.length) { where.push(`kind IN (${q.kinds.map(() => '?').join(',')})`); args.push(...q.kinds); }
    if (q.statuses?.length) { where.push(`status IN (${q.statuses.map(() => '?').join(',')})`); args.push(...q.statuses); }
    if (q.query) {
      // User text is a literal, not a pattern.
      const like = `%${q.query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push(`(title LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\')`);
      args.push(like, like);
    }
    const sql = `SELECT * FROM activity_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ts DESC, id DESC LIMIT ?`;
    // One extra row tells us whether there is a next page.
    const rows = this.db.prepare(sql).all(...args, limit + 1) as any[];
    return { events: rows.slice(0, limit).map(toEvent), hasMore: rows.length > limit };
  }

  /** Rows deleted. */
  pruneOlderThan(ts: number): number {
    return this.db.prepare('DELETE FROM activity_events WHERE ts < ?').run(ts).changes;
  }

  /** What was still running when the daemon went away never finished. */
  failRunning(detail: string): StoredActivity[] {
    const rows = this.db.prepare(`SELECT * FROM activity_events WHERE status = 'running'`).all() as any[];
    if (!rows.length) return [];
    this.db.prepare(`UPDATE activity_events SET status = 'failed', detail = ? WHERE status = 'running'`).run(detail);
    return rows.map((r) => toEvent({ ...r, status: 'failed', detail }));
  }
}

function toEvent(r: any): StoredActivity {
  return {
    id: r.id,
    ts: r.ts,
    kind: r.kind,
    title: r.title,
    detail: r.detail ?? undefined,
    status: r.status,
    refId: r.ref_id ?? undefined,
    debug: parseDebug(r.debug_json),
  };
}

// One corrupt row must not fail a whole page.
function parseDebug(json: string | null): unknown {
  if (!json) return undefined;
  try { return JSON.parse(json); } catch { return undefined; }
}
