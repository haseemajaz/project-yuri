import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DroppedTurnBreaker, ThinkingState, type ThinkingStatus } from './thinking-state';

describe('ThinkingState', () => {
  let emitted: ThinkingStatus[];
  let ts: ThinkingState;

  beforeEach(() => {
    vi.useFakeTimers();
    emitted = [];
    ts = new ThinkingState((s) => emitted.push(s), 1000);
  });
  afterEach(() => vi.useRealTimers());

  it('emits thinking when the turn ends, then speaking when her voice starts', () => {
    ts.start();
    expect(ts.active).toBe(true);
    ts.answered();
    expect(emitted).toEqual(['thinking', 'speaking']);
    expect(ts.active).toBe(false);
  });

  it('emits thinking once for back-to-back turns', () => {
    ts.start();
    ts.start();
    expect(emitted).toEqual(['thinking']);
  });

  it('ignores audio that is not answering a turn', () => {
    // Every audio chunk calls answered(); only the first after a turn may emit.
    ts.answered();
    ts.start();
    ts.answered();
    ts.answered();
    expect(emitted).toEqual(['thinking', 'speaking']);
  });

  it('cancels silently', () => {
    ts.start();
    ts.cancel();
    vi.advanceTimersByTime(5000);
    expect(emitted).toEqual(['thinking']);
    expect(ts.active).toBe(false);
  });

  it('falls back to listening if no answer ever comes', () => {
    ts.start();
    vi.advanceTimersByTime(999);
    expect(emitted).toEqual(['thinking']);
    vi.advanceTimersByTime(1);
    expect(emitted).toEqual(['thinking', 'listening']);
    expect(ts.active).toBe(false);
  });

  it('restarts the stall clock on a new turn', () => {
    ts.start();
    vi.advanceTimersByTime(800);
    ts.start();
    vi.advanceTimersByTime(800);
    expect(emitted).toEqual(['thinking']);
    vi.advanceTimersByTime(200);
    expect(emitted).toEqual(['thinking', 'listening']);
  });

  it('does not time out after she has answered', () => {
    ts.start();
    ts.answered();
    vi.advanceTimersByTime(5000);
    expect(emitted).toEqual(['thinking', 'speaking']);
  });
});

describe('DroppedTurnBreaker', () => {
  it('trips after consecutive sessions that died mid-turn', () => {
    const b = new DroppedTurnBreaker(3);
    expect(b.noteClosed(true)).toBe(1);
    expect(b.noteClosed(true)).toBe(2);
    expect(b.tripped).toBe(false);
    b.noteClosed(true);
    expect(b.tripped).toBe(true);
    expect(b.count).toBe(3);
  });

  it('does not count a drop while idle, and it breaks the streak', () => {
    const b = new DroppedTurnBreaker(3);
    b.noteClosed(true);
    b.noteClosed(true);
    expect(b.noteClosed(false)).toBe(0);
    b.noteClosed(true);
    expect(b.tripped).toBe(false);
  });

  it('clears on any answer and on a manual reset', () => {
    const b = new DroppedTurnBreaker(2);
    b.noteClosed(true);
    b.noteAnswered();
    b.noteClosed(true);
    expect(b.tripped).toBe(false);
    b.noteClosed(true);
    expect(b.tripped).toBe(true);
    b.reset();
    expect(b.tripped).toBe(false);
  });
});
