// apps/daemon/src/harness/skill-matcher.test.ts

import { describe, expect, it } from 'vitest';
import { matchSkills } from './skill-matcher';
import type { Skill } from './skills';

const SAMPLE_SKILLS: Skill[] = [
  {
    name: 'repo-checks',
    version: '1.0.0',
    description: 'Verify builds, typecheck and git status',
    taskClasses: ['code'],
    keywords: ['test', 'build', 'typecheck', 'git', 'diff'],
    content: 'Always run checks.',
    raw: '',
  },
  {
    name: 'safe-investigation',
    version: '1.0.0',
    description: 'Read-only log and code inspection',
    taskClasses: ['research', 'quick'],
    keywords: ['find', 'search', 'grep', 'log', 'why', 'explain'],
    content: 'Inspect without modifying files.',
    raw: '',
  },
  {
    name: 'refactoring-guide',
    version: '1.0.0',
    description: 'Guidelines for safe multi-file refactoring',
    taskClasses: ['code'],
    keywords: ['refactor', 'cleanup', 'modularize', 'rename'],
    content: 'Refactor incrementally.',
    raw: '',
  },
];

describe('matchSkills', () => {
  it('matches code tasks to code skills', () => {
    const matched = matchSkills('Fix the broken test in auth module', 'code', SAMPLE_SKILLS);
    expect(matched.length).toBeGreaterThan(0);
    expect(matched[0]?.name).toBe('repo-checks');
  });

  it('matches research tasks with search keywords to safe-investigation', () => {
    const matched = matchSkills('Find and explain why login fails in the log', 'research', SAMPLE_SKILLS);
    expect(matched.length).toBeGreaterThan(0);
    expect(matched[0]?.name).toBe('safe-investigation');
  });

  it('caps matched skills to maxSkills (default 2)', () => {
    const matched = matchSkills('Refactor code and run tests with git diff', 'code', SAMPLE_SKILLS, 2);
    expect(matched.length).toBeLessThanOrEqual(2);
  });

  it('breaks ties deterministically by alphabetical name', () => {
    const tiedSkills: Skill[] = [
      { name: 'zebra-skill', version: '1.0.0', description: '', taskClasses: ['code'], keywords: [], content: '', raw: '' },
      { name: 'alpha-skill', version: '1.0.0', description: '', taskClasses: ['code'], keywords: [], content: '', raw: '' },
    ];
    const matched = matchSkills('Some code task', 'code', tiedSkills);
    expect(matched[0]?.name).toBe('alpha-skill');
    expect(matched[1]?.name).toBe('zebra-skill');
  });

  it('returns empty list when no skills match or inputs are empty', () => {
    expect(matchSkills('', 'general', SAMPLE_SKILLS)).toEqual([]);
    expect(matchSkills('What is the capital of Peru?', 'quick', [])).toEqual([]);
    expect(matchSkills('Unrelated potato text', 'general', SAMPLE_SKILLS)).toEqual([]);
  });
});
