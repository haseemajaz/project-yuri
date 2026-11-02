import { describe, it, expect } from 'vitest';
import { FocusDedupe } from './focus-dedupe';

describe('FocusDedupe', () => {
  it('records an app switch', () => {
    const d = new FocusDedupe();
    expect(d.next({ app: 'Xcode', title: 'a', ts: 1 }).record).toBe(true);
    expect(d.next({ app: 'Slack', title: 'x', ts: 2 }).record).toBe(true);
  });
  it('ignores scrolling: same app, minor title change inside cooldown window', () => {
    const d = new FocusDedupe();
    d.next({ app: 'Xcode', title: 'main.swift', ts: 1 });
    const r = d.next({ app: 'Xcode', title: 'main.swift — line 42', ts: 10_001 });
    expect(r.record).toBe(false);
  });
  it('records a real title change after the title-cooldown (120 s)', () => {
    const d = new FocusDedupe();
    d.next({ app: 'Xcode', title: 'main.swift', ts: 1 });
    const r = d.next({ app: 'Xcode', title: 'server.ts', ts: 130_001 });
    expect(r.record).toBe(true);
  });
  it('never records the same sample twice (10 s poll cadence)', () => {
    const d = new FocusDedupe();
    d.next({ app: 'Xcode', title: 'a', ts: 1 });
    expect(d.next({ app: 'Xcode', title: 'a', ts: 2 }).record).toBe(false);
  });
});
