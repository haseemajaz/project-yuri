// apps/daemon/src/awareness/sampler-policy.ts
//
// Whether this screen frame is worth ONE memory-model call (CLAUDE.md §6). Pure:
// the caller owns the clock, the frame hash and the day's counter, so the rules
// are decidable from plain numbers — no model, no store, no timers.

/** Screen samples this Mac may produce per local day. Each one is a Gemini call
 *  on the memory bucket, so the cap is the hard stop; 48 ≈ one every 30 min awake. */
export const AWARENESS_SCREEN_DAILY_CAP = 48;

/** Default minimum gap between two samples: 15 min. A faster cadence buys nothing
 *  the user would ever be asked about, and every sample spends quota. */
export const AWARENESS_SCREEN_MIN_GAP_MS = 15 * 60 * 1000;

/** Which rule refused — kept so the sampler can say why it stayed quiet. */
export type SamplerRefusal = 'unchanged' | 'gap' | 'daily-cap';

export interface ShouldSampleInput {
  /** Now (epoch ms). */
  now: number;
  /** When the last sample was TAKEN (not when the last frame was seen); 0 = never. */
  lastSampleTs: number;
  /** This frame's hash. */
  hash: string;
  /** The hash that was last sampled. */
  lastHash: string;
  /** Samples already spent this local day. */
  sampledToday: number;
  dailyCap: number;
  minGapMs: number;
  /** The caller's verdict that this frame's bytes differ from the sampled one. */
  hashChanged: boolean;
}

export interface ShouldSampleResult {
  ok: boolean;
  reason?: SamplerRefusal;
}

/**
 * Decides whether a changed frame may be sampled. Cheapest gate first: an
 * unchanged frame never needs the clock read, and a spent cap never needs it.
 */
export function shouldSample(i: ShouldSampleInput): ShouldSampleResult {
  if (!i.hashChanged) return { ok: false, reason: 'unchanged' };
  // lastSampleTs 0 (or negative) = nothing sampled yet this process: the very first
  // frame is never held back by a gap measured from the epoch.
  if (i.lastSampleTs > 0 && i.now - i.lastSampleTs < i.minGapMs) return { ok: false, reason: 'gap' };
  if (i.sampledToday >= i.dailyCap) return { ok: false, reason: 'daily-cap' };
  return { ok: true };
}
