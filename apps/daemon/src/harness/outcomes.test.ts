// apps/daemon/src/harness/outcomes.test.ts

import { describe, it, expect } from 'vitest';
import { resolveOutcome, isUserCorrection, isUserAcceptance } from './outcomes';

describe('resolveOutcome rules', () => {
  it('identifies card rejection / decline as user_rejected', () => {
    expect(resolveOutcome({ status: 'declined' })).toEqual({
      outcome: 'user_rejected',
      source: 'card_declined',
    });
    expect(resolveOutcome({ status: 'ok', cardRejected: true })).toEqual({
      outcome: 'user_rejected',
      source: 'card_declined',
    });
  });

  it('identifies cancellation as cancelled', () => {
    expect(resolveOutcome({ status: 'cancelled' })).toEqual({
      outcome: 'cancelled',
      source: 'user_cancelled',
    });
  });

  it('identifies timeouts as timed_out', () => {
    expect(resolveOutcome({ status: 'failed', timedOut: true })).toEqual({
      outcome: 'timed_out',
      source: 'timeout_exceeded',
    });
    expect(resolveOutcome({ status: 'failed', errorText: 'Brain timed out after 90s' })).toEqual({
      outcome: 'timed_out',
      source: 'timeout_exceeded',
    });
  });

  it('identifies failure as failed', () => {
    expect(resolveOutcome({ status: 'failed', errorText: '500 internal server error' })).toEqual({
      outcome: 'failed',
      source: 'run_failed',
    });
    expect(resolveOutcome({ status: 'unavailable' })).toEqual({
      outcome: 'failed',
      source: 'brain_unavailable',
    });
  });

  it('identifies user corrections as corrected', () => {
    expect(resolveOutcome({ status: 'ok', userCorrection: true })).toEqual({
      outcome: 'corrected',
      source: 'user_correction',
    });
  });

  it('identifies verified success when checks pass', () => {
    expect(resolveOutcome({ status: 'ok', verified: true })).toEqual({
      outcome: 'verified_success',
      source: 'verifier_passed',
    });
  });

  it('identifies verifier failure as failed with verifier_failed', () => {
    expect(resolveOutcome({ status: 'ok', verifierFailed: true })).toEqual({
      outcome: 'failed',
      source: 'verifier_failed',
    });
  });

  it('never marks an unverified answer as verified_success (Hard Rule 9)', () => {
    const res = resolveOutcome({ status: 'ok' });
    expect(res.outcome).not.toBe('verified_success');
    // Finished with no check and no word from the user: unknown, never an acceptance.
    expect(res).toEqual({ outcome: 'unknown', source: 'completed_unverified' });
  });

  it('matches user correction utterances', () => {
    expect(isUserCorrection('no that is wrong')).toBe(true);
    expect(isUserCorrection("that's wrong, try again")).toBe(true);
    expect(isUserCorrection('not quite what I meant')).toBe(true);
    expect(isUserCorrection('yes, thanks')).toBe(false);
  });

  it('matches user acceptance utterances', () => {
    expect(isUserAcceptance('looks good to me')).toBe(true);
    expect(isUserAcceptance('that works perfectly')).toBe(true);
    expect(isUserAcceptance('thank you')).toBe(true);
    expect(isUserAcceptance('no, wait')).toBe(false);
  });
});
