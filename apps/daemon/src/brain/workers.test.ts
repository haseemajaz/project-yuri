import { describe, expect, it } from 'vitest';
import { namedWorkers } from './workers';

describe('namedWorkers', () => {
  it('finds a request for Claude Code, however it is written', () => {
    for (const t of [
      'use Claude Code (claude subagent) to create a short todo.md there',
      'use claude code to add the tests',
      'have claude-code write the tests',
      'ask ClaudeCode for it',
      'delegate to Claude Code',
      'hand it off to Claude Code',
      'let the Claude Code subagent do it',
      'the Claude Code agent should take the refactor',
      'Think about the layout and use Claude Code (claude subagent) to add a short todo.md there',
    ]) expect(namedWorkers(t), t).toEqual(['claude']);
  });

  it('finds a request for agy / Antigravity', () => {
    expect(namedWorkers('have agy do it')).toEqual(['antigravity']);
    expect(namedWorkers('run it with agy')).toEqual(['antigravity']);
    expect(namedWorkers('get Antigravity to build it')).toEqual(['antigravity']);
    expect(namedWorkers('use AGY, then report')).toEqual(['antigravity']);
  });

  it('finds both, each once, in WORKERS order', () => {
    expect(namedWorkers('use agy for the UI and use Claude Code for the API, then ask Claude Code again')).toEqual(['claude', 'antigravity']);
  });

  it('ignores mentions that are not requests, negated requests and model names', () => {
    for (const t of [
      'build it with the Claude Agent SDK',
      'why does the notch miss my Claude Code sessions',
      'do it yourself, not with Claude Code',
      "don't use Claude Code for this",
      'do it without Claude Code',
      'never ask agy',
      'explain antigravity in sci-fi',
      'use the claude sonnet model',
      'compare claude and gemini',
      'let the claude subagent do it',
      'hand it to a claude agent',
      'Claude Code is great',
      'use the stagy theatre',
      'use agyle',
      '',
    ]) expect(namedWorkers(t), t).toEqual([]);
  });
});
