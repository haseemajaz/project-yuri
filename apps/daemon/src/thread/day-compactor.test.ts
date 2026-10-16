import { describe, it, expect, beforeEach, vi } from 'vitest';
import { openDb, ThreadStore, MAIN_CONVERSATION_ID, localDayKey, localDayBounds, type DB, type MemoryEntry } from '@yuri/memory-engine';
import type { CompactDayInput, CompactDayResult } from './compact-day';
import type { MemoryUpdate } from './memory-updates';
import { DayCompactor, type CompactionTrigger } from './day-compactor';
import { dayLabel } from './day-label';

// Local-constructor timestamps so day keys don't depend on the machine's zone.
const at = (d: number, h = 12) => new Date(2026, 9, d, h).getTime();
const NOW = at(16, 12);
const TODAY = localDayKey(NOW);
const D11 = localDayKey(at(11));
const D12 = localDayKey(at(12));

let db: DB;
beforeEach(() => { db = openDb(':memory:'); });

function insert(role: string, content: string, ts: number): void {
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO messages (id, conversation_id, role, content, ts, day) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, MAIN_CONVERSATION_ID, role, content, ts, localDayKey(ts));
  db.prepare('INSERT INTO messages_fts (content, message_id) VALUES (?, ?)').run(content, id);
}
/** `n` alternating user/assistant messages on the day of `day` (a 'YYYY-MM-DD' made by `at`). */
function seed(day: string, n: number): void {
  const d = Number(day.slice(8));
  for (let i = 0; i < n; i++) insert(i % 2 ? 'assistant' : 'user', `msg ${i} on ${day}`, at(d, 9) + i * 60_000);
}
function seedToolOnly(day: string): void {
  insert('tool', 'tool output', at(Number(day.slice(8)), 10));
}
const statOf = (thread: ThreadStore, day: string) => thread.dayStats().find((s) => s.day === day)!;

const ok = (summary: string, memoryUpdates: MemoryUpdate[] = [], state = '') =>
  async (): Promise<CompactDayResult> => ({ ok: true, summary, memoryUpdates, state });
const busy = () => async (): Promise<CompactDayResult> => ({ ok: false, busy: true, quota: false });
const quota = () => async (): Promise<CompactDayResult> => ({ ok: false, busy: false, quota: true });
const failed = () => async (): Promise<CompactDayResult> => ({ ok: false, busy: false, quota: false });

const openTask = (id: string): MemoryEntry =>
  ({ id, key: id, content: `task ${id}`, timestamp: new Date(at(1)).toISOString(), type: 'task', status: 'pending' });

interface HarnessOpts {
  compact?: (i: CompactDayInput) => Promise<CompactDayResult>;
  stateUpdatedAt?: number;
  coolingDown?: boolean;
  canCall?: boolean;
  memories?: MemoryEntry[];
  updateStatus?: (id: string) => boolean;
}

function harness(o: HarnessOpts = {}) {
  const thread = new ThreadStore(db);
  const memCalls: string[] = [];
  const stateWrites: string[] = [];
  const retries: string[] = [];
  const rerunners: Array<() => void> = [];
  let nowMs = NOW;
  const cleared: string[] = [];
  const records: Array<{ kind: string; status: string; title: string; detail?: string }> = [];
  const inputs: CompactDayInput[] = [];
  let changed = 0;
  let queue: Promise<void> = Promise.resolve();
  const compact = o.compact ?? ok('S');
  const fx = {
    thread, memCalls, stateWrites, retries, cleared, records, inputs,
    get compactCalls() { return inputs.length; },
    get changed() { return changed; },
    rerunners,
    setNow(ms: number) { nowMs = ms; },
    enqueue(job: () => Promise<void>): Promise<void> {
      const run = queue.then(job);
      queue = run.catch(() => {});
      return run;
    },
    compactor: undefined as unknown as DayCompactor,
    async drain(): Promise<void> {
      for (;;) {
        const q = queue;
        await q;
        // A finished job may have queued the next one; wait until nothing new appears.
        await new Promise((r) => setTimeout(r, 0));
        if (q === queue) return;
      }
    },
    async runAndDrain(trigger: CompactionTrigger): Promise<void> {
      fx.compactor.run(trigger);
      await fx.drain();
    },
  };
  fx.compactor = new DayCompactor({
    thread,
    memories: {
      list: () => o.memories ?? [openTask('t1')],
      updateStatus: (id, s) => { memCalls.push(`status:${id}:${s}`); return o.updateStatus ? o.updateStatus(id) : true; },
      deleteMemory: (id) => { memCalls.push(`drop:${id}`); return true; },
      updateContent: (id, c, e) => { memCalls.push(`content:${id}:${c}:${e ? e.length : 'none'}`); return true; },
    },
    compact: (i) => { inputs.push(i); return compact(i); },
    embed: async () => new Float32Array([1, 2, 3]),
    readState: () => ({ text: 'OLD NOTE', updatedAt: o.stateUpdatedAt }),
    writeState: (md) => { stateWrites.push(md); },
    enqueue: (job) => fx.enqueue(job),
    canCall: () => o.canCall ?? true,
    coolingDown: () => o.coolingDown ?? false,
    scheduleRetry: (key, rerun) => { retries.push(key); rerunners.push(rerun); },
    clearRetry: (key) => { cleared.push(key); },
    record: (e) => { records.push(e); },
    onChanged: () => { changed++; },
    now: () => nowMs,
  });
  return fx;
}

/** `n` backlog days ending the day before D12 + 1, i.e. Oct 4 … Oct 4+n-1, all before yesterday. */
function seedBacklog(n: number): string[] {
  const days: string[] = [];
  for (let d = 4; d < 4 + n; d++) { const k = localDayKey(at(d)); seed(k, 2); days.push(k); }
  return days;
}

describe('DayCompactor', () => {
  it('summarizes an old day, archives it, tidies memory, and logs it', async () => {
    seed(D12, 4);
    const fx = harness({ compact: ok('Built X.', [{ id: 't1', action: 'complete' }], 'NOTE') });
    await fx.runAndDrain('startup');
    expect(fx.thread.getDaySummary(D12)).toMatchObject({ summary: 'Built X.', source: 'compaction', messageCount: 4, recompact: false });
    expect(statOf(fx.thread, D12).unarchived).toBe(0);
    expect(fx.memCalls).toContain('status:t1:completed');
    expect(fx.records.map((r) => r.title)).toContain('memory · tidied 1 stale item');
    expect(fx.records.find((r) => r.title.startsWith('memory · tidied'))!.detail).toContain(dayLabel(D12));
    expect(fx.thread.compactionCallsUsed(TODAY)).toBe(1);
    expect(fx.cleared).toContain('compact:' + D12);
    expect(fx.changed).toBeGreaterThan(0);
  });

  it('feeds the day, the previous day summary, its session summaries, offered memories and the note', async () => {
    seed(D12, 2);
    const thread = new ThreadStore(db);
    thread.putDaySummary({ day: localDayKey(at(11)), summary: 'Yesterday-ish.', messageCount: 3, source: 'compaction' });
    thread.addSessionSummary({ day: D12, fromTs: at(12, 9), toTs: at(12, 10), summary: 'Session A.' });
    const fx = harness();
    await fx.runAndDrain('startup');
    const [i] = fx.inputs;
    expect(i.day).toBe(D12);
    expect(i.messages).toHaveLength(2);
    expect(i.previousSummary).toBe('Yesterday-ish.');
    expect(i.sessionSummaries).toEqual(['Session A.']);
    expect(i.memories).toEqual([{ id: 't1', type: 'task', status: 'pending', content: 'task t1', created: localDayKey(at(1)) }]);
    expect(i.workingNote).toBe('OLD NOTE');
  });

  it('logs "day summarized" when nothing was tidied, and rewrites memory content with a fresh embedding', async () => {
    seed(D12, 2);
    const fx = harness({ compact: ok('S', [{ id: 't1', action: 'update', content: 'task t1 v2' }]) });
    await fx.runAndDrain('startup');
    expect(fx.memCalls).toContain('content:t1:task t1 v2:3');
    expect(fx.records.map((r) => r.title)).toContain('memory · tidied 1 stale item');

    db = openDb(':memory:'); seed(D12, 2);
    const fx2 = harness({ compact: ok('S', []) });
    await fx2.runAndDrain('startup');
    expect(fx2.records.map((r) => r.title)).toContain('memory · day summarized');
  });

  it('tidies memory only from the newest day; a backlog day gets no memories and applies none', async () => {
    seed(D11, 2); seed(D12, 2);
    const fx = harness({ compact: ok('S', [{ id: 't1', action: 'complete' }]) });
    await fx.runAndDrain('startup');
    expect(fx.inputs.map((i) => [i.day, i.memories.length])).toEqual([[D11, 0], [D12, 1]]);
    expect(fx.memCalls).toEqual(['status:t1:completed']); // once — from D12
    expect(fx.records.map((r) => r.title)).toEqual(['memory · day summarized', 'memory · tidied 1 stale item']);
    expect(fx.thread.getDaySummary(D11)!.summary).toBe('S');
  });

  it('never tidies memory from a day older than an existing compaction summary', async () => {
    // D12 is the newest candidate, but D13 was already compacted: its view of memory is newer.
    const D13 = localDayKey(at(13));
    seed(D12, 2); seed(D13, 2);
    const thread = new ThreadStore(db);
    thread.putDaySummary({ day: D13, summary: 'Later.', messageCount: 2, source: 'compaction' });
    thread.archiveDay(D13);
    const fx = harness({ compact: ok('S', [{ id: 't1', action: 'complete' }]) });
    await fx.runAndDrain('startup');
    expect(fx.inputs.map((i) => [i.day, i.memories.length])).toEqual([[D12, 0]]);
    expect(fx.memCalls).toEqual([]);
    expect(fx.records.map((r) => r.title)).toEqual(['memory · day summarized']);
  });

  it('continues from the latest earlier summary, across days with none', async () => {
    seed(D12, 2);
    const thread = new ThreadStore(db);
    thread.putDaySummary({ day: localDayKey(at(9)), summary: 'Older.', messageCount: 3, source: 'compaction' });
    thread.putDaySummary({ day: localDayKey(at(10)), summary: '', messageCount: 0, source: 'compaction' });
    const fx = harness();
    await fx.runAndDrain('startup');
    expect(fx.inputs[0].previousSummary).toBe('Older.');
  });

  it('writes state.md only for the newest day and only if the note predates its end', async () => {
    seed(D11, 2); seed(D12, 2);
    const fx = harness({ compact: ok('S', [], 'NOTE'), stateUpdatedAt: localDayBounds(D12).endMs + 1 });
    await fx.runAndDrain('startup');
    expect(fx.stateWrites).toEqual([]);

    db = openDb(':memory:'); seed(D11, 2); seed(D12, 2);
    const fx2 = harness({ compact: ok('S', [], 'NOTE'), stateUpdatedAt: 0 });
    await fx2.runAndDrain('startup');
    expect(fx2.compactCalls).toBe(2);
    expect(fx2.stateWrites).toEqual(['NOTE']); // once — D11 (backlog) never wrote it
  });

  it('never writes an empty note over the working state', async () => {
    seed(D12, 2);
    const fx = harness({ compact: ok('S', [], '   '), stateUpdatedAt: 0 });
    await fx.runAndDrain('startup');
    expect(fx.stateWrites).toEqual([]);
    expect(fx.thread.getDaySummary(D12)!.summary).toBe('S');
  });

  it('archives a dialogue-less day with no Gemini call', async () => {
    seedToolOnly(D12);
    const fx = harness();
    await fx.runAndDrain('startup');
    expect(fx.compactCalls).toBe(0);
    expect(fx.thread.getDaySummary(D12)).toMatchObject({ summary: '', source: 'compaction', messageCount: 0, recompact: false });
    expect(statOf(fx.thread, D12).rawRows).toBe(0);
    expect(fx.thread.compactionCallsUsed(TODAY)).toBe(0);
  });

  it('leaves a day raw and schedules a retry on 503, without spending budget', async () => {
    seed(D12, 2);
    const fx = harness({ compact: busy() });
    await fx.runAndDrain('startup');
    expect(statOf(fx.thread, D12).unarchived).toBe(2);
    expect(fx.retries).toEqual(['compact:' + D12]);
    expect(fx.thread.compactionCallsUsed(TODAY)).toBe(0);
    expect(fx.thread.getDaySummary(D12)).toBeUndefined();
  });

  it('stops for the day on quota and never exceeds 5 calls', async () => {
    const backlog = seedBacklog(8);
    const fx = harness({ compact: ok('S') });
    await fx.runAndDrain('startup');
    expect(fx.compactCalls).toBe(5);
    expect(fx.inputs.map((i) => i.day)).toEqual(backlog.slice(3)); // newest five, oldest first
    expect(backlog.slice(0, 3).map((d) => statOf(fx.thread, d).unarchived)).toEqual([2, 2, 2]);
    expect(fx.thread.compactionCallsUsed(TODAY)).toBe(5);
    await fx.runAndDrain('session');
    expect(fx.compactCalls).toBe(5); // the cap holds across runs

    db = openDb(':memory:'); seedBacklog(8);
    const fx2 = harness({ compact: quota() });
    await fx2.runAndDrain('startup');
    expect(fx2.compactCalls).toBe(1);
    expect(fx2.thread.compactionCallsUsed(TODAY)).toBe(1);
    expect(backlog.map((d) => statOf(fx2.thread, d).unarchived)).toEqual(Array(8).fill(2));
    expect(fx2.retries).toEqual([]);
    expect(fx2.records.filter((r) => r.title === 'memory · quota')).toHaveLength(1);
    await fx2.runAndDrain('session');
    expect(fx2.compactCalls).toBe(1); // quota latches compaction off for the rest of the day
    expect(fx2.records.filter((r) => r.title === 'memory · quota')).toHaveLength(1);

    // A restart the same day (a fresh compactor on the same DB) honours the latch too.
    const restarted = harness({ compact: ok('S') });
    await restarted.runAndDrain('startup');
    expect(restarted.compactCalls).toBe(0);

    // The next day the budget is back.
    restarted.setNow(NOW + 24 * 3_600_000);
    await restarted.runAndDrain('midnight');
    expect(restarted.compactCalls).toBe(5);
  });

  it('archives a dialogue-less day even on a quota-latched day', async () => {
    seed(D12, 2);
    const fx = harness({ compact: quota() });
    await fx.runAndDrain('startup');
    seedToolOnly(D11);
    await fx.runAndDrain('session');
    expect(fx.compactCalls).toBe(1);
    expect(statOf(fx.thread, D11).rawRows).toBe(0);
  });

  it('a 503 on the oldest day leaves the newer day uncalled', async () => {
    seed(D11, 2); seed(D12, 2);
    const fx = harness({ compact: busy() });
    await fx.runAndDrain('startup');
    expect(fx.inputs.map((i) => i.day)).toEqual([D11]);
    expect(fx.retries).toEqual(['compact:' + D11]);
  });

  it("a scheduled retry's rerun runs the compactor again", async () => {
    seed(D12, 2);
    let first = true;
    const fx = harness({ compact: async () => (first ? ((first = false), busy()()) : ok('S')()) });
    await fx.runAndDrain('startup');
    expect(fx.compactCalls).toBe(1);
    fx.rerunners[0]();
    await fx.drain();
    expect(fx.compactCalls).toBe(2);
    expect(fx.thread.getDaySummary(D12)!.summary).toBe('S');
  });

  it('counts a failed call, leaves that day raw, logs it once, and moves on', async () => {
    seed(D11, 2); seed(D12, 2);
    let n = 0;
    const fx = harness({ compact: async (i) => (i.day === D11 ? failed()() : (n++, ok('S')())) });
    await fx.runAndDrain('startup');
    expect(statOf(fx.thread, D11).unarchived).toBe(2);
    expect(fx.thread.getDaySummary(D11)).toBeUndefined();
    expect(statOf(fx.thread, D12).unarchived).toBe(0);
    expect(n).toBe(1);
    expect(fx.thread.compactionCallsUsed(TODAY)).toBe(2);
    const failures = () => fx.records.filter((r) => r.title === 'memory · day summary failed');
    expect(failures()).toEqual([{ kind: 'error', status: 'failed', title: 'memory · day summary failed', detail: dayLabel(D11) }]);
    await fx.runAndDrain('session');
    expect(failures()).toHaveLength(1);
  });

  it('treats an ok reply with an empty summary as a failure', async () => {
    seed(D12, 2);
    const fx = harness({ compact: ok('  ', [], 'NOTE'), stateUpdatedAt: 0 });
    await fx.runAndDrain('startup');
    expect(fx.thread.getDaySummary(D12)).toBeUndefined();
    expect(statOf(fx.thread, D12).unarchived).toBe(2);
    expect(fx.thread.compactionCallsUsed(TODAY)).toBe(1);
    expect(fx.stateWrites).toEqual([]);
    expect(fx.records.map((r) => r.title)).toContain('memory · day summary failed');
  });

  it('keeps the day summary when a memory update throws', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    seed(D12, 2);
    const fx = harness({
      compact: ok('Built X.', [{ id: 't1', action: 'complete' }]),
      updateStatus: () => { throw new Error('db locked'); },
    });
    await fx.runAndDrain('startup');
    expect(fx.thread.getDaySummary(D12)!.summary).toBe('Built X.');
    expect(statOf(fx.thread, D12).unarchived).toBe(0);
    expect(fx.records.some((r) => r.kind === 'error' && r.title === 'memory · tidy failed')).toBe(true);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
  });

  it('never writes an empty summary for a day that had dialogue', async () => {
    // Dialogue already archived, a stray tool row left raw: free path, but no '' card.
    seed(D12, 2);
    db.prepare('UPDATE messages SET archived = 1 WHERE day = ?').run(D12);
    seedToolOnly(D12);
    const fx = harness();
    await fx.runAndDrain('startup');
    expect(fx.compactCalls).toBe(0);
    expect(fx.thread.getDaySummary(D12)).toBeUndefined();
    expect(statOf(fx.thread, D12).rawRows).toBe(0);
  });

  it('a recompact day with no dialogue keeps its summary, clears the flag, and makes no call', async () => {
    seedToolOnly(D12);
    const thread = new ThreadStore(db);
    thread.putDaySummary({ day: D12, summary: 'Migrated.', messageCount: 0, source: 'migrated', recompact: true });
    const fx = harness();
    await fx.runAndDrain('startup');
    expect(fx.compactCalls).toBe(0);
    expect(fx.thread.getDaySummary(D12)).toMatchObject({ summary: 'Migrated.', source: 'migrated', recompact: false });
  });

  it('sends the archived transcript of a migrated recompact day', async () => {
    seed(D12, 4);
    db.prepare('UPDATE messages SET archived = 1 WHERE day = ?').run(D12);
    new ThreadStore(db).putDaySummary({ day: D12, summary: 'Stitched.', messageCount: 4, source: 'migrated', recompact: true });
    const fx = harness({ compact: ok('Real summary.') });
    await fx.runAndDrain('startup');
    expect(fx.inputs.map((i) => i.messages.length)).toEqual([4]);
    expect(fx.thread.getDaySummary(D12)).toMatchObject({ summary: 'Real summary.', source: 'compaction', recompact: false, messageCount: 4 });
  });

  it('does nothing while cooling down or with no keys', async () => {
    seed(D12, 2); seedToolOnly(D11);
    const cooling = harness({ coolingDown: true });
    await cooling.runAndDrain('startup');
    expect(cooling.compactCalls).toBe(0);
    expect(statOf(cooling.thread, D12).unarchived).toBe(2);
    expect(statOf(cooling.thread, D11).rawRows).toBe(0); // the dialogue-less day costs no call, so it still archives

    db = openDb(':memory:'); seed(D12, 2);
    const noKeys = harness({ canCall: false });
    await noKeys.runAndDrain('startup');
    expect(noKeys.compactCalls).toBe(0);

    db = openDb(':memory:'); seed(D12, 2);
    const control = harness();
    await control.runAndDrain('startup');
    expect(control.compactCalls).toBe(1);
  });

  it('lets an extraction queued mid-run go before the next day', async () => {
    seed(D11, 2); seed(D12, 2);
    const order: string[] = [];
    let fx!: ReturnType<typeof harness>;
    fx = harness({
      compact: async (i) => {
        order.push(`day:${i.day}`);
        if (i.day === D11) void fx.enqueue(async () => { order.push('extract'); });
        return ok('S')();
      },
    });
    await fx.runAndDrain('startup');
    expect(order).toEqual([`day:${D11}`, 'extract', `day:${D12}`]);
  });

  it('a run asked for mid-run waits for the current one, then runs once', async () => {
    seed(D11, 2); seed(D12, 2);
    const D10 = localDayKey(at(10));
    let fx!: ReturnType<typeof harness>;
    fx = harness({
      compact: async (i) => {
        // A day appears mid-run; only the rerun's fresh plan can see it.
        if (i.day === D11) { seed(D10, 2); fx.compactor.run('session'); fx.compactor.run('session'); }
        return ok('S')();
      },
    });
    await fx.runAndDrain('startup');
    expect(fx.inputs.map((i) => i.day)).toEqual([D11, D12, D10]);
  });

  it('runs at local midnight and re-arms for the next one; stop() disarms it', () => {
    vi.useFakeTimers();
    try {
      const fx = harness();
      const runs: string[] = [];
      fx.compactor.run = (t) => { runs.push(t); };
      fx.compactor.startMidnightTimer();
      vi.advanceTimersByTime(localDayBounds(TODAY).endMs - NOW + 999);
      expect(runs).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(runs).toEqual(['midnight']);
      expect(vi.getTimerCount()).toBe(1);
      fx.compactor.stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('stop() ends a run before the next day', async () => {
    seed(D11, 2); seed(D12, 2);
    let fx!: ReturnType<typeof harness>;
    fx = harness({ compact: async () => { fx.compactor.stop(); return ok('S')(); } });
    await fx.runAndDrain('startup');
    expect(fx.compactCalls).toBe(1);
  });
});
