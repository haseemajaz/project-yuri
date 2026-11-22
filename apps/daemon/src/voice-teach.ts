/**
 * Settings → Teach Yuri a voice: a person reads a few short prompts and each recording
 * becomes one of their reference voiceprints (PersonStore.teachVoiceprints).
 *
 * Why: on 2026-11-22 the owner's learned exemplars agreed only 0.39–0.70 with each
 * other (picked up by chance, at any distance, from 2 s clips), so his real voice
 * scored anywhere from 0.38 to 0.70 and 0.5 was a coin flip. A handful of clean,
 * deliberate recordings is the reference that was missing. Local only: no Gemini call.
 *
 * The renderer sends each recording as it is made (`voice_teach_sample`); the daemon
 * checks and embeds it at once, so a bad one can be redone, and keeps the embedding
 * here until `voice_teach_finish` saves the set.
 */
import crypto from 'node:crypto';

/** Shorter clips say more about the words than the voice (speaker-match.ts minEnrolSeconds). */
export const TEACH_MIN_SECONDS = 3;
/** The 2026-11-22 clips nobody could identify were RMS 0.009–0.02; speech near the mic is ~0.05+. */
export const TEACH_MIN_RMS = 0.02;
/** More than this share of samples at full scale = clipped (too loud or too close). */
export const TEACH_MAX_CLIPPED = 0.01;
/** Fewer than this and the set is no better than what conversation picked up. */
export const TEACH_MIN_SAMPLES = 4;
export const TEACH_MAX_SAMPLES = 8;
const SAMPLE_TTL_MS = 30 * 60_000;

export type SampleCheck =
  | { ok: true; seconds: number; rms: number }
  | { ok: false; seconds: number; rms: number; error: string };

/** Is this 16 kHz mono PCM16 recording good enough to teach from? */
export function checkTeachSample(pcm: Buffer): SampleCheck {
  const n = Math.floor(pcm.length / 2);
  const seconds = n / 16000;
  let sq = 0;
  let clipped = 0;
  for (let i = 0; i < n; i++) {
    const x = pcm.readInt16LE(i * 2);
    sq += (x / 32768) ** 2;
    if (x >= 32700 || x <= -32700) clipped++;
  }
  const rms = n ? Math.sqrt(sq / n) : 0;
  if (seconds < TEACH_MIN_SECONDS) return { ok: false, seconds, rms, error: 'Too short. Keep talking for the whole countdown.' };
  if (rms < TEACH_MIN_RMS) return { ok: false, seconds, rms, error: 'Too quiet. Speak up a little or come closer to the mic.' };
  if (n && clipped / n > TEACH_MAX_CLIPPED) return { ok: false, seconds, rms, error: 'Too loud, it distorted. Move back a little.' };
  return { ok: true, seconds, rms };
}

/** Embeddings of accepted samples, waiting for the set to be saved. */
export class TeachSamples {
  private samples = new Map<string, { embedding: Float32Array; at: number }>();

  constructor(private now: () => number = Date.now) {}

  add(embedding: Float32Array): string {
    this.prune();
    const id = crypto.randomUUID();
    this.samples.set(id, { embedding, at: this.now() });
    // A runaway client cannot grow this without bound.
    while (this.samples.size > TEACH_MAX_SAMPLES * 4) this.samples.delete(this.samples.keys().next().value as string);
    return id;
  }

  /** The embeddings for these ids (unknown or expired ones skipped), removed from the store. */
  take(ids: unknown): Float32Array[] {
    this.prune();
    if (!Array.isArray(ids)) return [];
    const out: Float32Array[] = [];
    for (const id of new Set(ids.filter((x): x is string => typeof x === 'string'))) {
      const s = this.samples.get(id);
      if (s) out.push(s.embedding);
      this.samples.delete(id);
    }
    return out;
  }

  private prune(): void {
    const cutoff = this.now() - SAMPLE_TTL_MS;
    for (const [id, s] of this.samples) if (s.at < cutoff) this.samples.delete(id);
  }
}

/** Who a finished set belongs to: an existing person by id, or a name (found or created). */
export function teachTarget(payload: { personId?: unknown; name?: unknown }): { personId: string } | { name: string } | null {
  if (typeof payload.personId === 'string' && payload.personId.trim()) return { personId: payload.personId };
  if (typeof payload.name === 'string') {
    const name = payload.name.trim().replace(/\s+/g, ' ');
    if (name && name.length <= 40) return { name };
  }
  return null;
}
