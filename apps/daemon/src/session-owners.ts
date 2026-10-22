// apps/daemon/src/session-owners.ts
//
// Who owns the shared Gemini Live session. A window's socket is a DATA link —
// every page reads through it — and opening one costs nothing. Only a window
// that has sent `start_session` is a voice client, and the session lives exactly
// as long as at least one voice client does. Pure, so the rules are tested
// rather than inferred from server.ts.

export interface StartInputs {
  /** Windows that asked for voice (`start_session`) and have not stopped. */
  voiceClients: number;
  hasKey: boolean;
  active: boolean;
  starting: boolean;
  reconnecting: boolean;
}

/** Start the ONE shared session: someone wants voice, there is a key, nothing is up yet. */
export function shouldStartSession(s: StartInputs): boolean {
  return s.voiceClients > 0 && s.hasKey && !s.active && !s.starting && !s.reconnecting;
}

export interface EndInputs {
  voiceClients: number;
  active: boolean;
  /** A conversation is still open — e.g. the session died and reconnecting gave
   *  up. It still has to be finalized (summarized into memory) when voice ends. */
  hasConversation: boolean;
}

/** Finalize + close once the last voice client has gone and there is something to end. */
export function shouldEndSession(s: EndInputs): boolean {
  return s.voiceClients === 0 && (s.active || s.hasConversation);
}

export interface EndActionInputs extends EndInputs {
  starting: boolean;
  reconnecting: boolean;
}

/**
 * What to do when a voice client leaves (stop_session / socket close) or an
 * in-flight start/reconnect lands.
 *
 * `defer` while a start or reconnect is in flight: closing now would be
 * overwritten the moment the attempt sets its new session, leaving it running
 * for nobody. The attempt re-asks when it finishes, and by then it is not in
 * flight, so the answer becomes `end`.
 */
export function endSessionAction(s: EndActionInputs): 'end' | 'defer' | 'keep' {
  if (s.voiceClients > 0) return 'keep';
  if (s.starting || s.reconnecting) return 'defer';
  return shouldEndSession(s) ? 'end' : 'keep';
}

/**
 * Which window should own audio I/O after the set of voice windows changes.
 *
 * Primary follows focus, but a window with voice OFF must not keep it while
 * another has voice on: the daemon takes utterances only from the primary and
 * plays her voice only to it, so she would be deaf and mute. Typical case: the
 * hidden tray wins primary when both links open at launch.
 */
export function primaryAfterVoiceChange<T>(primary: T | null, voiceClients: readonly T[]): T | null {
  if (voiceClients.length === 0) return primary;
  if (primary !== null && voiceClients.includes(primary)) return primary;
  return voiceClients[0];
}

/**
 * Who is primary after a window claims it (`claim_session`, sent on focus).
 *
 * Focus decides — except that a window with voice off may not take audio from
 * a window that has it on: utterances come only from the primary and her voice
 * goes only to it, so that claim would leave her deaf and mute, and nothing
 * would move primary back until voice changed again.
 */
export function primaryAfterClaim<T>(claimant: T, primary: T | null, voiceClients: readonly T[]): T | null {
  if (voiceClients.length > 0 && !voiceClients.includes(claimant)) {
    return primaryAfterVoiceChange(primary, voiceClients);
  }
  return claimant;
}

/**
 * A reconnect (goAway / unexpected close) that arrived while a start was still in
 * flight is held, not run — reconnecting alongside the start would open a second
 * session. When the start lands, run it if the start produced a session and
 * someone still wants voice; otherwise it would be a session for nobody.
 */
export function shouldRunHeldReconnect(s: { held: string | null; active: boolean; voiceClients: number }): boolean {
  return s.held !== null && s.active && s.voiceClients > 0;
}

/**
 * What a `claim_session` does right now. Switching primary while she is mid-turn
 * puts two windows on her voice: Gemini sends faster than real time, so the old
 * primary still plays seconds of audio it already queued while the new one plays
 * the fresh chunks. So during a turn the switch is deferred — `defer` is the
 * window that should become primary when the turn ends (null = nothing pending,
 * which also cancels an older pending claim: the latest focus wins).
 * Validity is still decided by primaryAfterClaim, at claim time and again when
 * the deferred switch is applied.
 */
export function claimDecision<T>(s: {
  responding: boolean;
  claimant: T;
  primary: T | null;
  voiceClients: readonly T[];
}): { apply: T | null; defer: T | null } {
  const next = primaryAfterClaim(s.claimant, s.primary, s.voiceClients);
  if (!s.responding) return { apply: next, defer: null };
  if (next === s.primary) return { apply: null, defer: null };
  return { apply: null, defer: next };
}
