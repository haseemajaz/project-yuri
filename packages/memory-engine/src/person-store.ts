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
  /** As stated ("she/her"); null = unknown, never inferred from a voice or a name. */
  pronouns: string | null;
}

/** One person's best voice match for an utterance (see PersonStore.rank). */
export interface PersonScore {
  person: Person;
  /** Cosine similarity of this person's best-matching exemplar. */
  score: number;
}

export interface IdentifyResult {
  person: Person;
  /** True when no stored voiceprint matched and a new person row was created. */
  isNew: boolean;
  /** Cosine similarity of the best match (0 when isNew). */
  confidence: number;
}

/** The speaker model of voiceprints saved before models were recorded. */
export const LEGACY_VOICE_MODEL = 'wavlm';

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
    pronouns: r.pronouns ?? null,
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
      .prepare('SELECT * FROM persons WHERE voice_vector IS NOT NULL OR id IN (SELECT person_id FROM person_voiceprints)')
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
  addVoiceprint(personId: string, embedding: Float32Array, model: string = LEGACY_VOICE_MODEL): string | null {
    if (!embedding || embedding.length === 0) return null;
    const id = crypto.randomUUID();
    this.db
      .prepare('INSERT INTO person_voiceprints (id, person_id, vector, dims, created_at, model) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, personId, vecToBlob(embedding), embedding.length, Date.now(), model);

    // The cap is per model: switching models must not evict the other one's exemplars.
    // Taught exemplars sort first, so learning from conversation evicts its own oldest.
    const ids = this.db
      .prepare(`SELECT id FROM person_voiceprints WHERE person_id = ? AND COALESCE(model, '${LEGACY_VOICE_MODEL}') = ?
                ORDER BY (source = 'taught') DESC, created_at DESC`)
      .all(personId, model) as Array<{ id: string }>;
    for (const stale of ids.slice(PersonStore.MAX_EXEMPLARS)) {
      this.db.prepare('DELETE FROM person_voiceprints WHERE id = ?').run(stale.id);
    }
    return id;
  }

  /** At most this many taught exemplars, so conversation can still add a few of its own. */
  static readonly MAX_TAUGHT = 8;

  /**
   * Replace a person's taught exemplars for `model` with these (a new teaching session
   * supersedes the last one), then trim the learned ones to what is left of the cap,
   * keeping those that agree best with the taught set: learned exemplars are picked up
   * by chance (any distance, any clip), the taught ones are the reference.
   */
  teachVoiceprints(personId: string, embeddings: Float32Array[], model: string): void {
    const taught = embeddings.filter((e) => e && e.length > 0).slice(0, PersonStore.MAX_TAUGHT);
    if (taught.length === 0) return;
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM person_voiceprints WHERE person_id = ? AND model = ? AND source = 'taught'`).run(personId, model);
      const now = Date.now();
      const ins = this.db.prepare(
        `INSERT INTO person_voiceprints (id, person_id, vector, dims, created_at, model, source) VALUES (?, ?, ?, ?, ?, ?, 'taught')`,
      );
      taught.forEach((e, i) => ins.run(crypto.randomUUID(), personId, vecToBlob(e), e.length, now + i, model));
      const learned = this.db
        .prepare(`SELECT id, vector FROM person_voiceprints WHERE person_id = ? AND model = ? AND source IS NOT 'taught'`)
        .all(personId, model) as Array<{ id: string; vector: Buffer }>;
      const agree = (b: Buffer) => {
        const v = blobToVec(b);
        return taught.reduce((sum, t) => sum + (t.length === v.length ? cosineSim(t, v) : -1), 0) / taught.length;
      };
      const ranked = learned.map((r) => ({ id: r.id, score: agree(r.vector) })).sort((a, b) => b.score - a.score);
      const room = Math.max(0, PersonStore.MAX_EXEMPLARS - taught.length);
      const drop = this.db.prepare('DELETE FROM person_voiceprints WHERE id = ?');
      for (const r of ranked.slice(room)) drop.run(r.id);
    })();
  }

  /** How the exemplars of `model` agree with each other: mean pairwise cosine (null below 2). */
  voiceConsistency(personId: string, model: string): number | null {
    const v = this.getVoiceprints(personId, model);
    if (v.length < 2) return null;
    let sum = 0;
    let n = 0;
    for (let i = 0; i < v.length; i++) {
      for (let j = i + 1; j < v.length; j++) {
        if (v[i].length !== v[j].length) continue;
        sum += cosineSim(v[i], v[j]);
        n++;
      }
    }
    return n ? sum / n : null;
  }

  /** Take back one exemplar — one that was enrolled to the wrong person. */
  deleteVoiceprint(id: string): void {
    this.db.prepare('DELETE FROM person_voiceprints WHERE id = ?').run(id);
  }

  /** The person with this display name (trimmed, case-insensitive), most recently seen first. */
  findByName(name: string): Person | null {
    const n = name.trim();
    if (!n) return null;
    const row = this.db
      .prepare('SELECT * FROM persons WHERE display_name = ? COLLATE NOCASE ORDER BY last_seen DESC LIMIT 1')
      .get(n) as any;
    return row ? rowToPerson(row) : null;
  }

  /**
   * How a person's voice is known to `model`: taught (Settings → Teach Yuri a voice) vs
   * learned from conversation, when each was last added, and how many exemplars only an
   * older model can use. For Settings → Known voices.
   */
  voiceSummary(personId: string, model: string): {
    taught: number;
    learned: number;
    otherModels: number;
    taughtAt: number | null;
    learnedAt: number | null;
  } {
    const rows = this.db
      .prepare(`SELECT COALESCE(model, '${LEGACY_VOICE_MODEL}') AS m, source, COUNT(*) AS n, MAX(created_at) AS at
                FROM person_voiceprints WHERE person_id = ? GROUP BY m, source`)
      .all(personId) as Array<{ m: string; source: string | null; n: number; at: number }>;
    const out = { taught: 0, learned: 0, otherModels: 0, taughtAt: null as number | null, learnedAt: null as number | null };
    for (const r of rows) {
      if (r.m !== model) out.otherModels += r.n;
      else if (r.source === 'taught') { out.taught += r.n; out.taughtAt = r.at; }
      else { out.learned += r.n; out.learnedAt = r.at; }
    }
    return out;
  }

  /** A person's exemplars (all models, or one), empty for legacy rows that only have a centroid. */
  getVoiceprints(personId: string, model?: string): Float32Array[] {
    const rows = (model === undefined
      ? this.db.prepare('SELECT vector FROM person_voiceprints WHERE person_id = ?').all(personId)
      : this.db
          .prepare(`SELECT vector FROM person_voiceprints WHERE person_id = ? AND COALESCE(model, '${LEGACY_VOICE_MODEL}') = ?`)
          .all(personId, model)) as Array<{ vector: Buffer }>;
    return rows.map((r) => blobToVec(r.vector));
  }

  /** How many exemplars a person has per speaker model. */
  voiceprintCounts(personId: string): Record<string, number> {
    const rows = this.db
      .prepare(`SELECT COALESCE(model, '${LEGACY_VOICE_MODEL}') AS m, COUNT(*) AS n FROM person_voiceprints WHERE person_id = ? GROUP BY m`)
      .all(personId) as Array<{ m: string; n: number }>;
    return Object.fromEntries(rows.map((r) => [r.m, r.n]));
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

    const [top] = this.rank(embedding);
    if (top && top.score >= threshold) {
      this.touchLastSeen(top.person.id);
      return { person: this.get(top.person.id)!, isNew: false, confidence: top.score };
    }

    const created = this.create({ embedding });
    this.addVoiceprint(created.id, embedding);
    return { person: created, isNew: true, confidence: top && top.score > 0 ? top.score : 0 };
  }

  /**
   * Every person with a voiceprint of the same dimension, scored by their BEST-matching
   * exemplar (the legacy centroid when they have none), highest first. Read-only: the
   * caller decides whether this is a match, a close call or a new voice. Only exemplars
   * of `model` are compared: two models' vectors can share a dimension and still mean
   * nothing to each other.
   */
  rank(embedding: Float32Array, model: string = LEGACY_VOICE_MODEL): PersonScore[] {
    if (!embedding || embedding.length === 0) return [];
    const out: PersonScore[] = [];
    for (const p of this.listWithVoice()) {
      const candidates = this.getVoiceprints(p.id, model);
      // Legacy rows (pre-exemplar) still have only a WavLM centroid — use it as one candidate.
      if (candidates.length === 0 && model === LEGACY_VOICE_MODEL && p.voiceVector && this.getVoiceprints(p.id).length === 0) {
        candidates.push(p.voiceVector);
      }
      let best = -Infinity;
      for (const c of candidates) {
        if (c.length !== embedding.length) continue;
        best = Math.max(best, cosineSim(c, embedding));
      }
      if (best > -Infinity) out.push({ person: p, score: best });
    }
    return out.sort((a, b) => b.score - a.score);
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
      // Trim exemplars back to the cap after merging, per model like addVoiceprint: old
      // WavLM prints must never crowd out the model that is actually matching.
      const rows = this.db
        .prepare(`SELECT id, COALESCE(model, '${LEGACY_VOICE_MODEL}') AS m FROM person_voiceprints WHERE person_id = ?
                  ORDER BY (source = 'taught') DESC, created_at DESC`)
        .all(keepId) as Array<{ id: string; m: string }>;
      const kept = new Map<string, number>();
      for (const r of rows) {
        const n = (kept.get(r.m) ?? 0) + 1;
        kept.set(r.m, n);
        if (n > PersonStore.MAX_EXEMPLARS) this.db.prepare('DELETE FROM person_voiceprints WHERE id = ?').run(r.id);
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

  setPronouns(id: string, pronouns: string | null): void {
    this.db.prepare('UPDATE persons SET pronouns = ? WHERE id = ?').run(pronouns, id);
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
