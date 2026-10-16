import type { DB } from './db';
import { getDb } from './db';
import { cosineSim, vecToBlob, blobToVec } from './embeddings';
import { fuseRankings, type FusionOptions } from './hybrid-search';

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
}

export interface ConversationSummary {
  id: string;
  summary: string;
  endedAt: number | null;
}

export interface SemanticHit {
  message: StoredMessage;
  score: number;
}

export interface ConversationMeta {
  id: string;
  startedAt: number;
  endedAt: number | null;
  summary: string | null;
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

  /** Who spoke in each of these conversations (graph "about" links). */
  conversationPersons(ids: string[]): Array<{ conversationId: string; personId: string }> {
    if (ids.length === 0) return [];
    const marks = ids.map(() => '?').join(',');
    return (this.db
      .prepare(`SELECT DISTINCT conversation_id, person_id FROM messages WHERE person_id IS NOT NULL AND conversation_id IN (${marks})`)
      .all(...ids) as any[]).map((r) => ({ conversationId: r.conversation_id, personId: r.person_id }));
  }

  startConversation(id?: string): string {
    const convId = id ?? crypto.randomUUID();
    this.db
      .prepare('INSERT INTO conversations (id, started_at) VALUES (?, ?)')
      .run(convId, Date.now());
    return convId;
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
      'INSERT INTO messages (id, conversation_id, role, content, ts, tool_name, meta_json, person_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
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
      );
      insertFts.run(content, id);
      if (opts?.embedding && opts.embedding.length > 0) {
        insertEmb.run(id, vecToBlob(opts.embedding), opts.embedding.length);
      }
    });
    tx();
    return id;
  }

  endConversation(conversationId: string, summary?: string): void {
    this.db
      .prepare('UPDATE conversations SET ended_at = ?, summary = COALESCE(?, summary) WHERE id = ?')
      .run(Date.now(), summary ?? null, conversationId);
  }

  getRecentMessages(conversationId: string, limit = 50): StoredMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY ts DESC, rowid DESC LIMIT ?')
      .all(conversationId, limit) as any[];
    return rows.reverse().map(rowToMessage);
  }

  /** Recent conversations (metadata only), newest first — for the chat history panel. */
  listConversations(limit = 20): ConversationMeta[] {
    const rows = this.db
      .prepare('SELECT id, started_at, ended_at, summary FROM conversations ORDER BY started_at DESC LIMIT ?')
      .all(limit) as any[];
    return rows.map((r) => ({
      id: r.id,
      startedAt: r.started_at,
      endedAt: r.ended_at ?? null,
      summary: r.summary ?? null,
    }));
  }

  /**
   * Conversations that never got a summary but have something to summarize,
   * newest first. A conversation is only summarized when the last window
   * disconnects cleanly — a quit, a daemon restart or a fresh voice reconnect
   * left most of them unsummarized, so Yuri forgot them. `exceptId` is the
   * conversation in progress.
   */
  listUnsummarized(limit = 3, exceptId?: string, minMessages = 2): ConversationMeta[] {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.started_at, c.ended_at, c.summary FROM conversations c
         WHERE (c.summary IS NULL OR c.summary = '') AND c.id != ?
           AND (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) >= ?
         ORDER BY c.started_at DESC LIMIT ?`,
      )
      .all(exceptId ?? '', minMessages, limit) as any[];
    return rows.map((r) => ({ id: r.id, startedAt: r.started_at, endedAt: r.ended_at ?? null, summary: r.summary ?? null }));
  }

  /** Mark every still-open conversation except `exceptId` as ended (no summary).
   *  For orphans too old to be worth a summary call. Returns how many. */
  closeOrphans(exceptId?: string): number {
    return this.db
      .prepare('UPDATE conversations SET ended_at = COALESCE(ended_at, started_at) WHERE ended_at IS NULL AND id != ?')
      .run(exceptId ?? '').changes;
  }

  /** Most recent conversation summaries (for connect-time context injection). */
  getRecentSummaries(n = 5): ConversationSummary[] {
    const rows = this.db
      .prepare(
        "SELECT id, summary, ended_at FROM conversations WHERE summary IS NOT NULL AND summary != '' ORDER BY started_at DESC LIMIT ?",
      )
      .all(n) as any[];
    return rows.map((r) => ({ id: r.id, summary: r.summary, endedAt: r.ended_at ?? null }));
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

  /** Semantic (cosine) search over message embeddings. Brute force — fine at personal scale. */
  searchSemantic(queryVec: Float32Array, k = 8): SemanticHit[] {
    if (!queryVec || queryVec.length === 0) return [];
    const rows = this.db
      .prepare(
        `SELECT e.message_id, e.vector, m.* FROM embeddings e
         JOIN messages m ON m.id = e.message_id`,
      )
      .all() as any[];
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

function rowToMessage(r: any): StoredMessage {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    role: r.role,
    content: r.content,
    ts: r.ts,
    toolName: r.tool_name ?? undefined,
    meta: r.meta_json ? JSON.parse(r.meta_json) : undefined,
    personId: r.person_id ?? undefined,
  };
}
