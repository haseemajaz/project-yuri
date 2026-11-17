/**
 * Who said this utterance — the decision on top of PersonStore.rank. Pure.
 *
 * Learned on 2026-11-16 with three people at one mic: matching "best above the
 * threshold" and enrolling every match made two similar voices share one person
 * and let one person's polluted exemplars win almost every clip. So:
 *  - a close call between two people is UNSURE: no switch to a stranger, no enrolment;
 *  - only a confident match on a long enough clip becomes a new exemplar;
 *  - a short clip never creates a person (it says more about the words than the voice).
 */
import { DEFAULT_SPEAKER_THRESHOLD, SPEAKER_THRESHOLD_MAX, SPEAKER_THRESHOLD_MIN } from '@yuri/shared-types';

export interface RankedVoice {
  id: string;
  score: number;
}

export interface SpeakerMatchOptions {
  /** Score at or above which a clip can be that person. */
  threshold: number;
  /** A runner-up this close to the best (both above the threshold) makes it a close call. */
  margin: number;
  /** How far above the threshold a match must be before its clip is enrolled. */
  enrolMargin: number;
  /** Shortest clip that may be enrolled or start a new person. */
  minEnrolSeconds: number;
}

/** On ResNet34's scale, where the same person averages ~0.79 and others ~0.12. */
export const SPEAKER_MATCH_DEFAULTS: Omit<SpeakerMatchOptions, 'threshold'> = {
  margin: 0.05,
  enrolMargin: 0.08,
  minEnrolSeconds: 3,
};

/**
 * The configured match threshold, or the default, kept inside the range Settings offers.
 * A hand-edited config.json can say anything; outside the range ResNet34 either merges
 * different people (too low) or never recognises anyone again (too high).
 */
export function clampSpeakerThreshold(value: number | undefined | null): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_SPEAKER_THRESHOLD;
  return Math.min(SPEAKER_THRESHOLD_MAX, Math.max(SPEAKER_THRESHOLD_MIN, value));
}

export type SpeakerDecision =
  /** That person; `enrol` = keep this clip as one of their exemplars. */
  | { kind: 'match'; id: string; score: number; enrol: boolean }
  /** Can't tell. `id` is who to keep believing (undefined: nobody yet); never enrolled. */
  | { kind: 'unsure'; id: string | undefined; score: number }
  /** A voice no stored person matches: create one, enrolling this clip. */
  | { kind: 'new'; score: number };

export function decideSpeaker(
  ranked: RankedVoice[],
  input: { clipSeconds: number; currentId?: string },
  opts: SpeakerMatchOptions,
): SpeakerDecision {
  const [top, second] = ranked;
  if (!top || top.score < opts.threshold) {
    const score = top ? Math.max(0, top.score) : 0;
    // Too short to trust as a new voice: keep whoever is speaking.
    if (input.clipSeconds < opts.minEnrolSeconds) return { kind: 'unsure', id: input.currentId, score };
    return { kind: 'new', score };
  }

  if (second && second.score >= opts.threshold && top.score - second.score < opts.margin) {
    const keep = input.currentId === top.id || input.currentId === second.id ? input.currentId : top.id;
    return { kind: 'unsure', id: keep, score: top.score };
  }

  const enrol = top.score >= opts.threshold + opts.enrolMargin && input.clipSeconds >= opts.minEnrolSeconds;
  return { kind: 'match', id: top.id, score: top.score, enrol };
}

/**
 * Continuous mode: Gemini takes the turn itself, so the turn's text and the clip that
 * identified its speaker arrive separately (the clip at the end of the speech, often
 * after the transcript started and sometimes after the turn completed). This keeps
 * the identified speakers with their times and answers "who spoke in this turn".
 */
export class TurnSpeakers {
  private heard: Array<{ personId: string; at: number }> = [];

  /** An identified (or kept) speaker for a clip that ended at `at`. */
  note(personId: string, at: number): void {
    this.heard.push({ personId, at });
    if (this.heard.length > 50) this.heard.splice(0, this.heard.length - 50);
  }

  /**
   * The speaker heard most in [from − slackMs, to + slackMs], ties to the latest.
   * Null when nobody was identified in that window.
   */
  speakerFor(from: number, to: number, slackMs = 3000): string | null {
    const counts = new Map<string, { n: number; last: number }>();
    for (const h of this.heard) {
      if (h.at < from - slackMs || h.at > to + slackMs) continue;
      const c = counts.get(h.personId) ?? { n: 0, last: 0 };
      counts.set(h.personId, { n: c.n + 1, last: Math.max(c.last, h.at) });
    }
    let best: string | null = null;
    let bestN = 0;
    let bestLast = -1;
    for (const [id, c] of counts) {
      if (c.n > bestN || (c.n === bestN && c.last > bestLast)) {
        best = id;
        bestN = c.n;
        bestLast = c.last;
      }
    }
    return best;
  }

  clear(): void {
    this.heard = [];
  }
}
