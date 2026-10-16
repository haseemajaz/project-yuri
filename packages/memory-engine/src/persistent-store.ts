import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

import type { DB } from './db';
import { getDb } from './db';
import { cosineSim, vecToBlob, blobToVec } from './embeddings';

export interface MemoryEntry {
  id: string;
  key: string;
  content: string;
  timestamp: string;
  type: 'task' | 'fact' | 'preference' | 'job';
  status?: 'pending' | 'active' | 'completed' | 'failed';
}

export interface MemoryHit {
  entry: MemoryEntry;
  score: number;
}

/**
 * Durable structured memory (facts, preferences, tasks, jobs), backed by SQLite.
 * Public CRUD surface is unchanged from the previous JSON implementation so all
 * existing callers (tool-agent, server) keep working. New capabilities: optional
 * embeddings, semantic search, and dedup-aware upsert for auto-extracted memory.
 *
 * On first run it migrates the legacy ~/.yuri/memory.json into the table (the
 * json file is left on disk as a backup).
 */
export class PersistentMemory {
  private db: DB;
  public onChange?: (memories: MemoryEntry[]) => void;

  constructor(db: DB = getDb(), opts: { migrateLegacy?: boolean } = {}) {
    this.db = db;
    if (opts.migrateLegacy ?? true) {
      this.migrateLegacyJson();
    }
  }

  private migrateLegacyJson(): void {
    try {
      const count = (this.db.prepare('SELECT COUNT(*) AS n FROM memories').get() as any).n as number;
      if (count > 0) return; // already populated

      const jsonPath = path.join(os.homedir(), '.yuri', 'memory.json');
      if (!fs.existsSync(jsonPath)) return;

      const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as MemoryEntry[];
      if (!Array.isArray(raw) || raw.length === 0) return;

      const insert = this.db.prepare(
        'INSERT OR IGNORE INTO memories (id, key, content, kind, status, timestamp) VALUES (?, ?, ?, ?, ?, ?)',
      );
      const tx = this.db.transaction(() => {
        for (const m of raw) {
          insert.run(
            m.id ?? crypto.randomUUID(),
            m.key ?? '',
            m.content ?? '',
            m.type ?? 'fact',
            m.status ?? null,
            m.timestamp ?? new Date().toISOString(),
          );
        }
      });
      tx();
      console.log(`[memory] Migrated ${raw.length} entries from memory.json into yuri.db`);
    } catch (e) {
      console.error('[memory] Legacy migration failed (continuing empty):', e);
    }
  }

  private notify(): void {
    if (this.onChange) this.onChange(this.getMemories());
  }

  addMemory(
    key: string,
    content: string,
    type: MemoryEntry['type'],
    status?: MemoryEntry['status'],
    embedding?: Float32Array | null,
  ): MemoryEntry {
    const entry: MemoryEntry = {
      id: crypto.randomUUID(),
      key,
      content,
      timestamp: new Date().toISOString(),
      type,
      status: status || (type === 'job' || type === 'task' ? 'pending' : undefined),
    };
    this.db
      .prepare(
        'INSERT INTO memories (id, key, content, kind, status, timestamp, embedding) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        entry.id,
        entry.key,
        entry.content,
        entry.type,
        entry.status ?? null,
        entry.timestamp,
        embedding && embedding.length > 0 ? vecToBlob(embedding) : null,
      );
    this.notify();
    return entry;
  }

  getMemories(type?: MemoryEntry['type']): MemoryEntry[] {
    const rows = (
      type
        ? this.db.prepare('SELECT * FROM memories WHERE kind = ? ORDER BY timestamp').all(type)
        : this.db.prepare('SELECT * FROM memories ORDER BY timestamp').all()
    ) as any[];
    return rows.map(rowToEntry);
  }

  getPreferences(): MemoryEntry[] {
    return this.getMemories('preference');
  }

  updateStatus(id: string, status: MemoryEntry['status']): boolean {
    const res = this.db
      .prepare('UPDATE memories SET status = ? WHERE id = ?')
      .run(status ?? null, id);
    if (res.changes > 0) {
      this.notify();
      return true;
    }
    return false;
  }

  /** Rewrites a memory's text. A stale embedding would describe the old text, so it is replaced (or cleared). */
  updateContent(id: string, content: string, embedding?: Float32Array | null): boolean {
    const res = this.db
      .prepare('UPDATE memories SET content = ?, embedding = ? WHERE id = ?')
      .run(content, embedding && embedding.length > 0 ? vecToBlob(embedding) : null, id);
    if (res.changes > 0) {
      this.notify();
      return true;
    }
    return false;
  }

  deleteMemory(id: string): boolean {
    const res = this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
    if (res.changes > 0) {
      this.notify();
      return true;
    }
    return false;
  }

  /** Every stored memory vector, for graph similarity links (no API calls). */
  embeddings(): Array<{ id: string; vec: Float32Array }> {
    return (this.db.prepare('SELECT id, embedding FROM memories WHERE embedding IS NOT NULL').all() as any[])
      .map((r) => ({ id: r.id, vec: blobToVec(r.embedding) }));
  }

  /** Semantic search across memories that have embeddings. Brute-force cosine. */
  searchSemantic(queryVec: Float32Array, k = 5, type?: MemoryEntry['type']): MemoryHit[] {
    if (!queryVec || queryVec.length === 0) return [];
    const rows = (
      type
        ? this.db.prepare('SELECT * FROM memories WHERE embedding IS NOT NULL AND kind = ?').all(type)
        : this.db.prepare('SELECT * FROM memories WHERE embedding IS NOT NULL').all()
    ) as any[];
    const hits: MemoryHit[] = rows.map((r) => ({
      entry: rowToEntry(r),
      score: cosineSim(queryVec, blobToVec(r.embedding as Buffer)),
    }));
    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, k);
  }

  /**
   * Insert a memory unless a near-duplicate already exists (cosine >= threshold
   * against same-kind entries). Used by auto-extraction to avoid re-saving the
   * same fact every conversation. Returns the entry and whether it was created.
   */
  upsertMemory(
    key: string,
    content: string,
    type: MemoryEntry['type'],
    embedding: Float32Array | null,
    threshold = 0.9,
  ): { created: boolean; entry: MemoryEntry | null } {
    if (embedding && embedding.length > 0) {
      const [top] = this.searchSemantic(embedding, 1, type);
      if (top && top.score >= threshold) {
        return { created: false, entry: top.entry };
      }
    }
    const entry = this.addMemory(key, content, type, undefined, embedding);
    return { created: true, entry };
  }
}

function rowToEntry(r: any): MemoryEntry {
  return {
    id: r.id,
    key: r.key ?? '',
    content: r.content,
    timestamp: r.timestamp,
    type: r.kind,
    status: r.status ?? undefined,
  };
}

export const persistentMemory = new PersistentMemory();
