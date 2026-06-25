// apps/daemon/src/tasks/stop-when.test.ts
import { describe, it, expect } from 'vitest';
import { evaluateStopWhen } from './stop-when';

describe('evaluateStopWhen', () => {
  it('contains', () => {
    expect(evaluateStopWhen('build completed ok', undefined, { contains: 'completed' })).toBe(true);
    expect(evaluateStopWhen('still running', undefined, { contains: 'completed' })).toBe(false);
  });
  it('matches (regex)', () => {
    expect(evaluateStopWhen('exit code 0', undefined, { matches: 'code\\s+0' })).toBe(true);
  });
  it('exitZero', () => {
    expect(evaluateStopWhen('x', undefined, { exitZero: true }, true)).toBe(true);
    expect(evaluateStopWhen('x', undefined, { exitZero: true }, false)).toBe(false);
  });
  it('changed', () => {
    expect(evaluateStopWhen('b', 'a', { changed: true })).toBe(true);
    expect(evaluateStopWhen('a', 'a', { changed: true })).toBe(false);
  });
  it('no predicate never stops', () => {
    expect(evaluateStopWhen('anything', 'prev', {})).toBe(false);
  });
});
