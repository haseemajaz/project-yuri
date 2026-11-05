import { describe, it, expect } from 'vitest';
import { openDb, AwarenessStore, localDayKey, type AwarenessEventInput } from '@yuri/memory-engine';
import { AWARENESS_SCREEN_DAILY_CAP, AWARENESS_SCREEN_MIN_GAP_MS, ScreenSampler, type ScreenSamplerDeps } from './screen-sampler';

/** The thread-store kv pair, faked: the latch and the day's counter live there. */
function fakeKv() {
  const map = new Map<string, string>();
  return {
    map,
    getKv: (key: string) => map.get(key),
    setKv: (key: string, value: string) => { map.set(key, value); },
  };
}

interface HarnessOpts {
  /** What the (fake) memory-model call answers. */
  summarize?: (frame: string) => Promise<string>;
  now?: () => number;
  canCall?: () => boolean;
  coolingDown?: () => boolean;
  /** The real scheduler re-arms a timer; the test reruns inline instead. */
  rerunInline?: boolean;
}

function harness(o: HarnessOpts = {}) {
  const db = openDb(':memory:');
  const store = new AwarenessStore(db);
  const kv = fakeKv();
  const frames: string[] = [];
  const records: Array<{ kind: string; status: string; title: string; detail?: string }> = [];
  let retries = 0;
  let cleared = 0;
  let rerun: (() => void) | null = null;
  const sampler = new ScreenSampler({
    store,
    kv,
    now: o.now ?? (() => 10_000_000),
    summarize: async (frame) => {
      frames.push(frame);
      return (o.summarize ?? (async () => 'Terminal, failing build'))(frame);
    },
    canCall: o.canCall ?? (() => true),
    coolingDown: o.coolingDown ?? (() => false),
    scheduleRetry: (fn) => { retries++; rerun = fn; if (o.rerunInline) fn(); },
    clearRetry: () => { cleared++; rerun = null; },
    record: (e) => records.push(e as never),
  });
  const rows = (): AwarenessEventInput[] => store.page({ kinds: ['screen'], limit: 20 }).events;
  return { sampler, store, kv, frames, records, rows, get retries() { return retries; }, get cleared() { return cleared; }, get rerun() { return rerun; } };
}

const T0 = 10_000_000;

describe('ScreenSampler', () => {
  it('one allowed sample → one provider call → one stored row, and the frame is discarded', async () => {
    const fx = harness();
    await fx.sampler.offer('frame-a');
    expect(fx.frames).toEqual(['frame-a']);
    expect(fx.rows()).toHaveLength(1);
    expect(fx.rows()[0]).toMatchObject({ ts: T0, kind: 'screen', summary: 'Terminal, failing build' });
    // Hash + one-line summary only: neither the kv latch/counter nor the row keeps the image.
    expect(fx.kv.map.get(`awareness_samples:${localDayKey(T0)}`)).toBe('1');
    expect([...fx.kv.map.values()].join(' ')).not.toContain('frame-a');
    expect(JSON.stringify(fx.rows()[0])).not.toContain('frame-a');
    expect(fx.rows()[0]!.detail).toBeUndefined();
  });

  it('spends one call per changed frame, and nothing inside the gap', async () => {
    let ms = T0;
    const fx = harness({ now: () => ms });
    await fx.sampler.offer('frame-a');
    await fx.sampler.offer('frame-a');                                     // identical hash
    ms = T0 + AWARENESS_SCREEN_MIN_GAP_MS - 60_000;                        // changed, inside the gap
    await fx.sampler.offer('frame-b');
    ms = T0 + AWARENESS_SCREEN_MIN_GAP_MS + 60_000;                        // changed, past the gap
    await fx.sampler.offer('frame-c');
    expect(fx.frames).toEqual(['frame-a', 'frame-c']);
    expect(fx.rows().map((r) => r.summary)).toEqual(['Terminal, failing build', 'Terminal, failing build']);
  });

  it('spends nothing once the day\'s cap is reached', async () => {
    const fx = harness();
    const today = localDayKey(T0);
    fx.kv.setKv(`awareness_samples:${today}`, String(AWARENESS_SCREEN_DAILY_CAP));
    await fx.sampler.offer('frame-a');
    expect(fx.frames).toHaveLength(0);
    expect(fx.rows()).toHaveLength(0);
  });

  it('spends nothing while the text pool cools down or has no keys', async () => {
    const cooling = harness({ coolingDown: () => true });
    await cooling.sampler.offer('frame-a');
    const keyless = harness({ canCall: () => false });
    await keyless.sampler.offer('frame-a');
    expect(cooling.frames).toHaveLength(0);
    expect(keyless.frames).toHaveLength(0);
  });

  it('spends nothing on an empty frame', async () => {
    const fx = harness();
    await fx.sampler.offer('');
    expect(fx.frames).toHaveLength(0);
    expect(fx.rows()).toHaveLength(0);
  });

  it('records no row when the model answers with an empty summary', async () => {
    const fx = harness({ summarize: async () => '   ' });
    await fx.sampler.offer('frame-a');
    expect(fx.frames).toHaveLength(1);
    expect(fx.rows()).toHaveLength(0);
  });

  it('a daily-quota 429 latches off for the day, notes once, and no later frame spends a call', async () => {
    const fx = harness({ summarize: async () => { throw new Error('429 RESOURCE_EXHAUSTED: free tier quota'); } });
    await fx.sampler.offer('frame-a');
    expect(fx.rows()).toHaveLength(0);
    expect(fx.kv.map.get('awareness_quota_day')).toBe(localDayKey(T0));
    // A later, changed frame well past the gap: still nothing (fail-open, not an error toast).
    await fx.sampler.offer('frame-b');
    expect(fx.frames).toHaveLength(1);
    const notes = fx.records.filter((r) => r.title === 'awareness · quota');
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: 'system', status: 'info' });
  });

  it('an overloaded 503 schedules one retry that re-takes the frame, and a success clears it', async () => {
    let first = true;
    const fx = harness({
      summarize: async () => {
        if (first) { first = false; throw new Error('503 UNAVAILABLE: high demand'); }
        return 'Editor, mid-edit';
      },
      rerunInline: true,
    });
    await fx.sampler.offer('frame-a');
    // The harness reruns inline instead of arming a timer; let that second pass land.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fx.retries).toBe(1);
    expect(fx.frames).toEqual(['frame-a', 'frame-a']);
    expect(fx.cleared).toBe(1);
    expect(fx.rows()).toMatchObject([{ ts: T0, kind: 'screen', summary: 'Editor, mid-edit' }]);
  });

  it('a generic failure changes nothing but is noted once', async () => {
    const fx = harness({ summarize: async () => { throw new Error('boom'); } });
    await fx.sampler.offer('frame-a');
    await fx.sampler.offer('frame-a');
    await fx.sampler.offer('frame-b');
    expect(fx.retries).toBe(0);
    expect(fx.kv.map.size).toBe(1); // only the day's counter
    expect(fx.records.filter((r) => r.title === 'awareness · screen sample failed')).toHaveLength(1);
  });

  it('does nothing after stop()', async () => {
    const fx = harness();
    fx.sampler.stop();
    await fx.sampler.offer('frame-a');
    expect(fx.frames).toHaveLength(0);
  });

  it('keeps one call in flight: a frame arriving mid-call is not sampled twice', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const fx = harness({ summarize: async () => { await gate; return 'line'; } });
    const first = fx.sampler.offer('frame-a');
    await Promise.resolve();               // the first call has started and is waiting
    const second = fx.sampler.offer('frame-b');
    release();
    await Promise.all([first, second]);
    expect(fx.frames).toEqual(['frame-a']);
    expect(fx.rows()).toHaveLength(1);
  });
});
