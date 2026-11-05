import type { DB } from './db';
import { getDb } from './db';
import { cosineSim, vecToBlob, blobToVec } from './embeddings';
import { localDayKey } from './day-key';
import { fuseRankings, type FusionOptions } from './hybrid-search';

/** The single continuous conversation every message now belongs to. */
export const MAIN_CONVERSATION_ID = 'main';
/** How far back semantic search ranks: a brute-force scan grows with history, and the keyword
 *  (FTS) leg of hybrid search still reaches all of it. */
export const SEMANTIC_WINDOW_MS = 180 * 86_400_000;

export type MessageRole = 'user' | 'assistant' | 'tool';

export interface StoredMessage {
  id: string;
  conversationId: string;
  role: MessageRole;
  content: string;
  ts: number;
  toolName?: string;
  meta?: Record<string, unknown>;
  personId?: string;
  day?: string;
  archived?: boolean;
}

export interface SemanticHit {
  message: StoredMessage;
  score: number;
}

/** Turn arbitrary user text into a safe FTS5 MATCH expression (quoted tokens, implicit AND). */
export function toFtsQuery(query: string): string {
  const tokens = (query.match(/[\p{L}\p{N}]+/gu) ?? []).filter((t) => t.length > 1);
  return tokens.map((t) => `"${t}"`).join(' ');
}

/**
 * Stores and retrieves the full conversation transcript across sessions.
 * Backed by SQLite (messages + messages_fts + embeddings). Embeddings are
 * computed by the caller and passed in, keeping this store synchronous.
 */
export class ConversationStore {
  private db: DB;

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  /** Creates the continuous conversation row if absent (never touches an existing one). */
  ensureMain(startedAt: number = Date.now()): void {
    this.db
      .prepare('INSERT OR IGNORE INTO conversations (id, started_at) VALUES (?, ?)')
      .run(MAIN_CONVERSATION_ID, startedAt);
  }

  addMessage(
    conversationId: string,
    role: MessageRole,
    content: string,
    opts?: { toolName?: string; meta?: Record<string, unknown>; embedding?: Float32Array | null; personId?: string | null },
  ): string {
    const id = crypto.randomUUID();
    const ts = Date.now();
    const insertMsg = this.db.prepare(
      'INSERT INTO messages (id, conversation_id, role, content, ts, tool_name, meta_json, person_id, day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const insertFts = this.db.prepare(
      'INSERT INTO messages_fts (content, message_id) VALUES (?, ?)',
    );
    const insertEmb = this.db.prepare(
      'INSERT OR REPLACE INTO embeddings (message_id, vector, dims) VALUES (?, ?, ?)',
    );

    const tx = this.db.transaction(() => {
      insertMsg.run(
        id,
        conversationId,
        role,
        content,
        ts,
        opts?.toolName ?? null,
        opts?.meta ? JSON.stringify(opts.meta) : null,
        opts?.personId ?? null,
        localDayKey(ts),
      );
      insertFts.run(content, id);
      if (opts?.embedding && opts.embedding.length > 0) {
        insertEmb.run(id, vecToBlob(opts.embedding), opts.embedding.length);
      }
    });
    tx();
    return id;
  }

  getRecentMessages(conversationId: string, limit = 50): StoredMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY ts DESC, rowid DESC LIMIT ?')
      .all(conversationId, limit) as any[];
    return rows.reverse().map(rowToMessage);
  }

  /** The oldest `limit` messages with ts > `ts`, oldest first — a gap is walked forward window by window. */
  messagesAfter(ts: number, limit: number): StoredMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE ts > ? ORDER BY ts ASC, rowid ASC LIMIT ?')
      .all(ts, limit) as any[];
    return rows.map(rowToMessage);
  }

  /** Keyword (FTS5) search across all messages. */
  searchKeyword(query: string, k = 8): StoredMessage[] {
    const match = toFtsQuery(query);
    if (!match) return [];
    try {
      const rows = this.db
        .prepare(
          `SELECT m.* FROM messages_fts f
           JOIN messages m ON m.id = f.message_id
           WHERE messages_fts MATCH ?
           ORDER BY rank LIMIT ?`,
        )
        .all(match, k) as any[];
      return rows.map(rowToMessage);
    } catch (err) {
      console.error('[conversation-store] FTS search failed:', err);
      return [];
    }
  }

  /**
   * Keyword + semantic search fused by rank (see hybrid-search.ts). Each method
   * contributes a wider pool than `k` so an item ranked modestly by both can
   * still beat one ranked well by only one. No vector (embedder down / no key)
   * → keyword ranking alone, still recency-weighted.
   */
  searchHybrid(query: string, queryVec: Float32Array | null, k = 8, opts: FusionOptions = {}): StoredMessage[] {
    const pool = k * 4;
    const keyword = this.searchKeyword(query, pool);
    const semantic = queryVec ? this.searchSemantic(queryVec, pool).map((h) => h.message) : [];
    return fuseRankings(keyword, semantic, k, opts).map((h) => h.item);
  }

  /** Semantic (cosine) search over message embeddings in the last SEMANTIC_WINDOW_MS. Brute
   *  force — fine at personal scale once bounded; only the columns a ranking needs are read. */
  searchSemantic(queryVec: Float32Array, k = 8, now: number = Date.now()): SemanticHit[] {
    if (!queryVec || queryVec.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT e.vector, m.id, m.conversation_id, m.role, m.content, m.ts, m.tool_name, m.person_id, m.day, m.archived
         FROM embeddings e JOIN messages m ON m.id = e.message_id
         WHERE m.ts > ?`,
      )
      .all(now - SEMANTIC_WINDOW_MS) as any[];
    const scored: SemanticHit[] = [];
    for (const r of rows) {
      const vec = blobToVec(r.vector as Buffer);
      const score = cosineSim(queryVec, vec);
      scored.push({ message: rowToMessage(r), score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, k);
  }
}

export function rowToMessage(r: any): StoredMessage {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    role: r.role,
    content: r.content,
    ts: r.ts,
    toolName: r.tool_name ?? undefined,
    meta: r.meta_json ? JSON.parse(r.meta_json) : undefined,
    personId: r.person_id ?? undefined,
    day: r.day ?? undefined,
    archived: !!r.archived,
  };
}
