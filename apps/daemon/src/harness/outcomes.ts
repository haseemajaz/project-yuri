// apps/daemon/src/harness/outcomes.ts
//
// Honest outcome classification rules (H2).
// Pure, deterministic, zero model calls.
// Distinct outcomes per Hard Rule 9:
// verified_success | user_accepted | corrected | user_rejected | failed | timed_out | cancelled | unknown

import type { HarnessOutcome } from '@yuri/memory-engine';

export interface OutcomeInput {
  status: 'ok' | 'failed' | 'declined' | 'unavailable' | 'cancelled';
  errorText?: string;
  userCorrection?: boolean;
  userAccepted?: boolean;
  cardRejected?: boolean;
  timedOut?: boolean;
  verified?: boolean;
  verifierFailed?: boolean;
}

const CORRECTION_PATTERNS = [
  /^(?:no|nope|wrong|incorrect|not quite|try again|that's wrong|thats wrong|not what i (?:asked|meant))\b/i,
  /^(?:no\s*,\s*|wait\s*,\s*no|that doesn't look right)/i,
];

const ACCEPT_PATTERNS = [
  /^(?:yes|yep|yeah|looks good|that works|perfect|great|awesome|thank you|thanks)\b/i,
];

/**
 * Checks whether an utterance signals a user correction on a previous answer.
 */
export function isUserCorrection(utterance: string): boolean {
  const flat = (utterance || '').trim();
  if (!flat) return false;
  return CORRECTION_PATTERNS.some((p) => p.test(flat));
}

/**
 * Checks whether an utterance signals explicit acceptance.
 */
export function isUserAcceptance(utterance: string): boolean {
  const flat = (utterance || '').trim();
  if (!flat) return false;
  return ACCEPT_PATTERNS.some((p) => p.test(flat));
}

/**
 * Deterministically resolves a run's honest outcome without model calls.
 */
export function resolveOutcome(input: OutcomeInput): { outcome: HarnessOutcome; source: string } {
  // 1. Explicit user rejection or card decline
  if (input.cardRejected || input.status === 'declined') {
    return { outcome: 'user_rejected', source: 'card_declined' };
  }

  // 2. Cancellation
  if (input.status === 'cancelled') {
    return { outcome: 'cancelled', source: 'user_cancelled' };
  }

  // 3. Timeout
  if (input.timedOut || (input.errorText && /timed out|timeout/i.test(input.errorText))) {
    return { outcome: 'timed_out', source: 'timeout_exceeded' };
  }

  // 4. Operational failure / unavailability
  if (input.status === 'failed' || input.status === 'unavailable' || input.verifierFailed) {
    return {
      outcome: 'failed',
      source: input.verifierFailed
        ? 'verifier_failed'
        : input.status === 'unavailable'
        ? 'brain_unavailable'
        : 'run_failed',
    };
  }

  // 5. User correction
  if (input.userCorrection) {
    return { outcome: 'corrected', source: 'user_correction' };
  }

  // 6. Verified success (deterministic verification in H4)
  if (input.verified) {
    return { outcome: 'verified_success', source: 'verifier_passed' };
  }

  // 7. Explicit acceptance
  if (input.userAccepted) {
    return { outcome: 'user_accepted', source: 'user_confirmed' };
  }

  // 8. Finished with no check and no word from the user: nothing says it worked for them, so it is
  //    `unknown` — never an acceptance the user did not give (policy and learner read this).
  if (input.status === 'ok') {
    return { outcome: 'unknown', source: 'completed_unverified' };
  }

  return { outcome: 'unknown', source: 'default_fallback' };
}
