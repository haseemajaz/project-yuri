// apps/daemon/src/speech-gate.ts
//
// Serializes *injected* speech into the Gemini Live session so Yuri never cuts
// herself off. Background updates (think results, finished jobs, scheduled-task
// announcements) all push a fresh client turn into the session — and a new turn
// preempts whatever the model is currently saying. The gate holds those
// injections until the current turn completes, then releases them one at a time
// in arrival order: she finishes her sentence, then says the next thing, and so on.
//
// Pure/timer logic only — it knows nothing about the session; the caller passes
// an `inject` closure that actually sends the text.

export type InjectFn = (text: string) => void;

export interface SpeechGateOptions {
  /** Force-release a held injection if a turn never completes (stalled session). */
  forceDrainMs?: number;
}

export class SpeechGate {
  private responding = false;
  private queue: string[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly inject: InjectFn;
  private readonly forceDrainMs: number;

  constructor(inject: InjectFn, opts: SpeechGateOptions = {}) {
    this.inject = inject;
    this.forceDrainMs = opts.forceDrainMs ?? 45000;
  }

  /** Queue or speak injected text depending on whether the model is mid-turn. */
  submit(text: string): void {
    if (this.responding) {
      this.queue.push(text); // hold until the current turn finishes
    } else {
      this.sendNow(text);
    }
  }

  /** The model has begun a turn (first output-audio chunk, or an addressed user turn forwarded). */
  noteTurnStart(): void {
    this.responding = true;
    this.armTimer();
  }

  /** The current turn finished — release the next held injection, if any. */
  noteTurnComplete(): void {
    this.responding = false;
    this.clearTimer();
    const next = this.queue.shift();
    if (next !== undefined) this.sendNow(next);
  }

  /** User barged in: the turn was cut but another is incoming — keep holding. */
  noteInterrupted(): void {
    if (this.responding) this.armTimer();
  }

  /** Tear down between sessions: drop anything pending and reset to idle. */
  clear(): void {
    this.queue = [];
    this.responding = false;
    this.clearTimer();
  }

  private sendNow(text: string): void {
    this.responding = true;
    this.armTimer();
    this.inject(text);
  }

  private armTimer(): void {
    this.clearTimer();
    this.timer = setTimeout(() => this.forceDrain(), this.forceDrainMs);
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private forceDrain(): void {
    // A turn appears stuck (no turnComplete in time). Release the next item so
    // background updates aren't lost forever; if more remain the next send re-arms.
    this.responding = false;
    this.clearTimer();
    const next = this.queue.shift();
    if (next !== undefined) this.sendNow(next);
  }
}
