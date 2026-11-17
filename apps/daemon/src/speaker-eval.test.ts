import { describe, it, expect } from 'vitest';
import { equalErrorRate, identification, trialScores } from './speaker-eval';

const v = (...n: number[]) => new Float32Array(n);
const items = [
  { person: 'a', clip: '1', embedding: v(1, 0, 0) },
  { person: 'a', clip: '2', embedding: v(0.95, 0.1, 0) },
  { person: 'a', clip: '3', embedding: v(0.9, 0.2, 0) },
  { person: 'b', clip: '1', embedding: v(0, 1, 0) },
  { person: 'b', clip: '2', embedding: v(0.1, 0.95, 0) },
  { person: 'b', clip: '3', embedding: v(0.2, 0.9, 0) },
];

describe('speaker-eval', () => {
  it('splits pair scores into same and different speaker', () => {
    const { same, diff } = trialScores(items);
    expect(same.length).toBe(6);
    expect(diff.length).toBe(9);
    expect(Math.min(...same)).toBeGreaterThan(Math.max(...diff));
  });

  it('has a zero error rate for separable scores, with a threshold between them', () => {
    const { eer, threshold } = equalErrorRate([0.8, 0.9], [0.1, 0.2]);
    expect(eer).toBe(0);
    expect(threshold).toBeGreaterThan(0.2);
    expect(threshold).toBeLessThanOrEqual(0.8);
  });

  it('identifies later clips against the first ones enrolled', () => {
    const r = identification(items, 0.5, 2);
    expect(r).toMatchObject({ tests: 2, top1: 2, correct: 2, wrong: 0 });
  });
});
