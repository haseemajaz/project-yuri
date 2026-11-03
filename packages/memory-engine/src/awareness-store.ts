import { getDb, type DB } from './db';

/** One ambient awareness event, as persisted. Kind stays a plain string here:
 *  the daemon owns the union of kinds, this store just keeps what it is given. */
export interface StoredAwareness {
  id: number;
  ts: number;
  kind: string;
  app?: string;
  title?: string;
  summary?: string;
  sessionKey?: string;
  refId?: string;
  detail?: unknown;
}

export interface AwarenessEventInput {
  ts: number;
  kind?: string;
  app?: string;
  title?: string;
  summary?: string;
  sessionKey?: string;
  refId?: string;
  detail?: unknown;
}

export interface AwarenessPageQuery {
  /** Cursor: the last row of the previous page. */
  before?: { ts: number; id: number };
  kinds?: string[];
  /** Only rows at or after this epoch ms. */
  since?: number;
  limit?: number;
}

/** Awareness is ambient context, not history — 30 days is plenty to notice patterns. */
export const AWARENESS_KEEP_MS = 30 * 86_400_000;

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;
/** The most rows one between() returns. */
const BETWEEN_MAX = 500;
/** Focus and agent events come from named watchers that always label themselves;
 *  an unlabelled record is an ambient screen observation. */
const DEFAULT_KIND = 'screen';

/** Caps one detail string: enough to explain, small enough to be cheap to page. */
const DETAIL_CAP = 4000;

/**
 * Ambient awareness events (app focus, screen summaries, agent observations),
 * kept 30 days. Synchronous (better-sqlite3) and free of network/model deps,
 * like the other stores.
 */
export class AwarenessStore {
  private db: DB;

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  /** An unseen refId inserts; an existing one re-stamps ts (required input) and
   *  rewrites only the NEWEST row carrying it, like the Activity log's update(refId). */
  record(e: AwarenessEventInput): void {
    const newest = e.refId
      ? (this.db.prepare('SELECT * FROM awareness_events WHERE ref_id = ? ORDER BY id DESC LIMIT 1').get(e.refId) as any)
      : undefined;
    if (newest) {
      // Rewrite by id, not by ref_id: new values win, omitted fields survive, and
      // the row keeps its id — any older row sharing the refId is left as it is.
      const merged = { ...toEvent(newest), ...withoutUndefined(e), refId: e.refId };
      this.db
        .prepare(
          `UPDATE awareness_events
           SET ts = ?, kind = ?, app = ?, title = ?, summary = ?, session_key = ?, ref_id = ?, detail_json = ?
           WHERE id = ?`,
        )
        .run(...rowArgs(merged), newest.id);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO awareness_events (ts, kind, app, title, summary, session_key, ref_id, detail_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(...rowArgs({ kind: DEFAULT_KIND, ...withoutUndefined(e) }));
  }

  /** Newest first, cursor-paged on (ts, id) so equal timestamps never skip or repeat. */
  page(q: AwarenessPageQuery): { events: StoredAwareness[]; hasMore: boolean } {
    const limit = Math.min(Math.max(Math.floor(q.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.before) { where.push('(ts < ? OR (ts = ? AND id < ?))'); args.push(q.before.ts, q.before.ts, q.before.id); }
    if (q.since !== undefined) { where.push('ts >= ?'); args.push(q.since); }
    if (q.kinds?.length) { where.push(`kind IN (${q.kinds.map(() => '?').join(',')})`); args.push(...q.kinds); }
    const sql = `SELECT * FROM awareness_events ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ts DESC, id DESC LIMIT ?`;
    // One extra row tells us whether there is a next page.
    const rows = this.db.prepare(sql).all(...args, limit + 1) as any[];
    return { events: rows.slice(0, limit).map(toEvent), hasMore: rows.length > limit };
  }

  /** A time range, oldest first and inclusive at both ends — what "what was I doing at 3pm?"
   *  reads. Capped at BETWEEN_MAX: a whole day of focus rows is a few hundred at most. */
  between(from: number, to: number, opts: { kinds?: string[]; limit?: number } = {}): StoredAwareness[] {
    const limit = Math.min(Math.max(Math.floor(opts.limit ?? BETWEEN_MAX), 1), BETWEEN_MAX);
    const args: unknown[] = [from, to];
    let kindSql = '';
    if (opts.kinds?.length) { kindSql = ` AND kind IN (${opts.kinds.map(() => '?').join(',')})`; args.push(...opts.kinds); }
    const rows = this.db
      .prepare(`SELECT * FROM awareness_events WHERE ts >= ? AND ts <= ?${kindSql} ORDER BY ts ASC, id ASC LIMIT ?`)
      .all(...args, limit) as any[];
    return rows.map(toEvent);
  }

  /** Rows deleted. */
  pruneOlderThan(ts: number): number {
    return this.db.prepare('DELETE FROM awareness_events WHERE ts < ?').run(ts).changes;
  }
}

/** Omitted fields are spread away, not written as null, so a rewrite keeps what it doesn't name. */
function withoutUndefined(e: AwarenessEventInput): Partial<StoredAwareness> {
  return Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined)) as Partial<StoredAwareness>;
}

function rowArgs(e: Record<string, any>): unknown[] {
  return [
    e.ts, e.kind, e.app ?? null, e.title ?? null, e.summary ?? null,
    e.sessionKey ?? null, e.refId ?? null,
    e.detail === undefined ? null : JSON.stringify(capDetail(e.detail)),
  ];
}

function toEvent(r: any): StoredAwareness {
  return {
    id: r.id,
    ts: r.ts,
    kind: r.kind,
    app: r.app ?? undefined,
    title: r.title ?? undefined,
    summary: r.summary ?? undefined,
    sessionKey: r.session_key ?? undefined,
    refId: r.ref_id ?? undefined,
    detail: parseDetail(r.detail_json),
  };
}

// One corrupt row must not fail a whole page.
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
