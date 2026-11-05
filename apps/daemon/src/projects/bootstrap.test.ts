import { describe, it, expect } from 'vitest';
import { parseBootstrapAnswer, shouldBootstrap } from './bootstrap';

describe('parseBootstrapAnswer', () => {
  it('reads the sections in any heading level/case and ignores chatter', () => {
    const text = 'Sure! Here you go.\n\n## Overview\n- A voice assistant (README.md)\n\n### architecture\n* daemon ⇄ UI over WS (apps/daemon/src/server.ts)\n- SQLite store\n\n## Conventions\n- pnpm only\n\n## Gotchas\n- Rebuild before running\n\n### Key Invariants\n- Never push without asking\n\nHope that helps';
    expect(parseBootstrapAnswer(text)).toEqual({
      overview: ['A voice assistant (README.md)'],
      architecture: ['daemon ⇄ UI over WS (apps/daemon/src/server.ts)', 'SQLite store'],
      conventions: ['pnpm only'],
      gotchas: ['Rebuild before running'],
      keyinvariants: ['Never push without asking'],
    });
  });
  it('returns empty sections for an unusable answer', () => {
    expect(parseBootstrapAnswer('I could not read the repo.')).toEqual({
      overview: [],
      architecture: [],
      conventions: [],
      gotchas: [],
      keyinvariants: [],
    });
  });
});

describe('shouldBootstrap', () => {
  const day = 86_400_000;
  it('runs once per day for projects without an architecture note, one at a time', () => {
    expect(shouldBootstrap({ hasArchitecture: false, now: day * 10, running: false })).toBe(true);
    expect(shouldBootstrap({ hasArchitecture: true, now: day * 10, running: false })).toBe(false);
    expect(shouldBootstrap({ hasArchitecture: false, lastAttemptAt: day * 10 - 1000, now: day * 10, running: false })).toBe(false);
    expect(shouldBootstrap({ hasArchitecture: false, lastAttemptAt: day * 8, now: day * 10, running: false })).toBe(true);
    expect(shouldBootstrap({ hasArchitecture: false, now: day * 10, running: true })).toBe(false);
  });
});
