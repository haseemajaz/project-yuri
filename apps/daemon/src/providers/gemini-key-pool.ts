/**
 * A pool of Gemini API keys (multiple Google accounts) with per-(key, model) quota cooldowns.
 *
 * Free-tier quota is per-account AND per-model, so the total usable quota is roughly
 * Σ over (keys × models) of each model's RPD. `pick` drains the highest-priority model across
 * ALL keys before falling to the next model, maximizing use of the big buckets (e.g.
 * gemini-3.1-flash-lite at 500 RPD) before the small ones (the 20-RPD flash models). Pure logic.
 */
export interface KeyHealth {
  index: number;
  /** model id → epoch ms until which that (key, model) is cooling. */
  coolingModels: Record<string, number>;
}

export class GeminiKeyPool {
  private keys: string[];
  private now: () => number;
  /** `${keyIndex}:${model}` → epoch ms until cooling ends. */
  private cooldowns = new Map<string, number>();

  constructor(keys: string[], now: () => number = Date.now) {
    this.keys = keys;
    this.now = now;
  }

  get keyCount(): number {
    return this.keys.length;
  }

  private cooling(keyIndex: number, model: string): boolean {
    return this.now() < (this.cooldowns.get(`${keyIndex}:${model}`) ?? 0);
  }

  /**
   * Best available (key, model) for an ordered (highest-priority-first) model list, draining the
   * top model across all keys first. Returns null when every combo is in cooldown.
   */
  pick(models: string[]): { keyIndex: number; model: string } | null {
    for (const model of models) {
      for (let keyIndex = 0; keyIndex < this.keys.length; keyIndex++) {
        if (!this.cooling(keyIndex, model)) return { keyIndex, model };
      }
    }
    return null;
  }

  /** Mark a specific (key, model) as quota-exhausted for `retryMs` (clamped 30s–5min). */
  note429(keyIndex: number, model: string, retryMs = 60_000): void {
    const ms = Math.min(Math.max(retryMs, 30_000), 300_000);
    this.cooldowns.set(`${keyIndex}:${model}`, this.now() + ms);
  }

  isExhausted(models: string[]): boolean {
    return this.pick(models) === null;
  }

  keyAt(index: number): string {
    return this.keys[index];
  }

  /** Per-key view of which models are cooling (for the UI / usage panel). */
  health(): KeyHealth[] {
    const now = this.now();
    return this.keys.map((_, index) => {
      const coolingModels: Record<string, number> = {};
      for (const [k, until] of this.cooldowns) {
        const [idxStr, model] = k.split(/:(.+)/);
        if (Number(idxStr) === index && until > now) coolingModels[model] = until;
      }
      return { index, coolingModels };
    });
  }
}
