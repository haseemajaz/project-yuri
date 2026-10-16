import { describe, it, expect } from 'vitest';
import { buildAgentBrief, composeAgentPrompt } from './agent-brief';

const input = {
  name: 'App', facts: ['Stack: TypeScript', 'Package manager: pnpm'], rules: ['never push to main'],
  conventions: ['use vitest'], gotchas: ['vite cache needs --force'],
  relevant: [{ title: 'Auth flow', path: 'projects/app/topics/auth-flow.md', excerpt: 'tokens in keychain' }],
  recentLog: ['2026-10-15 · claude · completed — add login'],
};

describe('buildAgentBrief', () => {
  it('includes every section under the stale-warning header', () => {
    const b = buildAgentBrief(input);
    expect(b.startsWith("## Project context (from Yuri's memory of App — may be stale; the code wins)")).toBe(true);
    for (const s of ['Package manager: pnpm', 'never push to main', 'use vitest', 'vite cache', 'Auth flow (projects/app/topics/auth-flow.md): tokens in keychain', 'add login']) expect(b).toContain(s);
  });
  it('omits empty sections and respects the budget, keeping rules before recent work', () => {
    const b = buildAgentBrief({ ...input, gotchas: [], recentLog: Array.from({ length: 200 }, (_, i) => `entry ${i} ${'x'.repeat(50)}`) }, 800);
    expect(b.length).toBeLessThanOrEqual(800);
    expect(b).not.toContain('Gotchas');
    expect(b).toContain('never push to main');
  });
});

describe('composeAgentPrompt', () => {
  it('prepends the brief and labels the task, or passes the task through', () => {
    expect(composeAgentPrompt('do x')).toBe('do x');
    expect(composeAgentPrompt('do x', 'BRIEF')).toBe('BRIEF\n\n## Your task\ndo x');
  });
});
