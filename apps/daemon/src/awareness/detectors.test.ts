import { describe, expect, it } from 'vitest';
import { DETECTOR_DEFAULTS, detectorsOn, runDetectors } from './detectors';

const T = 1_800_000_000_000;
const MIN = 60_000;
const agent = (ts: number, sessionKey: string, summary: string, state?: string) => ({ ts, kind: 'agent', sessionKey, summary, ...(state ? { detail: { state } } : {}) });
const focus = (ts: number, app: string) => ({ ts, kind: 'focus', app, title: app });
const ALL = { 'repeated-failure': true, 'long-stall': true, 'focus-churn': true };

describe('repeated-failure', () => {
  it('raises when one session errors 3 times inside 10 min, keyed by that session', () => {
    const events = [0, 3, 6].map((m) => agent(T + m * MIN, 'claude:s1', 'Claude Code hit an error: build failed', 'error'));
    expect(runDetectors(T + 7 * MIN, events, ALL)).toEqual([
      expect.objectContaining({ detector: 'repeated-failure', key: 'repeated-failure:claude:s1', sessionKey: 'claude:s1', evidence: 'Claude Code hit an error: build failed' }),
    ]);
  });

  it('does not raise for errors spread over more than 10 min, or split across sessions', () => {
    const spread = [0, 6, 12].map((m) => agent(T + m * MIN, 'claude:s1', 'Claude Code hit an error: x', 'error'));
    expect(runDetectors(T + 13 * MIN, spread, ALL)).toEqual([]);
    const split = [agent(T, 'claude:s1', 'Claude Code hit an error: x', 'error'), agent(T + MIN, 'claude:s2', 'Claude Code hit an error: x', 'error'), agent(T + 2 * MIN, 'claude:s1', 'Claude Code hit an error: x', 'error')];
    expect(runDetectors(T + 3 * MIN, split, ALL)).toEqual([]);
  });
});

describe('long-stall', () => {
  it("raises on the notch's own stopped-responding row while it is recent, keyed by the session", () => {
    const events = [agent(T, 'opencode:s9', 'OpenCode started in ~/w', 'working'), agent(T + 12 * MIN, 'opencode:s9', 'OpenCode stopped responding', 'not_responding')];
    expect(runDetectors(T + 13 * MIN, events, ALL)).toEqual([expect.objectContaining({ detector: 'long-stall', key: 'long-stall:opencode:s9' })]);
  });

  it('a session that recovered or ended after stalling raises nothing', () => {
    const events = [agent(T, 'opencode:s9', 'OpenCode stopped responding', 'not_responding'), agent(T + MIN, 'opencode:s9', 'OpenCode finished', 'done')];
    expect(runDetectors(T + 2 * MIN, events, ALL)).toEqual([]);
  });
});

describe('focus-churn', () => {
  it('raises on 8+ app switches in 10 min, and is off by default', () => {
    const apps = ['A', 'B', 'A', 'C', 'B', 'D', 'A', 'E', 'B'];
    const events = apps.map((a, i) => focus(T + i * MIN, a));
    expect(runDetectors(T + 9 * MIN, events, ALL)).toEqual([expect.objectContaining({ detector: 'focus-churn', key: 'focus-churn:' })]);
    expect(runDetectors(T + 9 * MIN, events, detectorsOn({}))).toEqual([]);
    expect(DETECTOR_DEFAULTS['focus-churn']).toBe(false);
  });
});

describe('detectorsOn', () => {
  it('config overrides the shipped defaults per detector; unknown keys are ignored', () => {
    expect(detectorsOn({ 'long-stall': false, nonsense: true })).toEqual({ 'repeated-failure': true, 'long-stall': false, 'focus-churn': false });
  });
});

it('nothing raises when things are quiet', () => {
  expect(runDetectors(T, [focus(T, 'Xcode')], ALL)).toEqual([]);
});
