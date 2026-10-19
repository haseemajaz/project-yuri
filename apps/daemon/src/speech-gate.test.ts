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

  describe('duplicate suppression (Yuri must not repeat herself)', () => {
    it('drops an identical injection already sitting in the queue', () => {
      gate.noteTurnStart();
      gate.submit('the job finished');
      gate.submit('the job finished'); // duplicate → dropped
      gate.noteTurnComplete();
      expect(injected).toEqual(['the job finished']);
      gate.noteTurnComplete();
      expect(injected).toEqual(['the job finished']);
    });

    it('drops an identical injection re-submitted shortly after being spoken', () => {
      gate.submit('same thing');
      expect(injected).toEqual(['same thing']);
      gate.noteTurnComplete();
      gate.submit('same thing'); // within the repeat window → dropped
      expect(injected).toEqual(['same thing']);
    });

    it('allows the same text again once the repeat window has passed', () => {
      vi.useFakeTimers();
      const seen: string[] = [];
      const g = new SpeechGate((t) => seen.push(t), { repeatWindowMs: 1000 });
      g.submit('ping');
      g.noteTurnComplete();
      vi.advanceTimersByTime(1500);
      g.submit('ping');
      expect(seen).toEqual(['ping', 'ping']);
      vi.useRealTimers();
    });

    it('exposes isResponding so callers can ignore self-echo from the mic', () => {
      expect(gate.isResponding).toBe(false);
      gate.noteTurnStart();
      expect(gate.isResponding).toBe(true);
      gate.noteTurnComplete();
      expect(gate.isResponding).toBe(false);
    });
  });

  describe('repeat suppression', () => {
    it('drops a reworded duplicate (punctuation/case/spacing differences)', () => {
      gate.submit('The build finished successfully.');
      gate.noteTurnComplete();
      gate.submit('the build   finished successfully!!');
      expect(injected).toEqual(['The build finished successfully.']);
    });

    it('catches an A -> B -> A repeat, not just back-to-back duplicates', () => {
      gate.submit('first thing');
      gate.noteTurnComplete();
      gate.submit('second thing');
      gate.noteTurnComplete();
      gate.submit('first thing'); // already said a moment ago
      expect(injected).toEqual(['first thing', 'second thing']);
    });

    it('still allows genuinely different updates', () => {
      gate.submit('job one done');
      gate.noteTurnComplete();
      gate.submit('job two done');
      expect(injected).toEqual(['job one done', 'job two done']);
    });
  });

  describe('pause/resume (do-not-disturb during a call or meeting)', () => {
    it('holds injections while paused and releases them in order on resume', () => {
      gate.pause();
      gate.submit('job one finished');
      gate.submit('job two finished');
      expect(injected).toEqual([]); // silent through the call
      gate.resume();
      expect(injected).toEqual(['job one finished']);
      gate.noteTurnComplete();
      expect(injected).toEqual(['job one finished', 'job two finished']);
    });

    it('does not drain on turnComplete while paused', () => {
      gate.pause();
      gate.submit('held');
      gate.noteTurnComplete();
      expect(injected).toEqual([]);
    });

    it('clear() also lifts the paused state', () => {
      gate.pause();
      gate.clear();
      gate.submit('after clear');
      expect(injected).toEqual(['after clear']);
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

  describe('claim (commit only when actually spoken)', () => {
    it('claims right before an immediate send', () => {
      const order: string[] = [];
      const g = new SpeechGate((t) => order.push(`inject:${t}`));
      g.submit('note', { claim: () => { order.push('claim'); return true; } });
      expect(order).toEqual(['claim', 'inject:note']);
    });

    it('a queued item is claimed only when its turn comes, not when submitted', () => {
      const claim = vi.fn(() => true);
      gate.noteTurnStart();
      gate.submit('note', { claim });
      expect(claim).not.toHaveBeenCalled();
      gate.noteTurnComplete();
      expect(claim).toHaveBeenCalledTimes(1);
      expect(injected).toEqual(['note']);
    });

    it('a refused claim drops the item and releases the next one', () => {
      gate.noteTurnStart();
      gate.submit('stale note', { claim: () => false });
      gate.submit('job update');
      gate.noteTurnComplete();
      expect(injected).toEqual(['job update']);
      expect(gate.isResponding).toBe(true);
    });

    it('a refused claim with nothing behind it leaves the gate idle', () => {
      gate.submit('stale note', { claim: () => false });
      expect(injected).toEqual([]);
      expect(gate.isResponding).toBe(false);
      gate.submit('next');
      expect(injected).toEqual(['next']);
    });

    it('an item cleared with the session is never claimed', () => {
      const claim = vi.fn(() => true);
      gate.pause();
      gate.submit('note', { claim });
      gate.clear();
      gate.resume();
      expect(claim).not.toHaveBeenCalled();
      expect(injected).toEqual([]);
    });

    it('held through do-not-disturb, it is claimed on resume', () => {
      const claim = vi.fn(() => true);
      gate.pause();
      gate.submit('note', { claim });
      expect(claim).not.toHaveBeenCalled();
      gate.resume();
      expect(claim).toHaveBeenCalledTimes(1);
      expect(injected).toEqual(['note']);
    });
  });
});
