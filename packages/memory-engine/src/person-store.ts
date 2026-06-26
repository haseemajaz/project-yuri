import type { DB } from './db';
import { getDb } from './db';
import { cosineSim, vecToBlob, blobToVec } from './embeddings';

export interface Person {
  id: string;
  displayName: string | null;
  /** Running centroid of the person's speaker embedding, or null for name-only entries. */
  voiceVector: Float32Array | null;
  dims: number | null;
  /** Number of utterances averaged into the centroid so far. */
  utterances: number;
  createdAt: number;
  lastSeen: number;
  summary: string | null;
}

export interface IdentifyResult {
  person: Person;
  /** True when no stored voiceprint matched and a new person row was created. */
  isNew: boolean;
  /** Cosine similarity of the best match (0 when isNew). */
  confidence: number;
}

function rowToPerson(r: any): Person {
  return {
    id: r.id,
    displayName: r.display_name ?? null,
    voiceVector: r.voice_vector ? blobToVec(r.voice_vector) : null,
    dims: r.dims ?? null,
    utterances: r.utterances ?? 0,
    createdAt: r.created_at,
    lastSeen: r.last_seen,
    summary: r.summary ?? null,
  };
}

/**
 * Tracks the individual people Yuri speaks with and re-identifies returning
 * voices via speaker-embedding cosine similarity. The embedding is computed by
 * the caller (voice-engine SpeakerIdentifier) and passed in, keeping this store
 * free of any audio/model dependency — same pattern as ConversationStore.
 */
export class PersonStore {
  private db: DB;

  constructor(db: DB = getDb()) {
    this.db = db;
  }

  /** All people who have a stored voiceprint, for cross-session matching. */
  private listWithVoice(): Person[] {
    const rows = this.db
      .prepare('SELECT * FROM persons WHERE voice_vector IS NOT NULL')
      .all() as any[];
    return rows.map(rowToPerson);
  }

  get(id: string): Person | null {
    const row = this.db.prepare('SELECT * FROM persons WHERE id = ?').get(id) as any;
    return row ? rowToPerson(row) : null;
  }

  list(limit = 50): Person[] {
    const rows = this.db
      .prepare('SELECT * FROM persons ORDER BY last_seen DESC LIMIT ?')
      .all(limit) as any[];
    return rows.map(rowToPerson);
  }

  create(opts?: { displayName?: string | null; embedding?: Float32Array | null }): Person {
    const id = crypto.randomUUID();
    const now = Date.now();
    const emb = opts?.embedding && opts.embedding.length > 0 ? opts.embedding : null;
    this.db
      .prepare(
        `INSERT INTO persons (id, display_name, voice_vector, dims, utterances, created_at, last_seen, summary)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
      )
      .run(
        id,
        opts?.displayName ?? null,
        emb ? vecToBlob(emb) : null,
        emb ? emb.length : null,
        emb ? 1 : 0,
        now,
        now,
      );
    return this.get(id)!;
  }

  /**
   * Matches an utterance embedding against stored voiceprints. Returns the best
   * person above `threshold`; otherwise creates and returns a new person row.
   * Pass a null/empty embedding to always create a fresh (name-only) person.
   */
  identify(embedding: Float32Array | null, threshold: number): IdentifyResult {
    if (!embedding || embedding.length === 0) {
      return { person: this.create(), isNew: true, confidence: 0 };
    }

    let best: Person | null = null;
    let bestScore = -1;
    for (const p of this.listWithVoice()) {
      if (!p.voiceVector || p.voiceVector.length !== embedding.length) continue;
      const score = cosineSim(p.voiceVector, embedding);
      if (score > bestScore) {
        bestScore = score;
        best = p;
      }
    }

    if (best && bestScore >= threshold) {
      this.touchLastSeen(best.id);
      return { person: this.get(best.id)!, isNew: false, confidence: bestScore };
    }

    return { person: this.create({ embedding }), isNew: true, confidence: 0 };
  }

  setName(id: string, displayName: string): void {
    this.db.prepare('UPDATE persons SET display_name = ? WHERE id = ?').run(displayName, id);
  }

  setSummary(id: string, summary: string): void {
    this.db.prepare('UPDATE persons SET summary = ? WHERE id = ?').run(summary, id);
  }

  touchLastSeen(id: string): void {
    this.db.prepare('UPDATE persons SET last_seen = ? WHERE id = ?').run(Date.now(), id);
  }

  /**
   * Folds a new utterance embedding into the person's running-average centroid,
   * so the voiceprint sharpens with every confirmed sample. Re-normalizes to
   * unit length to keep cosine comparisons stable.
   */
  updateCentroid(id: string, embedding: Float32Array): void {
    if (!embedding || embedding.length === 0) return;
    const p = this.get(id);
    if (!p) return;

    let next: Float32Array;
    let count: number;
    if (!p.voiceVector || p.voiceVector.length !== embedding.length) {
      next = Float32Array.from(embedding);
      count = 1;
    } else {
      count = p.utterances + 1;
      next = new Float32Array(embedding.length);
      for (let i = 0; i < embedding.length; i++) {
        next[i] = (p.voiceVector[i] * p.utterances + embedding[i]) / count;
      }
    }

    // L2-normalize the centroid.
    let norm = 0;
    for (let i = 0; i < next.length; i++) norm += next[i] * next[i];
    norm = Math.sqrt(norm);
    if (norm > 0) {
      for (let i = 0; i < next.length; i++) next[i] /= norm;
    }

    this.db
      .prepare('UPDATE persons SET voice_vector = ?, dims = ?, utterances = ?, last_seen = ? WHERE id = ?')
      .run(vecToBlob(next), next.length, count, Date.now(), id);
  }
}
