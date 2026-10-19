import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ContinuousGreetingHandoff, HANDOFF_WAIT_MS } from './greeting-handoff';

function make(o: { pending?: boolean; responding?: boolean } = {}) {
  const state = { pending: o.pending ?? true, responding: o.responding ?? false };
  const deliver = vi.fn();
  const h = new ContinuousGreetingHandoff({
    hasPending: () => state.pending,
    isResponding: () => state.responding,
    deliver,
  });
  return { h, deliver, state };
}

describe('ContinuousGreetingHandoff', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('does nothing on an utterance when no result is waiting', () => {
    const { h, deliver } = make({ pending: false });
    h.onUtterance();
    h.onTurnComplete();
    vi.advanceTimersByTime(HANDOFF_WAIT_MS * 2);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('never delivers on the utterance itself: waits for her answer to it to finish', () => {
    const { h, deliver } = make();
    h.onUtterance();
    expect(deliver).not.toHaveBeenCalled();
    h.onTurnComplete();
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('delivers once per arming, even over several utterances and turns', () => {
    const { h, deliver } = make();
    h.onUtterance();
    h.onUtterance();
    h.onTurnComplete();
    h.onTurnComplete();
    vi.advanceTimersByTime(HANDOFF_WAIT_MS * 2);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('a turn completing with nothing armed delivers nothing', () => {
    const { h, deliver } = make();
    h.onTurnComplete();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('when she does not answer, it delivers after the wait', () => {
    const { h, deliver } = make();
    h.onUtterance();
    vi.advanceTimersByTime(HANDOFF_WAIT_MS - 1);
    expect(deliver).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('still speaking when the wait ends: holds for her turn to complete', () => {
    const { h, deliver, state } = make();
    h.onUtterance();
    state.responding = true;
    vi.advanceTimersByTime(HANDOFF_WAIT_MS);
    expect(deliver).not.toHaveBeenCalled();
    state.responding = false;
    h.onTurnComplete();
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it('reset (session closed) disarms it', () => {
    const { h, deliver } = make();
    h.onUtterance();
    h.reset();
    h.onTurnComplete();
    vi.advanceTimersByTime(HANDOFF_WAIT_MS * 2);
    expect(deliver).not.toHaveBeenCalled();
  });

  it('a throwing hasPending or deliver never throws into the voice path', () => {
    const h = new ContinuousGreetingHandoff({
      hasPending: () => { throw new Error('db'); }, isResponding: () => false, deliver: () => {},
    });
    expect(() => h.onUtterance()).not.toThrow();
    const h2 = new ContinuousGreetingHandoff({
      hasPending: () => true, isResponding: () => false, deliver: () => { throw new Error('x'); },
    });
    h2.onUtterance();
    expect(() => h2.onTurnComplete()).not.toThrow();
  });

  it('keeps re-checking while she is still speaking, so a lost turnComplete does not strand it', () => {
    const { h, deliver, state } = make();
    h.onUtterance();
    state.responding = true;
    vi.advanceTimersByTime(HANDOFF_WAIT_MS * 10); // no turnComplete ever arrives
    expect(deliver).not.toHaveBeenCalled();
    state.responding = false; // e.g. the speech gate force-drained
    vi.advanceTimersByTime(HANDOFF_WAIT_MS);
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  describe('onUserSpeech (continuous: the input transcription, which no echo guard drops)', () => {
    it('arms on the first transcription of a user turn and checks pending only once per turn', () => {
      const hasPending = vi.fn(() => true);
      const deliver = vi.fn();
      const h = new ContinuousGreetingHandoff({ hasPending, isResponding: () => true, deliver });
      h.onUserSpeech();
      h.onUserSpeech();
      h.onUserSpeech();
      expect(hasPending).toHaveBeenCalledTimes(1);
      h.onTurnComplete();
      expect(deliver).toHaveBeenCalledTimes(1);
    });

    it('a turn with nothing pending is not re-queried per chunk; the next turn checks again', () => {
      const state = { pending: false };
      const hasPending = vi.fn(() => state.pending);
      const deliver = vi.fn();
      const h = new ContinuousGreetingHandoff({ hasPending, isResponding: () => false, deliver });
      h.onUserSpeech();
      h.onUserSpeech();
      expect(hasPending).toHaveBeenCalledTimes(1);
      h.onTurnComplete();
      state.pending = true;
      h.onUserSpeech();
      expect(hasPending).toHaveBeenCalledTimes(2);
      h.onTurnComplete();
      expect(deliver).toHaveBeenCalledTimes(1);
    });

    it('reset forgets the turn too', () => {
      const hasPending = vi.fn(() => false);
      const h = new ContinuousGreetingHandoff({ hasPending, isResponding: () => false, deliver: vi.fn() });
      h.onUserSpeech();
      h.reset();
      h.onUserSpeech();
      expect(hasPending).toHaveBeenCalledTimes(2);
    });
  });
});
