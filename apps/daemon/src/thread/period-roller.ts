// apps/daemon/src/thread/period-roller.ts
//
// Turns finished weeks and months of day summaries into one weekly / monthly summary each, in the
// background, through her opencode thinker (never Gemini, §6). One roll-up at a time, only while
// the thinker is ready and nothing else is thinking, newest ready period first.
import type { PeriodSummary } from '@yuri/memory-engine';
import { readyPeriods, type DayInfo, type ReadyPeriod } from './periods';
import { dayLabel } from './day-label';

/** Stored roll-ups per local day. */
export const ROLLUP_DAILY_CAP = 3;
/** Roll-up calls per local day, failures included: a failing thinker must not be retried every hour. */
export const ROLLUP_DAILY_ATTEMPTS = 6;
export const ROLLUP_TIMEOUT_MS = 90_000;
/** Consecutive failures after which a period is passed over until the next local day. */
export const ROLLUP_FAIL_SKIP = 3;
/** Consecutive failures, across all periods, after which roll-ups stop until the next local day. */
export const ROLLUP_FAIL_STREAK = 3;
export const WEEK_MAX_CHARS = 450;
export const MONTH_MAX_CHARS = 500;

/** At most `max` chars: cut after the last `. `/`! `/`? ` that fits, else hard-cut with `…`. */
export function cutAtSentence(s: string, max: number): string {
  if (s.length <= max) return s;
  // One char past the max, so a sentence that ends exactly at the max still counts.
  const window = s.slice(0, max + 1);
  for (let i = max - 1; i > 0; i--) {
    if ('.!?'.includes(window[i]) && window[i + 1] === ' ') return s.slice(0, i + 1);
  }
  return `${s.slice(0, max - 1).trimEnd()}…`;
}

export interface RollerDeps {
  now(): number;
  today(): string;
  /** EVERY day row the periods cover (the full history), summarizedAt = the day summary's compacted_at. */
  days(): DayInfo[];
  existing(): PeriodSummary[];
  put(p: PeriodSummary): void;
  summarise(text: string, max: number): Promise<string>;
  thinkerReady(): boolean;
  brainBusy(): boolean;
  /** 'running' starts an Activity entry; 'ok' / 'failed' / 'info' finish the one with the same refId.
   *  Only the day's first failure is 'failed' (a toast, §7); later ones are 'info'. */
  record(a: { title: string; status: 'running' | 'ok' | 'failed' | 'info'; detail?: string; refId: string }): void;
}

export class PeriodRoller {
  private running = false;
  /** The local day the counters below belong to; a new day resets them all. */
  private day = '';
  private rolled = 0;
  private attempts = 0;
  private failedToday = 0;
  /** Failures in a row, any period; a success resets it. */
  private streak = 0;
  private failures = new Map<string, number>();

  constructor(private deps: RollerDeps) {}

  /** Checks once and runs at most ONE roll-up. Never throws. */
  async tick(): Promise<void> {
    const d = this.deps;
    if (this.running || !d.thinkerReady() || d.brainBusy()) return;
    const today = d.today();
    if (today !== this.day) {
      this.day = today;
      this.rolled = 0;
      this.attempts = 0;
      this.failedToday = 0;
      this.streak = 0;
      this.failures.clear();
    }
    if (this.rolled >= ROLLUP_DAILY_CAP || this.attempts >= ROLLUP_DAILY_ATTEMPTS || this.streak >= ROLLUP_FAIL_STREAK) return;
    let next: ReadyPeriod | undefined;
    try {
      next = readyPeriods(d.days(), d.existing(), today).find((p) => (this.failures.get(p.period) ?? 0) < ROLLUP_FAIL_SKIP);
    } catch (err) {
      console.error('[thread:roller] could not read the periods:', err);
      return;
    }
    if (!next) return;
    this.running = true;
    this.attempts++;
    try {
      await this.roll(next);
    } finally {
      this.running = false;
    }
  }

  private async roll(p: ReadyPeriod): Promise<void> {
    const d = this.deps;
    const title = `Summarising ${p.kind} ${p.period}`;
    // Taken before the call: a day summary rewritten while it runs is newer, so the period reads stale.
    const startedAt = d.now();
    const refId = `rollup:${p.period}:${startedAt}`;
    const max = p.kind === 'week' ? WEEK_MAX_CHARS : MONTH_MAX_CHARS;
    d.record({ title, status: 'running', refId, detail: `${p.days.length} day summar${p.days.length === 1 ? 'y' : 'ies'}${p.reason === 'stale' ? ' (updated)' : ''}` });
    try {
      const text = p.days.map((x) => `${dayLabel(x.day)}: ${x.summary.trim()}`).join('\n');
      const answer = await d.summarise(text, max);
      // One paragraph: it becomes one line of the CONVERSATION SO FAR block.
      const summary = cutAtSentence(answer.replace(/\s+/g, ' ').trim(), max);
      if (!summary) throw new Error('empty answer');
      d.put({
        period: p.period, kind: p.kind, startDay: p.startDay, endDay: p.endDay,
        summary, dayCount: p.days.length, createdAt: startedAt, source: 'thinker',
      });
      this.rolled++;
      this.streak = 0;
      this.failures.delete(p.period);
      d.record({ title, status: 'ok', refId, detail: `${p.days.length} days → ${summary.length} chars` });
    } catch (err) {
      const n = (this.failures.get(p.period) ?? 0) + 1;
      this.failures.set(p.period, n);
      this.streak++;
      this.failedToday++;
      const msg = err instanceof Error ? err.message : String(err);
      const doneForDay = this.streak >= ROLLUP_FAIL_STREAK || this.attempts >= ROLLUP_DAILY_ATTEMPTS;
      const note = doneForDay ? ' — roll-ups paused until tomorrow' : n >= ROLLUP_FAIL_SKIP ? ' — skipped until tomorrow' : '';
      d.record({
        title, status: this.failedToday === 1 ? 'failed' : 'info', refId,
        detail: `${msg.slice(0, 160)}${note}`,
      });
    }
  }
}
