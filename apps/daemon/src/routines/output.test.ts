import { describe, it, expect } from 'vitest';
import { SUMMARY_MAX, appendAutoApproved, buildRunPrompt, clampSummary, parseRunOutput } from './output';

const IST = 'Asia/Kolkata';
const base = {
  name: 'Inbox check', instruction: 'Check my inbox for anything urgent.', allowChanges: false,
  scheduledFor: Date.parse('2026-10-19T09:00:00+05:30'), late: false, now: Date.parse('2026-10-19T09:00:05+05:30'), tz: IST,
};

describe('parseRunOutput', () => {
  it('parses SUMMARY and DETAILS sections', () => {
    const out = parseRunOutput('SUMMARY: Two mails need you.\nDETAILS:\n- Invoice from Acme, due Friday\n- Reply to Priya');
    expect(out.summary).toBe('Two mails need you.');
    expect(out.detailsMd.startsWith('- Invoice from')).toBe(true);
  });
  it('accepts bold markers', () => {
    const out = parseRunOutput('**SUMMARY:** All quiet today.\n\n**DETAILS:**\nNothing new.');
    expect(out).toEqual({ summary: 'All quiet today.', detailsMd: 'Nothing new.' });
  });
  it('accepts markdown headings ## Summary / ## Details', () => {
    const out = parseRunOutput('## Summary\nThree PRs wait on you.\n\n## Details\n| PR | State |\n|---|---|');
    expect(out).toEqual({ summary: 'Three PRs wait on you.', detailsMd: '| PR | State |\n|---|---|' });
  });
  it('falls back to the first two sentences with markdown stripped', () => {
    const text = '**Hi.** You have 3 PRs. One is failing. More…';
    const out = parseRunOutput(text);
    expect(out.summary).toBe('Hi. You have 3 PRs.');
    expect(out.detailsMd).toBe(text);
  });
  it('strips links and code from the summary', () => {
    expect(parseRunOutput('SUMMARY: See [PR 12](https://x.y/12) and `main`.\nDETAILS:\nx').summary).toBe('See PR 12 and main.');
  });
  it("keeps a '#' that is not a heading marker", () => {
    expect(parseRunOutput('SUMMARY: PR #12 is failing.\nDETAILS:\nx').summary).toBe('PR #12 is failing.');
    expect(parseRunOutput('# Hi there. PR #12 is failing. More.').summary).toBe('Hi there. PR #12 is failing.');
  });
  it('clamps the summary to 400 chars at a word boundary', () => {
    const long = Array.from({ length: 120 }, (_, i) => `word${i}`).join(' ');
    const out = parseRunOutput(`SUMMARY: ${long}\nDETAILS:\nx`);
    expect(out.summary.length).toBeLessThanOrEqual(SUMMARY_MAX);
    expect(out.summary.endsWith('…')).toBe(true);
    const lastWord = out.summary.slice(0, -1).split(' ').pop();
    expect(long.split(' ')).toContain(lastWord); // cut between words, never inside one
  });
  it('empty text gives empty summary and details', () => {
    expect(parseRunOutput('')).toEqual({ summary: '', detailsMd: '' });
    expect(parseRunOutput('   \n ')).toEqual({ summary: '', detailsMd: '' });
  });
});

describe('clampSummary', () => {
  it('collapses whitespace and leaves short text alone', () => {
    expect(clampSummary('  a \n b  ')).toBe('a b');
  });
  it('cuts at a word boundary and appends an ellipsis', () => {
    expect(clampSummary('alpha beta gamma', 12)).toBe('alpha beta…');
  });
});

describe('buildRunPrompt', () => {
  it('prompt for a read-only routine forbids changes', () => {
    const p = buildRunPrompt(base);
    expect(p).toContain('Do not send, post or change anything');
    expect(p).not.toContain('Not done');
    expect(p).toContain('Check my inbox for anything urgent.');
    expect(p).toContain('Inbox check');
    expect(p).toContain('SUMMARY:');
    expect(p).toContain('DETAILS:');
    expect(p).toContain('Monday 19 Oct 2026');
  });
  it('allow-mode prompt carries the grant', () => {
    const p = buildRunPrompt({ ...base, allowChanges: true, grant: 'rg_abc' });
    expect(p).toContain('"yuri_grant": "rg_abc"');
    // Direct connected tools with strict schemas may drop an unknown key: writes go through
    // use_connected_tool with the grant inside its `arguments`.
    expect(p).toMatch(/make every change through use_connected_tool/i);
    expect(p).toContain('inside its "arguments"');
    expect(p).toContain('Changes made');
    expect(p).toContain('do not retry');
    expect(p).toContain('Not done');
    expect(p).not.toContain('Do not send, post or change anything');
  });
  it('allow mode without a grant is a programming error', () => {
    expect(() => buildRunPrompt({ ...base, allowChanges: true })).toThrow();
  });
  it('read-only prompt never contains a grant', () => {
    expect(buildRunPrompt({ ...base, grant: 'rg_abc' })).not.toContain('yuri_grant');
    expect(buildRunPrompt({ ...base, grant: 'rg_abc' })).not.toContain('rg_abc');
  });
  it('late prompt names the due time', () => {
    const p = buildRunPrompt({
      ...base, scheduledFor: Date.parse('2026-10-19T16:00:00+05:30'), now: Date.parse('2026-10-19T18:20:00+05:30'), late: true,
    });
    expect(p).toContain('due at 16:00');
    expect(p).toContain('say so in the summary');
  });
  it('an on-time prompt does not mention lateness', () => {
    expect(buildRunPrompt(base)).not.toContain('runs late');
  });
});

describe('appendAutoApproved', () => {
  it('keeps the details as they are when nothing was approved', () => {
    expect(appendAutoApproved('## Found\n- x', [])).toBe('## Found\n- x');
  });
  it('caps a long list with a count of the rest', () => {
    const out = appendAutoApproved('', Array.from({ length: 32 }, (_, i) => `edit ${i}`));
    expect(out.startsWith('## Changes Yuri approved automatically\n- edit 0\n')).toBe(true);
    expect(out).toContain('- edit 29');
    expect(out).not.toContain('- edit 30');
    expect(out.endsWith('- …and 2 more')).toBe(true);
  });
});
