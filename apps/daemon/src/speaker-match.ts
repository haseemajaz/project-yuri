/**
 * Who said this utterance — the decision on top of PersonStore.rank. Pure.
 *
 * Learned on 2026-11-16 with three people at one mic: matching "best above the
 * threshold" and enrolling every match made two similar voices share one person
 * and let one person's polluted exemplars win almost every clip. So:
 *  - a close call between two people is UNSURE: no switch to a stranger, no enrolment;
 *  - only a confident match on a long enough clip becomes a new exemplar;
 *  - a short clip never creates a person (it says more about the words than the voice).
 *
 * And on 2026-11-22, one owner at a MacBook mic: his own exemplars agreed only 0.39–0.70
 * with each other, so a real "Hey Yuri" scored 0.38 and became a new person ("I don't
 * recognise your voice"), while his 2–2.7 s matches at 0.70 never taught anything. So:
 *  - a score just under the threshold (the grey zone) is UNSURE, never a new person;
 *  - a very confident match teaches from a 2 s clip too.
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
  /** Below the threshold by less than this: probably a known voice heard badly → unsure, not new. */
  greyZone: number;
  /** A clip this long (shorter than minEnrolSeconds) may still teach when the match is very confident... */
  shortEnrolSeconds: number;
  /** ...this far above the threshold. */
  shortEnrolMargin: number;
}

/** On ResNet34's scale, where the same person averages ~0.79 and others ~0.12. */
export const SPEAKER_MATCH_DEFAULTS: Omit<SpeakerMatchOptions, 'threshold'> = {
  margin: 0.05,
  enrolMargin: 0.08,
  minEnrolSeconds: 3,
  greyZone: 0.15,
  shortEnrolSeconds: 2,
  shortEnrolMargin: 0.15,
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
    // Nearly someone we know: keep whoever is speaking, else guess that person. A
    // stranger scores far lower on ResNet34 (~0.12 average), so this rarely misnames one.
    if (top && top.score >= opts.threshold - opts.greyZone) {
      return { kind: 'unsure', id: input.currentId ?? top.id, score };
    }
    // Too short to trust as a new voice: keep whoever is speaking.
    if (input.clipSeconds < opts.minEnrolSeconds) return { kind: 'unsure', id: input.currentId, score };
    return { kind: 'new', score };
  }

  if (second && second.score >= opts.threshold && top.score - second.score < opts.margin) {
    const keep = input.currentId === top.id || input.currentId === second.id ? input.currentId : top.id;
    return { kind: 'unsure', id: keep, score: top.score };
  }

  const enrol =
    (top.score >= opts.threshold + opts.enrolMargin && input.clipSeconds >= opts.minEnrolSeconds) ||
    (top.score >= opts.threshold + opts.shortEnrolMargin && input.clipSeconds >= opts.shortEnrolSeconds);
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
