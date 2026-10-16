import * as path from 'path';
import { getDb, type DB } from './db';

/** A code project, as the projects table knows it. Its notes are a markdown file. */
export interface ProjectRecord {
  /** File-safe id: `<folder-name>-<hash of root>`, so two `api/` folders never collide. */
  slug: string;
  rootPath: string;
  name: string;
  lastActiveAt: number;
  bootstrapAttemptedAt?: number;
}

/** Stable short hash (FNV-1a) — the same root always gets the same slug. */
function shortHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}

export function projectSlug(rootPath: string): string {
  const root = path.resolve(rootPath);
  const base = path.basename(root).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';
  return `${base}-${shortHash(root)}`;
}

function rowToProject(r: any): ProjectRecord {
  return {
    slug: r.slug, rootPath: r.root_path, name: r.name, lastActiveAt: r.last_active_at,
    ...(r.bootstrap_attempted_at != null ? { bootstrapAttemptedAt: r.bootstrap_attempted_at } : {}),
  };
}

/**
 * Which projects exist and which one is current. Synchronous (better-sqlite3)
 * and free of filesystem/network concerns like the other stores — the daemon
 * detects a project's facts and owns its markdown.
 */
export class ProjectStore {
  private db: DB;

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  /** When Yuri last tried to study this project (bootstrap runs at most once a day). */
  markBootstrapAttempt(slug: string, now = Date.now()): void {
    this.db.prepare('UPDATE projects SET bootstrap_attempted_at = ? WHERE slug = ?').run(now, slug);
  }

  /** Record work in a project: creates it on first sight, and makes it the most recent. */
  touch(rootPath: string, name?: string, now = Date.now()): ProjectRecord {
    const root = path.resolve(rootPath);
    const slug = projectSlug(root);
    const display = name?.trim() || path.basename(root);
    this.db
      .prepare(
        `INSERT INTO projects (slug, root_path, name, last_active_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(slug) DO UPDATE SET name = excluded.name, last_active_at = excluded.last_active_at`,
      )
      .run(slug, root, display, now);
    return { slug, rootPath: root, name: display, lastActiveAt: now };
  }

  get(slug: string): ProjectRecord | undefined {
    const r = this.db.prepare('SELECT * FROM projects WHERE slug = ?').get(slug);
    return r ? rowToProject(r) : undefined;
  }

  /** The project a path lies in — the deepest known root that contains it. */
  findByPath(p: string): ProjectRecord | undefined {
    const target = path.resolve(p);
    const rows = (this.db.prepare('SELECT * FROM projects').all() as any[]).map(rowToProject);
    return rows
      .filter((r) => target === r.rootPath || target.startsWith(r.rootPath + path.sep))
      .sort((a, b) => b.rootPath.length - a.rootPath.length)[0];
  }

  /** The project worked in most recently, if that was within `withinMs`. */
  mostRecent(withinMs: number, now = Date.now()): ProjectRecord | undefined {
    const r = this.db
      .prepare('SELECT * FROM projects WHERE last_active_at >= ? ORDER BY last_active_at DESC LIMIT 1')
      .get(now - withinMs);
    return r ? rowToProject(r) : undefined;
  }

  list(limit = 20): ProjectRecord[] {
    return (this.db.prepare('SELECT * FROM projects ORDER BY last_active_at DESC LIMIT ?').all(limit) as any[]).map(rowToProject);
  }
}
