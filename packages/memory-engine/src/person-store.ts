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
  /** The one voice allowed to answer the user's coding-agent approvals by voice. */
  isOwner: boolean;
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
    isOwner: !!r.is_owner,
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

  /** Max exemplars kept per person — enough to cover natural voice variation. */
  private static readonly MAX_EXEMPLARS = 12;

  /**
   * Store an additional voiceprint exemplar for a person, evicting the oldest past
   * the cap. Several exemplars per person is what makes recognition robust: the same
   * speaker sounds measurably different across utterances, so we compare against the
   * BEST match rather than a single averaged vector.
   */
  addVoiceprint(personId: string, embedding: Float32Array): void {
    if (!embedding || embedding.length === 0) return;
    this.db
      .prepare('INSERT INTO person_voiceprints (id, person_id, vector, dims, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), personId, vecToBlob(embedding), embedding.length, Date.now());

    const ids = this.db
      .prepare('SELECT id FROM person_voiceprints WHERE person_id = ? ORDER BY created_at DESC')
      .all(personId) as Array<{ id: string }>;
    for (const stale of ids.slice(PersonStore.MAX_EXEMPLARS)) {
      this.db.prepare('DELETE FROM person_voiceprints WHERE id = ?').run(stale.id);
    }
  }

  /** All exemplars for a person (empty for legacy rows that only have a centroid). */
  getVoiceprints(personId: string): Float32Array[] {
    const rows = this.db
      .prepare('SELECT vector FROM person_voiceprints WHERE person_id = ?')
      .all(personId) as Array<{ vector: Buffer }>;
    return rows.map((r) => blobToVec(r.vector));
  }

  /**
   * Matches an utterance embedding against stored voiceprints, scoring each person by
   * their BEST-matching exemplar (falling back to the legacy centroid when a person
   * has no exemplars yet). Returns the best person above `threshold`, else creates a
   * new one. Pass a null/empty embedding to always create a fresh (name-only) person.
   */
  identify(embedding: Float32Array | null, threshold: number): IdentifyResult {
    if (!embedding || embedding.length === 0) {
      return { person: this.create(), isNew: true, confidence: 0 };
    }

    let best: Person | null = null;
    let bestScore = -1;
    for (const p of this.listWithVoice()) {
      const candidates = this.getVoiceprints(p.id);
      // Legacy rows (pre-exemplar) still have only a centroid — use it as one candidate.
      if (candidates.length === 0 && p.voiceVector) candidates.push(p.voiceVector);
      for (const c of candidates) {
        if (c.length !== embedding.length) continue;
        const score = cosineSim(c, embedding);
        if (score > bestScore) {
          bestScore = score;
          best = p;
        }
      }
    }

    if (best && bestScore >= threshold) {
      this.touchLastSeen(best.id);
      return { person: this.get(best.id)!, isNew: false, confidence: bestScore };
    }

    const created = this.create({ embedding });
    this.addVoiceprint(created.id, embedding);
    return { person: created, isNew: true, confidence: bestScore > 0 ? bestScore : 0 };
  }

  /**
   * Fold every other person into `keepId` (names, exemplars, message attribution) and
   * delete the duplicates. Recovering from fragmented identities: the same speaker had
   * been split across many rows before best-of-N matching existed.
   */
  mergeInto(keepId: string, dropIds: string[]): number {
    let moved = 0;
    const tx = this.db.transaction(() => {
      for (const dropId of dropIds) {
        if (dropId === keepId) continue;
        this.db.prepare('UPDATE person_voiceprints SET person_id = ? WHERE person_id = ?').run(keepId, dropId);
        this.db.prepare('UPDATE messages SET person_id = ? WHERE person_id = ?').run(keepId, dropId);
        this.db.prepare('DELETE FROM persons WHERE id = ?').run(dropId);
        moved++;
      }
      // Trim exemplars back to the cap after merging.
      const ids = this.db
        .prepare('SELECT id FROM person_voiceprints WHERE person_id = ? ORDER BY created_at DESC')
        .all(keepId) as Array<{ id: string }>;
      for (const stale of ids.slice(PersonStore.MAX_EXEMPLARS)) {
        this.db.prepare('DELETE FROM person_voiceprints WHERE id = ?').run(stale.id);
      }
    });
    tx();
    return moved;
  }

  getOwner(): Person | null {
    const row = this.db.prepare('SELECT * FROM persons WHERE is_owner = 1 LIMIT 1').get() as any;
    return row ? rowToPerson(row) : null;
  }

  /** At most one owner: clears everyone else in the same transaction; null clears all. */
  setOwner(id: string | null): void {
    this.db.transaction(() => {
      this.db.prepare('UPDATE persons SET is_owner = 0 WHERE is_owner = 1').run();
      if (id !== null) this.db.prepare('UPDATE persons SET is_owner = 1 WHERE id = ?').run(id);
    })();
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
