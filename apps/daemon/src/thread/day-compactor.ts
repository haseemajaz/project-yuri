// apps/daemon/src/thread/day-compactor.ts
//
// Turns past days of the one continuous conversation into dated summaries, so her
// prompt carries yesterday and today raw and everything older as a few sentences.
// Runs at startup, at each voice-session start and at local midnight. Each day is
// its own job on the daemon's serial memory queue, so a session-end extraction can
// slip in between two days instead of waiting out a whole backlog.

import {
  localDayBounds,
  localDayKey,
  msUntilNextLocalMidnight,
  type MemoryEntry,
  type ThreadStore,
} from '@yuri/memory-engine';
import { RAW_BUDGET_CHARS } from '../brain/conversation-budget';
import type { CompactDayInput, CompactDayResult } from './compact-day';
import { COMPACTION_DAILY_CAP, planCompaction, shouldApplyState } from './compaction-plan';
import { applyMemoryUpdates, memoriesOfferedFor, type MemoryUpdateCounts } from './memory-updates';
import { dayLabel } from './day-label';

export type CompactionTrigger = 'startup' | 'session' | 'midnight' | 'retry';

/** The title of the quota note, so the daemon can route it through its own once-a-day guard. */
export const COMPACTION_QUOTA_TITLE = 'memory · quota';

/** kv: the local day a daily-quota answer latched compaction off. Persisted, so a restart that day honours it. */
const QUOTA_DAY_KEY = 'compaction_quota_day';

export interface DayCompactorDeps {
  thread: ThreadStore;
  memories: { list(): MemoryEntry[]; updateStatus(id: string, s: MemoryEntry['status']): boolean; deleteMemory(id: string): boolean; updateContent(id: string, c: string, e?: Float32Array | null): boolean };
  compact: (input: CompactDayInput) => Promise<CompactDayResult>;
  embed: (text: string) => Promise<Float32Array | null>;
  readState: () => { text?: string; updatedAt?: number };
  writeState: (md: string) => void;
  enqueue: (job: () => Promise<void>) => Promise<void>; // the daemon's serial memoryQueue
  canCall: () => boolean;      // keys configured
  coolingDown: () => boolean;  // keyPool.isExhausted(modelGroups().text)
  scheduleRetry: (key: string, rerun: () => void) => void;
  clearRetry: (key: string) => void;
  record: (e: { kind: 'system' | 'error'; status: 'ok' | 'info' | 'failed'; title: string; detail?: string }) => void;
  onChanged: () => void;
  now?: () => number; timeZone?: string;
}

/** What one day's job tells the chain: go on to the next planned day, or end the run. */
type DayOutcome = 'next' | 'stop';

export class DayCompactor {
  private readonly deps: DayCompactorDeps;
  private running = false;
  private rerun: CompactionTrigger | null = null;
  private stopped = false;
  private midnightTimer: NodeJS.Timeout | null = null;
  /** The local day a quota note was last recorded — it will not clear before midnight. */
  private quotaNotedDay = '';
  /** Days whose failure was already logged, so every later trigger retrying them stays quiet. */
  private failureNoted = new Set<string>();

  constructor(deps: DayCompactorDeps) {
    this.deps = deps;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  private today(): string {
    return localDayKey(this.now(), this.deps.timeZone);
  }

  /** Plans, then enqueues ONE day; each finished day enqueues the next. */
  run(trigger: CompactionTrigger): void {
    if (this.stopped) return;
    // One chain at a time: a second plan made now would count the same budget twice.
    if (this.running) { this.rerun = trigger; return; }
    const { thread } = this.deps;
    let plan: ReturnType<typeof planCompaction>;
    try {
      const today = this.today();
      plan = planCompaction({
        today,
        stats: thread.dayStats(),
        summaries: thread.listDaySummaries(),
        rawBudget: RAW_BUDGET_CHARS,
        callsUsedToday: thread.compactionCallsUsed(today),
        coolingDown: this.cannotCall(),
      });
    } catch (err) {
      console.error(`[thread:compactor] planning (${trigger}) failed:`, err);
      return;
    }
    if (plan.days.length === 0) return;
    console.log(`[thread:compactor] ${trigger}: ${plan.days.length} day(s) to compact (${plan.days.join(', ')})`);
    this.running = true;
    this.enqueueDay(plan.days, 0, plan.newestCandidate);
  }

  /** No paid call now: the pool is cooling, there are no keys, or today's quota is already spent. */
  private cannotCall(): boolean {
    return this.deps.thread.getKv(QUOTA_DAY_KEY) === this.today() || this.deps.coolingDown() || !this.deps.canCall();
  }

  private enqueueDay(days: string[], index: number, newestCandidate: string | null): void {
    if (this.stopped || index >= days.length) { this.finish(); return; }
    // Not awaited: the queue is serial, and this runs inside the previous day's job.
    void this.deps.enqueue(async () => {
      let outcome: DayOutcome = 'stop';
      try {
        outcome = await this.compactOne(days[index], newestCandidate);
      } catch (err) {
        console.error(`[thread:compactor] ${days[index]} failed:`, err);
        outcome = 'next';
      }
      if (outcome === 'next') this.enqueueDay(days, index + 1, newestCandidate);
      else this.finish();
    });
  }

  private finish(): void {
    this.running = false;
    const again = this.rerun;
    this.rerun = null;
    if (again && !this.stopped) this.run(again);
  }

  private async compactOne(day: string, newestCandidate: string | null): Promise<DayOutcome> {
    const { thread, timeZone } = this.deps;
    // Re-read: an extraction or another write may have run since the plan was made.
    const stat = thread.dayStat(day);
    const existing = thread.getDaySummary(day);
    const recompact = !!existing?.recompact;
    if (!stat && !recompact) return 'next';

    // Nothing left to summarize: archive the leftover rows, no call, no budget.
    const total = stat?.total ?? 0;
    if (total === 0 || (stat!.unarchived === 0 && !recompact)) {
      // The empty card is only for a day nobody spoke on; a day with dialogue never becomes one.
      if (!existing && total === 0) thread.putDaySummary({ day, summary: '', source: 'compaction', messageCount: 0, recompact: false });
      else if (existing?.recompact) thread.putDaySummary({ ...existing, recompact: false });
      thread.archiveDay(day);
      this.deps.onChanged();
      return 'next';
    }

    // Belt and braces over the plan: the budget or the pool may have changed meanwhile.
    const today = this.today();
    if (thread.compactionCallsUsed(today) >= COMPACTION_DAILY_CAP || this.cannotCall()) return 'stop';

    const dayEndMs = localDayBounds(day, timeZone).endMs;
    // Memory is today's truth. A backlog day, or one older than a day already compacted, would judge
    // it by a stale view and undo newer changes, so only the newest compactable day may tidy it.
    const tidies = day === newestCandidate && !thread.hasCompactionSummaryAfter(day);
    const offered = tidies ? memoriesOfferedFor(this.deps.memories.list(), dayEndMs) : [];
    const state = this.deps.readState();
    const result = await this.deps.compact({
      day,
      messages: thread.dayMessages(day),
      sessionSummaries: thread.sessionSummariesFor([day]).map((s) => s.summary),
      // The latest earlier summary, not the literal day before: days nobody spoke on have none.
      previousSummary: thread.latestDaySummaryBefore(day)?.summary,
      memories: offered.map((m) => ({
        id: m.id,
        type: m.type,
        status: m.status,
        content: m.content,
        created: localDayKey(Date.parse(m.timestamp), timeZone),
      })),
      workingNote: state.text,
    });

    if (!result.ok && result.busy) {
      // An overload costs no quota, so it is not counted. Stop so days stay in order.
      this.deps.scheduleRetry(`compact:${day}`, () => this.run('retry'));
      return 'stop';
    }
    // Every other answer spent a request, including a failure.
    thread.noteCompactionCall(this.today());

    if (!result.ok && result.quota) {
      // The day waits for tomorrow's trigger: a spent daily quota does not come back sooner.
      thread.setKv(QUOTA_DAY_KEY, this.today());
      this.noteQuota();
      return 'stop';
    }
    // An empty summary would turn a real day into an empty card; keep it raw instead.
    if (!result.ok || !result.summary.trim()) {
      this.noteFailure(day);
      return 'next';
    }

    thread.putDaySummary({ day, summary: result.summary.trim(), source: 'compaction', recompact: false, messageCount: stat!.total });
    thread.archiveDay(day);
    this.failureNoted.delete(day);

    let counts: MemoryUpdateCounts = { completed: 0, updated: 0, dropped: 0, ignored: 0 };
    if (tidies) {
      try {
        counts = await applyMemoryUpdates(result.memoryUpdates, offered, {
          complete: (id) => this.deps.memories.updateStatus(id, 'completed'),
          drop: (id) => this.deps.memories.deleteMemory(id),
          update: async (id, content) => this.deps.memories.updateContent(id, content, await this.safeEmbed(content)),
        });
      } catch (err) {
        // The summary is already saved; a memory write failing must not lose the day.
        console.error(`[thread:compactor] memory updates for ${day} failed:`, err);
        this.deps.record({ kind: 'error', status: 'failed', title: 'memory · tidy failed', detail: `${dayLabel(day)}: ${(err as Error).message}` });
      }
    }

    // Only the newest day may move the note forward, and never over a newer note or with nothing.
    if (result.state.trim() && shouldApplyState({ day, newestCandidate, stateUpdatedAt: state.updatedAt, dayEndMs })) {
      this.deps.writeState(result.state.trim());
    }

    const n = counts.completed + counts.updated + counts.dropped;
    this.deps.record({
      kind: 'system',
      status: 'ok',
      title: n > 0 ? `memory · tidied ${n} stale item${n === 1 ? '' : 's'}` : 'memory · day summarized',
      detail: `${dayLabel(day)} — ${counts.completed} completed, ${counts.updated} updated, ${counts.dropped} dropped`,
    });
    this.deps.onChanged();
    this.deps.clearRetry(`compact:${day}`);
    return 'next';
  }

  private async safeEmbed(text: string): Promise<Float32Array | null> {
    try { return await this.deps.embed(text); } catch { return null; }
  }

  private noteQuota(): void {
    const today = this.today();
    if (this.quotaNotedDay === today) return;
    this.quotaNotedDay = today;
    this.deps.record({
      kind: 'system',
      status: 'info',
      title: COMPACTION_QUOTA_TITLE,
      detail: 'The daily Gemini quota is spent, so older days stay as they are for now — they will be summarized tomorrow.',
    });
  }

  private noteFailure(day: string): void {
    if (this.failureNoted.has(day)) return;
    this.failureNoted.add(day);
    this.deps.record({ kind: 'error', status: 'failed', title: 'memory · day summary failed', detail: dayLabel(day) });
  }

  /** Re-armed every night: a timer set for "midnight" once would drift with DST. */
  startMidnightTimer(): void {
    if (this.stopped) return;
    if (this.midnightTimer) clearTimeout(this.midnightTimer);
    // A second of slack so the new day's key is certain when it fires. After sleep it can fire
    // late; the startup and session triggers cover a missed midnight.
    const delay = msUntilNextLocalMidnight(this.now(), this.deps.timeZone) + 1_000;
    this.midnightTimer = setTimeout(() => {
      this.midnightTimer = null;
      this.run('midnight');
      this.startMidnightTimer();
    }, delay);
  }

  stop(): void {
    this.stopped = true;
    if (this.midnightTimer) { clearTimeout(this.midnightTimer); this.midnightTimer = null; }
  }
}
