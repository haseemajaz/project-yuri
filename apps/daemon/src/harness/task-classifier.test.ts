// apps/daemon/src/harness/task-classifier.test.ts

import { describe, it, expect } from 'vitest';
import { classifyTask } from './task-classifier';

describe('classifyTask', () => {
  it('classifies coding tasks as code', () => {
    expect(classifyTask('Fix the failing vitest tests in auth')).toBe('code');
    expect(classifyTask('Implement SQLite database migration for user settings')).toBe('code');
    expect(classifyTask('Refactor the brain router to support evidence stats')).toBe('code');
    expect(classifyTask('Debug why pnpm typecheck failed')).toBe('code');
  });

  it('classifies research and architectural tasks as research', () => {
    expect(classifyTask('Compare Postgres and SQLite for local desktop applications')).toBe('research');
    expect(classifyTask('Analyze the trade-offs of microservices vs monolith')).toBe('research');
    expect(classifyTask('Explain how quantum entanglement works step by step')).toBe('research');
  });

  it('classifies short lookups as quick', () => {
    expect(classifyTask('What time is it in Tokyo?')).toBe('quick');
    expect(classifyTask('How many ounces in a pound?')).toBe('quick');
    expect(classifyTask('What is the weather today?')).toBe('quick');
  });

  it('defaults to general for longer unstructured prose without specific keywords', () => {
    const longProse = 'A very long request discussing human behavior, social customs, everyday interactions, and travel experiences around different countries without specific keywords.';
    expect(classifyTask(longProse)).toBe('general');
  });
});
