// apps/daemon/src/thinking-state.ts
//
// The gap between the user's turn ending and Yuri's voice starting. Nothing in
// the Live stream marks it — the model is silent until its first audio chunk —
// so without this the UI shows "listening" while she is actually working out an
// answer (or running a tool for it), and the orb never gets to show her thinking.
//
// Pure/timer logic only, like SpeechGate: it knows nothing about the session or
// the sockets; the caller passes an `emit` closure that broadcasts the status.

export type ThinkingStatus = 'thinking' | 'speaking' | 'listening';
export type ThinkingEmit = (state: ThinkingStatus) => void;

export class ThinkingState {
  private on = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly emit: ThinkingEmit;
  private readonly stallMs: number;

  /** `stallMs`: give up and fall back to listening if no answer arrives — a
   *  dropped or quota-killed session must not leave her "thinking" forever. */
  constructor(emit: ThinkingEmit, stallMs = 30000) {
    this.emit = emit;
    this.stallMs = stallMs;
  }

  get active(): boolean {
    return this.on;
  }

  /** The user's turn just ended and an answer is owed. A second turn before
   *  she answers just restarts the stall clock — one "thinking" is enough. */
  start(): void {
    this.arm();
    if (this.on) return;
    this.on = true;
    this.emit('thinking');
  }

  /** Her voice has started. Emitted to every window, because the audio itself
   *  only goes to the primary one and the others would otherwise stay
   *  "thinking" until her transcription caught up. */
  answered(): void {
    if (!this.on) return;
    this.stop();
    this.emit('speaking');
  }

  /** The turn ended some other way (completed with no audio, interrupted, the
   *  session went away). Silent: each of those already sends its own status. */
  cancel(): void {
    this.stop();
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.on) return;
      this.on = false;
      this.emit('listening');
    }, this.stallMs);
  }

  private stop(): void {
    this.on = false;
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
  }
}

/**
 * Counts Live sessions that died while a turn was still owed an answer.
 *
 * Gemini can close a session with "Internal error encountered." the moment it
 * starts generating, and do so again on every fresh session. The reconnect
 * itself SUCCEEDS each time, so the connect-failure bound never trips, and the
 * result is a silent loop: she hears every turn and answers none. A drop while
 * idle (a goAway after a quiet stretch) is normal and is not counted — only a
 * drop mid-turn is, and any answer at all clears the streak.
 */
export class DroppedTurnBreaker {
  private streak = 0;
  private readonly limit: number;

  constructor(limit = 3) {
    this.limit = limit;
  }

  /** A session closed. Returns the current streak of mid-turn drops. */
  noteClosed(midTurn: boolean): number {
    this.streak = midTurn ? this.streak + 1 : 0;
    return this.streak;
  }

  /** She answered — whatever was wrong, it is not wrong now. */
  noteAnswered(): void {
    this.streak = 0;
  }

  /** How many sessions in a row have died mid-turn. */
  get count(): number {
    return this.streak;
  }

  /** Stop reconnecting: the next session will very likely fail the same way. */
  get tripped(): boolean {
    return this.streak >= this.limit;
  }

  /** The user asked to try again (reconnected by hand). */
  reset(): void {
    this.streak = 0;
  }
}
