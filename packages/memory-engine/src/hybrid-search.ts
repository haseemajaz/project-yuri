// packages/memory-engine/src/hybrid-search.ts
//
// Reciprocal Rank Fusion of a keyword ranking (FTS5) and a semantic one (cosine).
// Each finds what the other misses: FTS5 nails exact tokens — a variable name, an
// error string, a ticket id — that embeddings blur, and embeddings find the same
// idea said in different words. RRF combines them by RANK, not score, so FTS5's
// bm25 numbers and cosine similarities never have to be put on one scale.

/** The standard RRF constant: damps how much the very top rank dominates. */
export const RRF_K = 60;

const DAY_MS = 86_400_000;

export interface FusionOptions {
  /** Weight of the keyword ranking. Default 1. */
  ftsWeight?: number;
  /** Weight of the semantic ranking. Default 1. */
  vecWeight?: number;
  /** Time scale of the recency decay, in days. Default 30. */
  decayDays?: number;
  now?: number;
}

/**
 * How much a hit's age discounts it: 1 for now, falling toward 0.5.
 *
 * Floored at 0.5 rather than decaying to nothing (a plain exp(-age/30) would
 * leave a 3-month-old exact match at 5%): an old decision that matches is still
 * the answer to "what did we decide about X" — recency should break ties, not
 * erase relevance.
 */
export function recencyMultiplier(ageMs: number, decayDays = 30): number {
  const days = Math.max(0, ageMs) / DAY_MS;
  return 0.5 + 0.5 * Math.exp(-days / decayDays);
}

/**
 * Fuse two rankings (best first) into one. An item in both lists scores the sum
 * of its two reciprocal ranks, so agreement between the methods wins. Ties keep
 * the newer item first.
 */
export function fuseRankings<T extends { id: string; ts: number }>(
  keyword: T[],
  semantic: T[],
  k: number,
  opts: FusionOptions = {},
): Array<{ item: T; score: number }> {
  const wFts = opts.ftsWeight ?? 1;
  const wVec = opts.vecWeight ?? 1;
  const now = opts.now ?? Date.now();
  const fused = new Map<string, { item: T; rrf: number }>();
  const add = (list: T[], weight: number) => {
    list.forEach((item, i) => {
      const entry = fused.get(item.id) ?? { item, rrf: 0 };
      entry.rrf += weight / (RRF_K + i + 1); // ranks are 1-based
      fused.set(item.id, entry);
    });
  };
  add(keyword, wFts);
  add(semantic, wVec);
  return [...fused.values()]
    .map(({ item, rrf }) => ({ item, score: rrf * recencyMultiplier(now - item.ts, opts.decayDays) }))
    .sort((a, b) => b.score - a.score || b.item.ts - a.item.ts)
    .slice(0, k);
}
