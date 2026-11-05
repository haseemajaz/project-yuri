import { getDb, type DB } from './db';

/** One change Yuri made to her own ~/.yuri/playbook.md, with whole-file snapshots so Undo
 *  restores exactly what was there (and refuses when the file moved on since). */
export interface PlaybookVersion {
  id: number;
  ts: number;
  section: string;
  kind: 'append' | 'rewrite';
  before: string;
  after: string;
  revertedAt?: number;
}

export interface PlaybookVersionInput {
  ts: number;
  section: string;
  kind: 'append' | 'rewrite';
  before: string;
  after: string;
}

/** Synchronous (better-sqlite3), no network/model deps, like the other stores. */
export class PlaybookVersionStore {
  private db: DB;

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  add(v: PlaybookVersionInput): number {
    const r = this.db
      .prepare('INSERT INTO playbook_versions (ts, section, kind, before_md, after_md) VALUES (?, ?, ?, ?, ?)')
      .run(v.ts, v.section, v.kind, v.before, v.after);
    return Number(r.lastInsertRowid);
  }

  get(id: number): PlaybookVersion | undefined {
    const r = this.db.prepare('SELECT * FROM playbook_versions WHERE id = ?').get(id) as any;
    return r ? toVersion(r) : undefined;
  }

  /** Newest first: what the "Changed by Yuri · Undo" lines show. */
  since(ts: number): PlaybookVersion[] {
    return (this.db.prepare('SELECT * FROM playbook_versions WHERE ts >= ? ORDER BY ts DESC, id DESC').all(ts) as any[]).map(toVersion);
  }

  markReverted(id: number, ts: number): void {
    this.db.prepare('UPDATE playbook_versions SET reverted_at = ? WHERE id = ?').run(ts, id);
  }

  /** Rows deleted. */
  pruneOlderThan(ts: number): number {
    return this.db.prepare('DELETE FROM playbook_versions WHERE ts < ?').run(ts).changes;
  }
}

function toVersion(r: any): PlaybookVersion {
  return {
    id: r.id, ts: r.ts, section: r.section, kind: r.kind === 'rewrite' ? 'rewrite' : 'append',
    before: r.before_md ?? '', after: r.after_md ?? '', revertedAt: r.reverted_at ?? undefined,
  };
}
