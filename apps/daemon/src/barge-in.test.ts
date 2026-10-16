import { describe, it, expect } from 'vitest';
import { echoTailMs, isSelfEcho } from './barge-in';

describe('echoTailMs', () => {
  it('keeps the long tail for speakers and shortens it on headphones', () => {
    expect(echoTailMs(false)).toBe(1200);
    expect(echoTailMs(true)).toBe(400);
  });
});

describe('isSelfEcho', () => {
  const now = 10_000;

  it('drops input while she is responding', () => {
    expect(isSelfEcho({ responding: true, now, selfEchoUntilMs: 0, bargeInHold: false })).toBe(true);
  });

  it('drops input during the echo tail, and not after it', () => {
    expect(isSelfEcho({ responding: false, now, selfEchoUntilMs: now + 1, bargeInHold: false })).toBe(true);
    expect(isSelfEcho({ responding: false, now, selfEchoUntilMs: now, bargeInHold: false })).toBe(false);
  });

  it('lets a barge-in through even mid-turn', () => {
    expect(isSelfEcho({ responding: true, now, selfEchoUntilMs: now + 5000, bargeInHold: true })).toBe(false);
  });
});
