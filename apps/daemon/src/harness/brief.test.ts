// apps/daemon/src/harness/brief.test.ts

import { describe, expect, it } from 'vitest';
import { buildBrief, clampContextBytes, clampSpoken, parseSpokenReply, CONTEXT_BYTE_BUDGET } from './brief';

describe('buildBrief', () => {
  it('builds a structured brief for a think task with readonly rules', () => {
    const brief = buildBrief({
      kind: 'think',
      task: 'Compare Postgres vs SQLite for local memory storage.',
      workspace: undefined,
      profile: 'readonly',
      context: 'User prefers embedded databases for local desktop apps.',
    });

    expect(brief).toContain('# Goal\n\nCompare Postgres vs SQLite for local memory storage.');
    expect(brief).toContain('# Workspace\n\nNeutral workspace: in-memory reasoning; do not write files.');
    expect(brief).toContain('# Context\n\nUser prefers embedded databases for local desktop apps.');
    expect(brief).toContain('# Rules\n\nRead-only run: do not create, modify, or delete any files or directories.');
    expect(brief).toContain('# Done when\n\nYou have answered the user\'s question directly with clear reasoning and evidence.');
    expect(brief).not.toContain('# Check');
    expect(brief).toContain('# Reasoning');
    expect(brief).toContain('GATHER');
    expect(brief).toContain('# Reply');
    expect(brief).toContain('SPOKEN:');
    expect(brief).toContain('cite a file path, line number, or command output');
    expect(brief).toContain('# Unknown\n\nIf any required information, context, or file is missing or uncertain, state the gap clearly under a heading or in DETAILS. Never invent facts, file paths, functions, or answers.');
  });

  it('builds a brief for a job including Check section and workspace path', () => {
    const brief = buildBrief({
      kind: 'job',
      task: 'Fix the typo in README.md',
      workspace: '/Users/test/Projects/demo',
      profile: 'default',
      check: 'pnpm test',
    });

    expect(brief).toContain('# Workspace\n\n/Users/test/Projects/demo');
    expect(brief).toContain('# Rules\n\nDefault permissions: inspect files and plan freely.');
    expect(brief).toContain('# Done when\n\nThe requested build, refactoring, or code changes are fully implemented.');
    expect(brief).toContain('# Check\n\npnpm test');
  });

  it('builds a brief for a routine-allow routine', () => {
    const brief = buildBrief({
      kind: 'routine',
      task: 'Summarize calendar and draft morning note',
      profile: 'routine-allow',
    });

    expect(brief).toContain('# Rules\n\nRoutine-allow run: file edits and connector writes within the routine\'s scope proceed automatically.');
    expect(brief).toContain('# Done when\n\nAll information requested by the routine is gathered and reported.');
  });

  it('includes skills when provided', () => {
    const brief = buildBrief({
      kind: 'think',
      task: 'Analyze latency',
      skills: ['Use timeline graphs', 'Avoid premature optimization'],
    });

    expect(brief).toContain('# Skills & Guidance\n\n- Use timeline graphs\n- Avoid premature optimization');
  });

  it('fast tier omits reasoning section and uses compact reply contract', () => {
    const brief = buildBrief({
      kind: 'think',
      task: 'What is 15% of 240?',
      tier: 'fast',
    });
    expect(brief).not.toContain('# Reasoning');
    expect(brief).toContain('Omit DETAILS if the answer is trivial');
    expect(brief).not.toContain('cite a file path');
  });

  it('deep tier includes reasoning scratchpad and citation requirements', () => {
    const brief = buildBrief({
      kind: 'think',
      task: 'Compare auth strategies',
      tier: 'deep',
    });
    expect(brief).toContain('# Reasoning');
    expect(brief).toContain('GATHER');
    expect(brief).toContain('ANALYZE');
    expect(brief).toContain('CONCLUDE');
    expect(brief).not.toContain('ALTERNATIVES');
    expect(brief).toContain('cite a file path, line number, or command output');
    expect(brief).toContain('[assumption]');
  });

  it('max tier includes alternatives and depth instruction', () => {
    const brief = buildBrief({
      kind: 'think',
      task: 'Design the auth architecture',
      tier: 'max',
    });
    expect(brief).toContain('# Reasoning');
    expect(brief).toContain('ALTERNATIVES');
    expect(brief).toContain('# Depth');
    expect(brief).toContain('## Alternatives considered');
  });

  it('defaults to deep tier when tier is not specified', () => {
    const brief = buildBrief({
      kind: 'think',
      task: 'Analyze something',
    });
    expect(brief).toContain('# Reasoning');
    expect(brief).toContain('GATHER');
    expect(brief).not.toContain('ALTERNATIVES');
  });
});

describe('clampContextBytes', () => {
  it('returns empty string for empty input', () => {
    expect(clampContextBytes('')).toBe('');
    expect(clampContextBytes('   ')).toBe('');
  });

  it('returns full string if under budget', () => {
    const text = 'Short context info';
    expect(clampContextBytes(text)).toBe(text);
  });

  it('truncates gracefully and adds notice if over budget', () => {
    const large = 'A'.repeat(5000);
    const clamped = clampContextBytes(large, 1000);
    expect(Buffer.byteLength(clamped, 'utf8')).toBeLessThanOrEqual(1000);
    expect(clamped).toContain('[...context truncated to stay within byte budget...]');
  });
});

describe('parseSpokenReply', () => {
  it('parses standard SPOKEN: and DETAILS: format', () => {
    const text = `SPOKEN: SQLite is best for local storage because it requires no external server.
DETAILS:
Here is the detailed comparison:
- **SQLite**: single file, zero configuration, low latency.
- **Postgres**: client-server, high concurrency, requires daemon.`;

    const res = parseSpokenReply(text);
    expect(res.spoken).toBe('SQLite is best for local storage because it requires no external server.');
    expect(res.details).toContain('Here is the detailed comparison:');
  });

  it('parses SUMMARY: and DETAILS: format from routines', () => {
    const text = `SUMMARY: You have three meetings scheduled today starting at 10 AM.
DETAILS:
1. Standup at 10:00 AM
2. Product review at 2:00 PM
3. 1:1 with Alex at 4:30 PM`;

    const res = parseSpokenReply(text);
    expect(res.spoken).toBe('You have three meetings scheduled today starting at 10 AM.');
    expect(res.details).toContain('1. Standup at 10:00 AM');
  });

  it('parses markdown headings like ## Spoken and ## Details', () => {
    const text = `## Spoken
The tests passed cleanly with 100% coverage.

## Details
All 48 test suites executed successfully.`;

    const res = parseSpokenReply(text);
    expect(res.spoken).toBe('The tests passed cleanly with 100% coverage.');
    expect(res.details).toContain('All 48 test suites executed successfully.');
  });

  it('strips markdown characters from the spoken reply', () => {
    const text = `SPOKEN: The **cache** at \`/tmp/cache\` was [cleared](http://link) *successfully*.
DETAILS:
More details here.`;

    const res = parseSpokenReply(text);
    expect(res.spoken).toBe('The cache at /tmp/cache was cleared successfully.');
  });

  it('falls back to the first 2 sentences when no markers exist', () => {
    const text = 'First sentence here. Second sentence follows. Third sentence should be in details only.';
    const res = parseSpokenReply(text);
    expect(res.spoken).toBe('First sentence here. Second sentence follows.');
    expect(res.details).toBe(text);
  });

  it('handles empty input gracefully', () => {
    const res = parseSpokenReply('');
    expect(res.spoken).toBe('No answer was provided.');
  });

  it('clamps spoken text to 400 characters max', () => {
    const longSpoken = 'Word '.repeat(100);
    const res = parseSpokenReply(`SPOKEN: ${longSpoken}\nDETAILS: full`);
    expect(res.spoken.length).toBeLessThanOrEqual(400);
    expect(res.spoken.endsWith('…')).toBe(true);
  });
});
