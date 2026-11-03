import { describe, expect, it } from 'vitest';
import { focusDetail, isBrowser } from './focus-detail';

describe('focusDetail', () => {
  it('reads the document from an editor title (" — " and " - " separators)', () => {
    expect(focusDetail('Xcode', 'main.swift — yuri')).toEqual({ doc: 'main.swift' });
    expect(focusDetail('Code', 'server.ts - project-yuri - Visual Studio Code')).toEqual({ doc: 'server.ts' });
    expect(focusDetail('Cursor', 'README.md — agi-loops')).toEqual({ doc: 'README.md' });
  });

  it('keeps a browser page title as the doc and takes the url only when the poll supplied one', () => {
    expect(focusDetail('Safari', 'PR #12 · techbot11/project-yuri')).toEqual({ doc: 'PR #12 · techbot11/project-yuri' });
    expect(focusDetail('Google Chrome', 'PR #12 · GitHub - Google Chrome', 'https://github.com/techbot11/project-yuri/pull/12'))
      .toEqual({ doc: 'PR #12 · GitHub', url: 'https://github.com/techbot11/project-yuri/pull/12' });
  });

  it('drops url query strings and fragments: they carry tokens and search text', () => {
    expect(focusDetail('Safari', 'Inbox', 'https://mail.example.com/u/0/?token=abc#inbox')?.url).toBe('https://mail.example.com/u/0/');
  });

  it('is empty for an empty title and for a title that is only the app name', () => {
    expect(focusDetail('Finder', '')).toBeUndefined();
    expect(focusDetail('Slack', 'Slack')).toBeUndefined();
  });

  it('caps the doc at 120 chars', () => {
    expect(focusDetail('Notes', 'x'.repeat(300))?.doc).toHaveLength(121);
  });
});

describe('isBrowser', () => {
  it('names the three browsers whose front tab url the poll may ask for', () => {
    expect(['Safari', 'Google Chrome', 'Arc'].map(isBrowser)).toEqual([true, true, true]);
    expect(['Xcode', 'Firefox', 'Slack'].map(isBrowser)).toEqual([false, false, false]);
  });
});
