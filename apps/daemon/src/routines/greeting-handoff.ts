// apps/daemon/src/routines/greeting-handoff.ts
//
// Continuous gate mode: Gemini detects the user's turns itself, so a routine note cannot be slipped
// in front of one — injected on the utterance it either lands mid-reply (cutting her off) or is
// answered instead of the user. Here the user speaking after a result is ready only ARMS the
// hand-off — from the turn's first input transcription (onUserSpeech), which no echo guard can
// drop, and from the utterance as a backup. The note is handed to the speech gate once her answer
// completes, or at the first HANDOFF_WAIT_MS re-check that finds her not speaking (re-checked for
// as long as it takes, so a turnComplete that never comes cannot strand it). The gate then waits for
// silence as for any proactive speech, and the runs are marked spoken only when it really sends.
// Timers only — no session, no store.

/** How long to wait for her to start answering the utterance before handing the note over anyway. */
export const HANDOFF_WAIT_MS = 4_000;

export interface GreetingHandoffDeps {
  /** A finished result is waiting for a greeting. */
  hasPending(): boolean;
  /** She is mid-turn (the speech gate's isResponding). */
  isResponding(): boolean;
  /** Plan the note and submit it to the speech gate (committing on send). */
  deliver(): void;
  waitMs?: number;
}

export class ContinuousGreetingHandoff {
  private armed = false;
  /** This user turn's transcription has already been looked at (once per turn, not per chunk). */
  private heardThisTurn = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly deps: GreetingHandoffDeps) {}

  /** Input transcription of the user's speech arrived (continuous mode, not do-not-disturb).
   *  Only the first chunk of a turn counts; onTurnComplete starts the next turn. */
  onUserSpeech(): void {
    if (this.heardThisTurn) return;
    this.heardThisTurn = true;
    this.onUtterance();
  }

  /** A user utterance arrived (continuous mode, not do-not-disturb). */
  onUtterance(): void {
    if (this.armed) return;
    let pending = false;
    try { pending = this.deps.hasPending(); } catch (e) { console.error('[YURI:routines] hand-off check failed:', e); }
    if (!pending) return;
    this.armed = true;
    this.schedule();
  }

  /** Her turn completed (after the speech gate has released anything it held). */
  onTurnComplete(): void {
    this.heardThisTurn = false;
    if (this.armed) this.fire();
  }

  /** Session closed: forget the arming (the results stay undelivered for next time). */
  reset(): void {
    this.heardThisTurn = false;
    this.disarm();
  }

  private schedule(): void {
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.armed) return;
      // Still talking: her turnComplete hands it over — or, if that never comes, a later check
      // (the speech gate force-drains a stuck turn, which ends isResponding).
      if (this.deps.isResponding()) this.schedule();
      else this.fire();
    }, this.deps.waitMs ?? HANDOFF_WAIT_MS);
  }

  private disarm(): void {
    this.armed = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private fire(): void {
    this.disarm();
    try { this.deps.deliver(); } catch (e) { console.error('[YURI:routines] hand-off failed:', e); }
  }
}
