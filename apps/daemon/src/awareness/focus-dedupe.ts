/** A same-app title change under 2 min is usually window noise (cursor line, scroll
 *  position), not real navigation — a constant until the `awareness` config section exists. */
export const TITLE_COOLDOWN_MS = 120_000;

/** One poll of the frontmost app + window title, with its own timestamp.
 *  The deduper owns only the rules — the poller owns the clock, so `ts` is caller-supplied. */
export interface FocusSample {
  app: string;
  title: string;
  ts: number;
}

export type FocusDedupeReason = 'first' | 'app-change' | 'title-change' | 'identical' | 'title-cooldown';

export interface FocusDecision {
  record: boolean;
  reason: FocusDedupeReason;
}

/**
 * Decides which focus samples are worth recording. Pure and step-driven: every
 * decision comes from what the caller feeds in, so tests drive time by hand.
 */
export class FocusDedupe {
  /** The most recent RECORDED sample — skipped ones leave it where it was, so the
   *  title cooldown below is measured from the last row actually written. */
  private lastRecorded: FocusSample | null = null;

  next(sample: FocusSample): FocusDecision {
    const prev = this.lastRecorded;
    if (!prev) {
      this.lastRecorded = sample;
      return { record: true, reason: 'first' };
    }
    if (sample.app === prev.app && sample.title === prev.title) {
      // Identical sample: the 10 s poll keeps handing back the same view while
      // the user is parked; recording each would flood awareness.
      return { record: false, reason: 'identical' };
    }
    if (sample.app !== prev.app) {
      this.lastRecorded = sample;
      return { record: true, reason: 'app-change' };
    }
    // Same app, changed title: measure from the last RECORDED sample, not the last
    // seen one — otherwise continuous scrolling (clock, cursor line) would push the
    // cooldown forward forever and a real navigation would never be recorded.
    if (sample.ts - prev.ts < TITLE_COOLDOWN_MS) {
      return { record: false, reason: 'title-cooldown' };
    }
    this.lastRecorded = sample;
    return { record: true, reason: 'title-change' };
  }
}
