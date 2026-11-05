// apps/daemon/src/awareness/screen-sampler.ts
//
// The 'screen' producer of ambient awareness: a downscaled JPEG frame becomes a
// ONE-line summary in the awareness store, and the image is discarded. Every
// sample is one call on the memory-model bucket (CLAUDE.md §6), so it is metered
// exactly like day compaction (thread/day-compactor.ts): ≥15 min apart, ≤48 a
// day, a daily-quota 429 latches off until the next local day, an overload 503
// retries in 1/5/15 min, and the text pool's cooldown is respected.
//
// Fail-open throughout: a latched quota, a cooling pool, a model failure or an
// empty summary means no row and no error toast — awareness just stays sparser.

import type { AwarenessStore } from '@yuri/memory-engine';
import { localDayKey } from '@yuri/memory-engine';
import { describeError } from '../activity-log';
import { isDailyQuota, isOverloaded } from '../brain/transient';
import { frameHash } from './frame-hash';
import { AWARENESS_SCREEN_DAILY_CAP, AWARENESS_SCREEN_MIN_GAP_MS, shouldSample } from './sampler-policy';

export { AWARENESS_SCREEN_DAILY_CAP, AWARENESS_SCREEN_MIN_GAP_MS } from './sampler-policy';

/** The title of the quota note, so the daemon can route it through its own once-a-day guard. */
export const AWARENESS_QUOTA_TITLE = 'awareness · quota';

/** kv: the local day a daily-quota answer latched screen sampling off. Persisted, so a restart that day honours it. */
const QUOTA_DAY_KEY = 'awareness_quota_day';
/** kv: samples already called for this local day, keyed by day like the compactor's calls. */
const samplesKey = (day: string) => `awareness_samples:${day}`;

/** One stored line must stay one line: a model that ignores the prompt gets cut, not trusted. */
const SUMMARY_CAP = 200;

/** The retry ladder for an overloaded model (attempt 0 = first retry), or null to stop. */
export function screenRetryDelayMs(attempt: number): number | null {
  return [60_000, 300_000, 900_000][attempt] ?? null;
}

/** The slice of ThreadStore the latch and the counter live in (its kv/setKv API). */
export interface AwarenessKv {
  getKv(key: string): string | undefined;
  setKv(key: string, value: string): void;
}

export interface ScreenSamplerDeps {
  store: Pick<AwarenessStore, 'record'>;
  kv: AwarenessKv;
  /** ONE memory-model call for a frame. Injected so a test never spends quota;
   *  production wires the pooled text provider (server.ts summarizeScreenFrame). */
  summarize: (frame: string) => Promise<string>;
  /** Keys configured (keyPool.keyCount > 0). */
  canCall: () => boolean;
  /** The text pool is cooling (keyPool.isExhausted(modelGroups().text)). */
  coolingDown: () => boolean;
  scheduleRetry: (rerun: () => void) => void;
  clearRetry: () => void;
  record: (e: { kind: 'system' | 'error'; status: 'ok' | 'info' | 'failed'; title: string; detail?: string }) => void;
  now?: () => number;
  timeZone?: string;
  dailyCap?: number;
  minGapMs?: number;
}

/**
 * Turns offered frames into stored one-liners. Driven, not polling: the daemon's
 * `video` handler hands it every frame the renderer posts (same frames Live
 * gets), and it decides which of them is worth a call.
 */
export class ScreenSampler {
  /** The hash last sampled — an unchanged frame is worth nothing at all. */
  private lastHash = '';
  /** When it was sampled; the gap is measured from here, not from the last frame seen. */
  private lastSampleTs = 0;
  /** The most recent frame, in memory only: an overload retry re-sends it. Never
   *  written to disk, the database or a log — retention keeps nothing but the hash. */
  private lastFrame = '';
  private stopped = false;
  /** One model call at a time: a frame that lands while one is in flight is dropped.
   *  The next frame will differ anyway, and two overlapping calls would spend twice. */
  private inFlight = false;
  /** The local day a quota / failure note was last recorded — one a day is enough. */
  private quotaNotedDay = '';
  private failureNotedDay = '';

  constructor(private deps: ScreenSamplerDeps) {}

  stop(): void { this.stopped = true; }

  /** Never rejects: a frame must never take the voice process down with it. */
  async offer(frame: string): Promise<void> {
    await this.runSample(frame, false);
  }

  /**
   * `force` skips the policy (gap, cap, hash): only the retry path uses it, to
   * re-take the very frame an overloaded model already cost a call for.
   */
  private async runSample(frame: string, force: boolean): Promise<void> {
    if (this.stopped || !frame) return;
    const ts = this.now();
    const hash = frameHash(frame);
    if (!force) {
      const decision = shouldSample({
        now: ts,
        lastSampleTs: this.lastSampleTs,
        hash,
        lastHash: this.lastHash,
        sampledToday: this.samplesToday(),
        dailyCap: this.deps.dailyCap ?? AWARENESS_SCREEN_DAILY_CAP,
        minGapMs: this.deps.minGapMs ?? AWARENESS_SCREEN_MIN_GAP_MS,
        hashChanged: hash !== this.lastHash,
      });
      if (!decision.ok) return;
    }
    // Metering gates, in the compactor's order: the persisted quota latch first,
    // then the pool. None of them costs a request to check.
    if (this.deps.kv.getKv(QUOTA_DAY_KEY) === this.today()) return;
    if (this.deps.coolingDown() || !this.deps.canCall()) return;
    // Superseded before anything is spent: a frame that lands while a call is in
    // flight is dropped here, so neither the counter nor the baseline moves for it.
    if (this.inFlight) return;
    // The baseline moves BEFORE the call: a call that spent a request must not be
    // spent again on the next frame, whatever comes back.
    this.lastHash = hash;
    this.lastSampleTs = ts;
    this.noteSampleCall();
    this.lastFrame = frame;
    this.inFlight = true;

    let summary: string;
    try {
      summary = (await this.deps.summarize(frame)).trim();
    } catch (err) {
      this.inFlight = false;
      this.failed(err);
      return;
    }
    this.inFlight = false;
    this.deps.clearRetry();
    if (!summary) return;
    try {
      this.deps.store.record({ ts, kind: 'screen', summary: summary.slice(0, SUMMARY_CAP) });
    } catch (err) {
      // A row that could not be written is an operational failure, not a reason to drop the frame path.
      this.deps.record({ kind: 'error', status: 'failed', title: 'awareness · screen sample lost', detail: describeError(err).slice(0, 200) });
    }
  }

  /** A call that came back as an error: latch on quota, retry on overload, note and drop otherwise. */
  private failed(err: unknown): void {
    if (isDailyQuota(err)) {
      // A spent daily quota does not come back sooner, so the rest of the day is skipped.
      this.deps.kv.setKv(QUOTA_DAY_KEY, this.today());
      this.noteQuota();
      return;
    }
    // isOverloaded already excludes quota/auth errors; a 503 costs no quota, so the
    // frame that paid for it is re-sent on the next rung of the ladder.
    if (isOverloaded(err)) {
      this.deps.scheduleRetry(() => { void this.runSample(this.lastFrame, true); });
      return;
    }
    this.noteFailure(err);
  }

  private samplesToday(): number {
    return Number(this.deps.kv.getKv(samplesKey(this.today())) ?? 0) || 0;
  }

  /** Every call that spent a request is counted, failures included — same rule as the compactor. */
  private noteSampleCall(): void {
    const key = samplesKey(this.today());
    this.deps.kv.setKv(key, String(this.samplesToday() + 1));
  }

  private noteQuota(): void {
    const today = this.today();
    if (this.quotaNotedDay === today) return;
    this.quotaNotedDay = today;
    this.deps.record({
      kind: 'system',
      status: 'info',
      title: AWARENESS_QUOTA_TITLE,
      detail: 'The daily Gemini quota is spent, so screen awareness pauses until tomorrow — it costs nothing, and the timeline just stays sparser.',
    });
  }

  private noteFailure(err: unknown): void {
    const day = this.today();
    if (this.failureNotedDay === day) return;
    this.failureNotedDay = day;
    this.deps.record({ kind: 'error', status: 'failed', title: 'awareness · screen sample failed', detail: describeError(err).slice(0, 200) });
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private today(): string {
    return localDayKey(this.now(), this.deps.timeZone);
  }
}
