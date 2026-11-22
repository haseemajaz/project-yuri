import { describe, it, expect } from 'vitest';
import { clampSpeakerThreshold, decideSpeaker, TurnSpeakers, SPEAKER_MATCH_DEFAULTS } from './speaker-match';
import { DEFAULT_SPEAKER_THRESHOLD, SPEAKER_THRESHOLD_MAX, SPEAKER_THRESHOLD_MIN } from '@yuri/shared-types';

const opts = { ...SPEAKER_MATCH_DEFAULTS, threshold: 0.75 };

describe('decideSpeaker', () => {
  it('matches and enrols a confident, long clip', () => {
    const d = decideSpeaker([{ id: 'a', score: 0.9 }, { id: 'b', score: 0.6 }], { clipSeconds: 4 }, opts);
    expect(d).toEqual({ kind: 'match', id: 'a', score: 0.9, enrol: true });
  });

  it('matches but does not enrol a marginal score', () => {
    const d = decideSpeaker([{ id: 'a', score: 0.78 }], { clipSeconds: 5 }, opts);
    expect(d).toMatchObject({ kind: 'match', id: 'a', enrol: false });
  });

  it('matches but does not enrol a short clip', () => {
    const d = decideSpeaker([{ id: 'a', score: 0.95 }], { clipSeconds: 1.5 }, opts);
    expect(d).toMatchObject({ kind: 'match', enrol: false });
  });

  // 2026-11-22: continuous-mode clips are 2–2.7 s, so a 3 s minimum meant matches never taught.
  it('enrols a 2 s clip only when the match is very confident', () => {
    const o = { ...SPEAKER_MATCH_DEFAULTS, threshold: 0.5 };
    expect(decideSpeaker([{ id: 'a', score: 0.7 }], { clipSeconds: 2.1 }, o)).toMatchObject({ kind: 'match', enrol: true });
    expect(decideSpeaker([{ id: 'a', score: 0.6 }], { clipSeconds: 2.1 }, o)).toMatchObject({ kind: 'match', enrol: false });
    expect(decideSpeaker([{ id: 'a', score: 0.6 }], { clipSeconds: 3.2 }, o)).toMatchObject({ kind: 'match', enrol: true });
  });

  // 2026-11-22: the owner's "Hey Yuri" scored 0.38 at 0.5 and became a new person.
  it('is unsure in the grey zone just under the threshold, never a new person', () => {
    const o = { ...SPEAKER_MATCH_DEFAULTS, threshold: 0.5 };
    expect(decideSpeaker([{ id: 'ankur', score: 0.38 }], { clipSeconds: 3.6 }, o))
      .toEqual({ kind: 'unsure', id: 'ankur', score: 0.38 });
    expect(decideSpeaker([{ id: 'ankur', score: 0.38 }], { clipSeconds: 3.6, currentId: 'ritu' }, o))
      .toMatchObject({ kind: 'unsure', id: 'ritu' });
    expect(decideSpeaker([{ id: 'ankur', score: 0.3 }], { clipSeconds: 3.6 }, o)).toEqual({ kind: 'new', score: 0.3 });
  });

  // 2026-11-16: two similar voices scored within a few hundredths of each other.
  it('is unsure on a close call and keeps the current speaker when they are in it', () => {
    const ranked = [{ id: 'ankur', score: 0.86 }, { id: 'ritu', score: 0.84 }];
    expect(decideSpeaker(ranked, { clipSeconds: 4, currentId: 'ritu' }, opts))
      .toEqual({ kind: 'unsure', id: 'ritu', score: 0.86 });
    expect(decideSpeaker(ranked, { clipSeconds: 4, currentId: 'someone-else' }, opts))
      .toMatchObject({ kind: 'unsure', id: 'ankur' });
  });

  it('is not a close call when the runner-up is below the threshold', () => {
    const d = decideSpeaker([{ id: 'a', score: 0.77 }, { id: 'b', score: 0.74 }], { clipSeconds: 4 }, opts);
    expect(d).toMatchObject({ kind: 'match', id: 'a' });
  });

  it('starts a new person only from a long enough clip', () => {
    expect(decideSpeaker([{ id: 'a', score: 0.5 }], { clipSeconds: 4 }, opts)).toEqual({ kind: 'new', score: 0.5 });
    expect(decideSpeaker([], { clipSeconds: 4 }, opts)).toEqual({ kind: 'new', score: 0 });
    expect(decideSpeaker([{ id: 'a', score: 0.5 }], { clipSeconds: 2, currentId: 'a' }, opts))
      .toEqual({ kind: 'unsure', id: 'a', score: 0.5 });
  });
});

describe('TurnSpeakers', () => {
  it('names the speaker heard most in the turn, ties to the latest', () => {
    const t = new TurnSpeakers();
    t.note('a', 1000);
    t.note('b', 2000);
    t.note('b', 2500);
    expect(t.speakerFor(900, 2600)).toBe('b');
    t.note('a', 2700);
    expect(t.speakerFor(900, 2800, 0)).toBe('a');
  });

  it('counts a clip that lands just after the turn ended', () => {
    const t = new TurnSpeakers();
    t.note('a', 12_000);
    expect(t.speakerFor(5_000, 10_000)).toBe('a');
    expect(t.speakerFor(1_000, 5_000)).toBeNull();
  });
});

describe('clampSpeakerThreshold', () => {
  it('falls back to the default for a missing or broken value', () => {
    expect(clampSpeakerThreshold(undefined)).toBe(DEFAULT_SPEAKER_THRESHOLD);
    expect(clampSpeakerThreshold(null)).toBe(DEFAULT_SPEAKER_THRESHOLD);
    expect(clampSpeakerThreshold(Number.NaN)).toBe(DEFAULT_SPEAKER_THRESHOLD);
  });

  // An old WavLM-scale 0.75 or a typo must not leave her unable to recognise anyone.
  it('keeps a hand-edited value inside the range Settings offers', () => {
    expect(clampSpeakerThreshold(0.95)).toBe(SPEAKER_THRESHOLD_MAX);
    expect(clampSpeakerThreshold(0.05)).toBe(SPEAKER_THRESHOLD_MIN);
    expect(clampSpeakerThreshold(0.45)).toBe(0.45);
  });
});
