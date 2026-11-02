import { describe, it, expect } from 'vitest';
import { parseFocusOutput } from './focus-watcher';

describe('parseFocusOutput', () => {
  it('splits on the FIRST comma only: a window title may contain commas', () => {
    expect(parseFocusOutput('Finder, All My Files, yuri 2.1.0 — README.md')).toEqual({ app: 'Finder', title: 'All My Files, yuri 2.1.0 — README.md' });
  });
  it('trims and de-quotes both parts', () => {
    expect(parseFocusOutput('  Xcode , "main.swift — yuri" ')).toEqual({ app: 'Xcode', title: 'main.swift — yuri' });
  });
  it('records an only-app sample with an empty title when the window is missing', () => {
    expect(parseFocusOutput('Dashboard, missing value')).toEqual({ app: 'Dashboard', title: '' });
  });
  it('returns null on an unparseable answer (fail-open)', () => {
    expect(parseFocusOutput('Error: osascript is not allowed assistive access. (-1719)')).toBeNull();
    expect(parseFocusOutput('')).toBeNull();
  });
});
