/**
 * Pure scoring for comparing speaker models on the user's own clips
 * (speaker-eval-cli.ts). No model calls here: embeddings come in, numbers go out.
 */
import { decideSpeaker, SPEAKER_MATCH_DEFAULTS } from './speaker-match';

export interface LabelledEmbedding {
  person: string;
  clip: string;
  embedding: Float32Array;
}

function cos(a: Float32Array, b: Float32Array): number {
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return d / Math.sqrt(x * y || 1);
}

/** Every pair's score, split into same-speaker and different-speaker trials. */
export function trialScores(items: LabelledEmbedding[]): { same: number[]; diff: number[] } {
  const same: number[] = [];
  const diff: number[] = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      (items[i].person === items[j].person ? same : diff).push(cos(items[i].embedding, items[j].embedding));
    }
  }
  return { same, diff };
}

/** Equal error rate and the threshold where false accepts ≈ false rejects. */
export function equalErrorRate(same: number[], diff: number[]): { eer: number; threshold: number } {
  if (same.length === 0 || diff.length === 0) return { eer: NaN, threshold: NaN };
  const cands = [...new Set([...same, ...diff])].sort((a, b) => a - b);
  let best = { gap: Infinity, eer: 1, threshold: 0 };
  for (const t of cands) {
    const frr = same.filter((s) => s < t).length / same.length;
    const far = diff.filter((s) => s >= t).length / diff.length;
    const gap = Math.abs(frr - far);
    if (gap < best.gap) best = { gap, eer: (frr + far) / 2, threshold: t };
  }
  return { eer: best.eer, threshold: best.threshold };
}

export interface IdentificationResult {
  tests: number;
  /** Best-scoring enrolled person is the right one (no threshold). */
  top1: number;
  /** Yuri's own decision at `threshold`: right person / close call / wrong person / "new voice". */
  correct: number;
  unsure: number;
  wrong: number;
  newVoice: number;
}

/**
 * Closed-set identification the way Yuri does it: each person enrolled from their first
 * `enrolPerPerson` clips (best-of-exemplars), every later clip identified with decideSpeaker.
 */
export function identification(
  items: LabelledEmbedding[],
  threshold: number,
  enrolPerPerson = 3,
  clipSeconds = 4,
): IdentificationResult {
  const enrolled = new Map<string, Float32Array[]>();
  const tests: LabelledEmbedding[] = [];
  for (const it of items) {
    const ex = enrolled.get(it.person) ?? [];
    if (ex.length < enrolPerPerson) enrolled.set(it.person, [...ex, it.embedding]);
    else tests.push(it);
  }
  const r: IdentificationResult = { tests: tests.length, top1: 0, correct: 0, unsure: 0, wrong: 0, newVoice: 0 };
  for (const t of tests) {
    const ranked = [...enrolled.entries()]
      .map(([id, ex]) => ({ id, score: Math.max(...ex.map((e) => cos(e, t.embedding))) }))
      .sort((a, b) => b.score - a.score);
    if (ranked[0]?.id === t.person) r.top1++;
    const d = decideSpeaker(ranked, { clipSeconds }, { ...SPEAKER_MATCH_DEFAULTS, threshold });
    if (d.kind === 'new') r.newVoice++;
    else if (d.kind === 'unsure') r.unsure++;
    else if (d.id === t.person) r.correct++;
    else r.wrong++;
  }
  return r;
}
