import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SpeechGate } from './speech-gate';

describe('SpeechGate', () => {
  let injected: string[];
  let gate: SpeechGate;

  beforeEach(() => {
    injected = [];
    gate = new SpeechGate((text) => injected.push(text), { forceDrainMs: 45000 });
  });

  it('injects immediately when the model is idle', () => {
    gate.submit('hello');
    expect(injected).toEqual(['hello']);
  });

  it('queues an injection that arrives while the model is responding', () => {
    gate.noteTurnStart(); // model started speaking
    gate.submit('update A');
    expect(injected).toEqual([]); // held until she finishes
  });

  it('drains the queued injection when the current turn completes', () => {
    gate.noteTurnStart();
    gate.submit('update A');
    gate.noteTurnComplete();
    expect(injected).toEqual(['update A']);
  });

  it('drains queued injections one per turn, in FIFO order', () => {
    gate.noteTurnStart();
    gate.submit('first');
    gate.submit('second');
    expect(injected).toEqual([]);

    gate.noteTurnComplete(); // first speaks now
    expect(injected).toEqual(['first']);

    // injecting 'first' starts a new turn; 'second' must keep waiting
    expect(injected).toEqual(['first']);

    gate.noteTurnComplete(); // second speaks now
    expect(injected).toEqual(['first', 'second']);
  });

  it('does nothing on turnComplete when nothing is queued', () => {
    gate.noteTurnStart();
    gate.noteTurnComplete();
    expect(injected).toEqual([]);
  });

  it('treats an immediate injection as the start of a turn (next injection queues)', () => {
    gate.submit('one'); // idle → sends, now responding
    gate.submit('two'); // responding → queued
    expect(injected).toEqual(['one']);
    gate.noteTurnComplete();
    expect(injected).toEqual(['one', 'two']);
  });

  describe('force-drain safety net', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    it('force-drains a queued injection if the turn never completes', () => {
      const g = new SpeechGate((t) => injected.push(t), { forceDrainMs: 1000 });
      g.noteTurnStart();
      g.submit('stuck update');
      expect(injected).toEqual([]);
      vi.advanceTimersByTime(1000);
      expect(injected).toEqual(['stuck update']);
    });

    it('does not force-drain while turns keep completing in time', () => {
      const g = new SpeechGate((t) => injected.push(t), { forceDrainMs: 1000 });
      g.noteTurnStart();
      g.submit('a');
      vi.advanceTimersByTime(600);
      g.noteTurnComplete(); // 'a' drains normally, timer cleared
      expect(injected).toEqual(['a']);
      vi.advanceTimersByTime(2000); // no spurious extra drain
      expect(injected).toEqual(['a']);
    });
  });

  it('clear() drops pending injections and resets state', () => {
    gate.noteTurnStart();
    gate.submit('orphan');
    gate.clear();
    gate.noteTurnComplete();
    expect(injected).toEqual([]);
    // after clear, gate is idle again
    gate.submit('fresh');
    expect(injected).toEqual(['fresh']);
  });
});
