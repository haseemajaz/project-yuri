import { describe, it, expect, vi, afterEach } from 'vitest';
import type { AwarenessEventInput } from '@yuri/memory-engine';
import { parseFocusOutput, FocusPoller, startFocusWatch, describeFocusError } from './focus-watcher';

describe('parseFocusOutput', () => {
  it('splits on the FIRST comma only: a window title may contain commas', () => {
    expect(parseFocusOutput('Finder, All My Files, yuri 2.1.0 — README.md')).toEqual({ app: 'Finder', title: 'All My Files, yuri 2.1.0 — README.md' });
  });
  it('trims and de-quotes both parts', () => {
    expect(parseFocusOutput('  Xcode , "main.swift — yuri" ')).toEqual({ app: 'Xcode', title: 'main.swift — yuri' });
  });
  it('records an only-app sample with an empty title when the window is missing', () => {
    expect(parseFocusOutput('Dashboard, missing value')).toEqual({ app: 'Dashboard', title: '' });
    expect(parseFocusOutput('TextEdit, ')).toEqual({ app: 'TextEdit', title: '' });
  });
  it('returns null on an unparseable answer (fail-open)', () => {
    expect(parseFocusOutput('Error: osascript is not allowed assistive access. (-1719)')).toBeNull();
    expect(parseFocusOutput('')).toBeNull();
  });
  it('returns null when the app itself is missing', () => {
    expect(parseFocusOutput('missing value, TextEdit')).toBeNull();
  });
});

describe('FocusPoller', () => {
  function fakeStore() {
    const records: AwarenessEventInput[] = [];
    return { records, record: (e: AwarenessEventInput) => records.push(e) };
  }

  it('records the first sample into the store as kind focus', async () => {
    const store = fakeStore();
    const p = new FocusPoller({ store, now: () => 1_000, query: async () => 'Xcode, main.swift' });
    await p.poll();
    expect(store.records).toEqual([{ ts: 1_000, kind: 'focus', app: 'Xcode', title: 'main.swift' }]);
  });

  it('applies the dedupe rules, not just the first sample', async () => {
    const store = fakeStore();
    const answers = ['Xcode, main.swift', 'Xcode, main.swift — line 42', 'Xcode, main.swift — line 43'];
    const p = new FocusPoller({
      store,
      now: () => 0,
      query: async () => answers.shift() ?? 'Xcode, main.swift — line 43',
    });
    await p.poll();
    await p.poll();
    await p.poll();
    expect(store.records).toHaveLength(1);
  });

  it('logs an error at most once per 24 h', async () => {
    let ms = 0;
    const errors: string[] = [];
    const p = new FocusPoller({
      store: fakeStore(),
      now: () => ms,
      query: async () => 'Error: osascript not allowed assistive access (-25211)',
      onError: (detail) => errors.push(detail),
    });
    await p.poll();
    await p.poll();
    expect(errors).toHaveLength(1);
    ms = 25 * 3_600_000;
    await p.poll();
    expect(errors).toHaveLength(2);
  });

  it('describes permission refusals instead of the raw osascript text', () => {
    expect(describeFocusError('Error: 10:20: execution error: osascript is not allowed assistive access. (-25211)')).toContain('Accessibility');
    expect(describeFocusError('Error: 12:30: execution error: Not authorized to send Apple events to System Events. (-1743)')).toContain('Apple-events');
  });

  it('keeps polling after a stop: nothing is recorded once poller.stop() ran', async () => {
    const store = fakeStore();
    const p = new FocusPoller({ store, now: () => 0, query: async () => 'Xcode, a' });
    p.stop();
    await p.poll();
    expect(store.records).toHaveLength(0);
  });
});

describe('startFocusWatch', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('polls nothing and writes nothing when YURI_FOCUS_WATCH=0', async () => {
    vi.stubEnv('YURI_FOCUS_WATCH', '0');
    let queries = 0;
    const records: AwarenessEventInput[] = [];
    startFocusWatch({ record: (e) => records.push(e) }, { query: async () => { queries++; return 'Xcode, a'; }, pollMs: 1 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(queries).toBe(0);
    expect(records).toHaveLength(0);
  });

  it('records the immediate first poll without a synchronous startup block', async () => {
    vi.stubEnv('YURI_FOCUS_WATCH', '');
    const records: AwarenessEventInput[] = [];
    let ms = 1_000;
    const stop = startFocusWatch(
      { record: (e) => records.push(e) },
      { query: async () => 'Xcode, a', pollMs: 10_000, now: () => (ms += 1_000) },
    );
    try {
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(records).toEqual([{ ts: 2_000, kind: 'focus', app: 'Xcode', title: 'a' }]);
    } finally {
      stop();
    }
  });
});

