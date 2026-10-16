import { getDb, type DB } from './db';
import { blobToVec, vecToBlob } from './embeddings';
import { toFtsQuery } from './conversation-store';

export interface VaultNoteRecord {
  path: string;
  owner: 'yuri' | 'user';
  projectSlug: string | null;
  title: string;
  kind: string | null;
  tags: string[];
  updatedAt: number;
  hash: string;
  summary: string;
}

export interface IndexedNoteInput extends VaultNoteRecord {
  body: string;
  /** Normalized wikilink targets; resolved to paths at read time. */
  links: string[];
  /** The file's stat when it was read, so a rescan can skip it without reading. */
  mtimeMs?: number;
  size?: number;
}

export interface VaultSearchHit extends VaultNoteRecord {
  snippet: string;
}

type Filter = { owner?: 'yuri' | 'user'; projectSlug?: string };

function rowToNote(r: any): VaultNoteRecord {
  return {
    path: r.path, owner: r.owner, projectSlug: r.project_slug ?? null, title: r.title, kind: r.kind ?? null,
    tags: r.tags_json ? JSON.parse(r.tags_json) : [], updatedAt: r.updated_at, hash: r.hash, summary: r.summary ?? '',
  };
}

function where(f: Filter = {}, alias = ''): { sql: string; args: unknown[] } {
  const parts: string[] = [];
  const args: unknown[] = [];
  if (f.owner) { parts.push(`${alias}owner = ?`); args.push(f.owner); }
  if (f.projectSlug) { parts.push(`${alias}project_slug = ?`); args.push(f.projectSlug); }
  return { sql: parts.length ? `WHERE ${parts.join(' AND ')}` : '', args };
}

/**
 * Derived index over the markdown memory vault. Synchronous and free of
 * filesystem/network work like the other stores: the daemon's VaultService
 * reads the files and computes embeddings, then hands the results in here.
 */
export class VaultIndex {
  private db: DB;

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  hashes(): Map<string, string> {
    return new Map((this.db.prepare('SELECT path, hash FROM vault_notes').all() as any[]).map((r) => [r.path, r.hash]));
  }

  /** mtime/size recorded at the last index of each file (absent for rows written before they were tracked). */
  fileStats(): Map<string, { mtimeMs: number; size: number }> {
    const rows = this.db.prepare('SELECT path, file_mtime, file_size FROM vault_notes WHERE file_mtime IS NOT NULL AND file_size IS NOT NULL').all() as any[];
    return new Map(rows.map((r) => [r.path, { mtimeMs: r.file_mtime, size: r.file_size }]));
  }

  /** A touched file whose content hash didn't change: remember the new stat, keep everything else. */
  setFileStats(path: string, mtimeMs: number, size: number): void {
    this.db.prepare('UPDATE vault_notes SET file_mtime = ?, file_size = ? WHERE path = ?').run(mtimeMs, size, path);
  }

  private idOf(path: string): number | undefined {
    return (this.db.prepare('SELECT id FROM vault_notes WHERE path = ?').get(path) as any)?.id;
  }

  upsert(n: IndexedNoteInput): void {
    const tx = this.db.transaction(() => {
      const prev = this.db.prepare('SELECT id, hash FROM vault_notes WHERE path = ?').get(n.path) as any;
      const keepEmbedding = prev?.hash === n.hash;
      this.db.prepare(
        `INSERT INTO vault_notes (path, owner, project_slug, title, kind, tags_json, updated_at, hash, summary, file_mtime, file_size)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET owner = excluded.owner, project_slug = excluded.project_slug,
           title = excluded.title, kind = excluded.kind, tags_json = excluded.tags_json,
           updated_at = excluded.updated_at, hash = excluded.hash, summary = excluded.summary,
           file_mtime = excluded.file_mtime, file_size = excluded.file_size`,
      ).run(n.path, n.owner, n.projectSlug, n.title, n.kind, JSON.stringify(n.tags), n.updatedAt, n.hash, n.summary, n.mtimeMs ?? null, n.size ?? null);
      if (!keepEmbedding) this.db.prepare('UPDATE vault_notes SET embedding = NULL, embedded_hash = NULL WHERE path = ?').run(n.path);
      // FTS rows are keyed by vault_notes.id (rowid lookups, not a scan over an UNINDEXED column).
      const id = prev?.id ?? this.idOf(n.path);
      if (prev) this.db.prepare('DELETE FROM vault_notes_fts WHERE rowid = ?').run(id);
      this.db.prepare('INSERT INTO vault_notes_fts (rowid, title, body) VALUES (?, ?, ?)').run(id, n.title, n.body);
      this.db.prepare('DELETE FROM vault_links WHERE from_path = ?').run(n.path);
      const link = this.db.prepare('INSERT OR IGNORE INTO vault_links (from_path, target) VALUES (?, ?)');
      for (const t of n.links) link.run(n.path, t);
    });
    tx();
  }

  remove(path: string): void {
    this.db.transaction(() => {
      const id = this.idOf(path);
      if (id !== undefined) this.db.prepare('DELETE FROM vault_notes_fts WHERE rowid = ?').run(id);
      this.db.prepare('DELETE FROM vault_notes WHERE path = ?').run(path);
      this.db.prepare('DELETE FROM vault_links WHERE from_path = ?').run(path);
    })();
  }

  /** Forget every indexed note (the vault root changed). */
  clear(): void {
    this.db.exec('DELETE FROM vault_notes; DELETE FROM vault_notes_fts; DELETE FROM vault_links;');
  }

  get(path: string): VaultNoteRecord | undefined {
    const r = this.db.prepare('SELECT * FROM vault_notes WHERE path = ?').get(path);
    return r ? rowToNote(r) : undefined;
  }

  body(path: string): string | undefined {
    const id = this.idOf(path);
    return id === undefined ? undefined : (this.db.prepare('SELECT body FROM vault_notes_fts WHERE rowid = ?').get(id) as any)?.body;
  }

  list(filter?: Filter): VaultNoteRecord[] {
    const w = where(filter);
    return (this.db.prepare(`SELECT * FROM vault_notes ${w.sql} ORDER BY updated_at DESC`).all(...w.args) as any[]).map(rowToNote);
  }

  links(): Array<{ from: string; target: string }> {
    return (this.db.prepare('SELECT from_path, target FROM vault_links').all() as any[]).map((r) => ({ from: r.from_path, target: r.target }));
  }

  search(query: string, k = 8, filter?: Filter): VaultSearchHit[] {
    // OR, unlike ConversationStore's AND: a whole task sentence rarely has every word in one note.
    const fts = toFtsQuery(query).split(' ').filter(Boolean).join(' OR ');
    if (!fts) return [];
    const w = where(filter, 'n.');
    const rows = this.db.prepare(
      `SELECT n.*, snippet(vault_notes_fts, 1, '', '', '…', 16) AS snip
       FROM vault_notes_fts f JOIN vault_notes n ON n.id = f.rowid
       ${w.sql ? `${w.sql} AND` : 'WHERE'} vault_notes_fts MATCH ?
       ORDER BY bm25(vault_notes_fts) LIMIT ?`,
    ).all(...w.args, fts, k) as any[];
    return rows.map((r) => ({ ...rowToNote(r), snippet: r.snip ?? '' }));
  }

  setEmbedding(path: string, hash: string, vec: Float32Array): void {
    this.db.prepare('UPDATE vault_notes SET embedding = ?, embedded_hash = ? WHERE path = ? AND hash = ?').run(vecToBlob(vec), hash, path, hash);
  }

  pendingEmbeddings(limit: number, owner?: 'yuri' | 'user'): Array<{ path: string; hash: string; text: string }> {
    const rows = this.db.prepare(
      `SELECT n.path, n.hash, n.title, f.body FROM vault_notes n JOIN vault_notes_fts f ON f.rowid = n.id
       WHERE (n.embedded_hash IS NULL OR n.embedded_hash != n.hash) ${owner ? 'AND n.owner = ?' : ''}
       ORDER BY n.updated_at DESC LIMIT ?`,
    ).all(...(owner ? [owner, limit] : [limit])) as any[];
    return rows.map((r) => ({ path: r.path, hash: r.hash, text: `${r.title}\n${r.body}`.slice(0, 8000) }));
  }

  embeddings(filter?: Filter): Array<{ path: string; vec: Float32Array }> {
    const w = where(filter);
    return (this.db.prepare(`SELECT path, embedding FROM vault_notes ${w.sql ? `${w.sql} AND` : 'WHERE'} embedding IS NOT NULL`).all(...w.args) as any[])
      .map((r) => ({ path: r.path, vec: blobToVec(r.embedding) }));
  }

  linkDayProject(day: string, slug: string): void {
    this.db.prepare('INSERT OR IGNORE INTO conversation_projects (conversation_id, project_slug, day) VALUES (?, ?, ?)').run(`day:${day}`, slug, day);
  }

  projectsForDays(days: string[]): string[] {
    if (days.length === 0) return [];
    const marks = days.map(() => '?').join(',');
    return (this.db.prepare(`SELECT DISTINCT project_slug FROM conversation_projects WHERE day IN (${marks})`).all(...days) as any[]).map((r) => r.project_slug);
  }

  dayProjects(): Array<{ day: string; projectSlug: string }> {
    return (this.db.prepare('SELECT day, project_slug FROM conversation_projects WHERE day IS NOT NULL').all() as any[]).map((r) => ({ day: r.day, projectSlug: r.project_slug }));
  }

  embedBudgetUsed(day: string): number {
    return (this.db.prepare('SELECT used FROM vault_embed_budget WHERE day = ?').get(day) as any)?.used ?? 0;
  }

  addEmbedBudget(day: string, n: number): void {
    this.db.prepare('INSERT INTO vault_embed_budget (day, used) VALUES (?, ?) ON CONFLICT(day) DO UPDATE SET used = used + excluded.used').run(day, n);
  }
}
