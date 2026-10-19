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

export interface SubmitOptions {
  /** Called right before the text is actually injected (never for an item dropped as a
   *  duplicate or cleared with the session). Returning false skips it — the next queued item
   *  goes instead. Lets a caller commit "this was said" only when it really is. */
  claim?: () => boolean;
}

interface Item { text: string; claim?: () => boolean }

export interface SpeechGateOptions {
  /** Force-release a held injection if a turn never completes (stalled session). */
  forceDrainMs?: number;
  /** Window in which re-submitting identical text is treated as a duplicate. */
  repeatWindowMs?: number;
}

export class SpeechGate {
  private responding = false;
  private paused = false;
  private queue: Item[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly inject: InjectFn;
  private readonly forceDrainMs: number;
  private readonly repeatWindowMs: number;
  private lastSentText: string | null = null;
  private lastSentAt = 0;
  /** Recent normalized injections (capped) so A→B→A repeats are caught, not just A→A. */
  private recentSent: Array<{ norm: string; at: number }> = [];

  constructor(inject: InjectFn, opts: SpeechGateOptions = {}) {
    this.inject = inject;
    this.forceDrainMs = opts.forceDrainMs ?? 45000;
    this.repeatWindowMs = opts.repeatWindowMs ?? 120000;
  }

  /** True while Yuri is mid-turn — callers use this to ignore self-echo from the mic. */
  get isResponding(): boolean {
    return this.responding;
  }

  /**
   * Queue or speak injected text depending on whether the model is mid-turn.
   * Identical text already queued (or just sent moments ago) is DROPPED — without
   * this, a duplicated background result makes Yuri say the same thing twice in a
   * row, which reads as broken rather than natural.
   */
  submit(text: string, opts: SubmitOptions = {}): void {
    if (this.isDuplicate(text)) {
      console.log('[YURI:speech-gate] Dropped duplicate injection (already queued/just spoken)');
      return;
    }
    const item: Item = { text, claim: opts.claim };
    if (this.responding || this.paused) {
      this.queue.push(item); // hold until the turn finishes / we're un-paused
    } else {
      this.sendNow(item);
    }
  }

  /**
   * Hold ALL injected speech (do-not-disturb: the user is on a call or in a meeting).
   * Background results still queue in order — they're delivered on resume, not lost.
   */
  pause(): void {
    this.paused = true;
    this.clearTimer(); // don't force-drain into someone else's conversation
  }

  /** Resume after do-not-disturb and release anything that piled up, in order. */
  resume(): void {
    this.paused = false;
    if (!this.responding) this.releaseNext();
  }

  /** True if this exact text is pending, or was sent within the repeat window. */
  /**
   * Compare on normalized text (case, punctuation and whitespace stripped) so a
   * reworded-but-identical update still counts as a repeat, and check the last few
   * things said — not just the most recent — so an A→B→A pattern is caught too.
   */
  private static normalize(text: string): string {
    return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  private isDuplicate(text: string): boolean {
    const norm = SpeechGate.normalize(text);
    if (!norm) return false;
    if (this.queue.some((q) => SpeechGate.normalize(q.text) === norm)) return true;
    const cutoff = Date.now() - this.repeatWindowMs;
    return this.recentSent.some((r) => r.norm === norm && r.at >= cutoff);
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
    if (this.paused) return; // hold everything until do-not-disturb ends
    this.releaseNext();
  }

  /** User barged in: the turn was cut but another is incoming — keep holding. */
  noteInterrupted(): void {
    if (this.responding) this.armTimer();
  }

  /** Tear down between sessions: drop anything pending and reset to idle. */
  clear(): void {
    this.queue = [];
    this.responding = false;
    this.paused = false;
    this.lastSentText = null;
    this.lastSentAt = 0;
    this.recentSent = [];
    this.clearTimer();
  }

  /** Send the next queued item whose claim holds; refused ones are dropped. */
  private releaseNext(): void {
    while (this.queue.length > 0) {
      if (this.sendNow(this.queue.shift()!)) return;
    }
  }

  /** False when the item's claim refused it (nothing was sent; the gate stays as it was). */
  private sendNow(item: Item): boolean {
    if (item.claim) {
      let ok = false;
      try { ok = item.claim(); } catch (e) { console.error('[YURI:speech-gate] claim failed:', e); }
      if (!ok) return false;
    }
    const text = item.text;
    this.responding = true;
    this.lastSentText = text;
    this.lastSentAt = Date.now();
    this.recentSent.push({ norm: SpeechGate.normalize(text), at: this.lastSentAt });
    if (this.recentSent.length > 8) this.recentSent.shift();
    this.armTimer();
    this.inject(text);
    return true;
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
    this.releaseNext();
  }
}
