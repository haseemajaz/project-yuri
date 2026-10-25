// apps/daemon/src/harness/task-classifier.ts
//
// Deterministic task classification for Yuri's harness layer (H3).
// Groups tasks into classes: 'code' | 'research' | 'quick' | 'general'
// Pure, no model calls (CLAUDE.md §6).

export type TaskClass = 'code' | 'research' | 'quick' | 'general';

const EXPLICIT_RESEARCH_SIGNALS = [
  'compare\\b', 'comparison', 'analy', 'research\\b', 'pros and cons', 'trade-off', 'tradeoff',
  'explain\\b', 'why does', 'how does', 'step by step', 'evaluate\\b', 'investigate\\b',
];

const CODE_SIGNALS = [
  'implement\\b', 'refactor\\b', 'migrate\\b', 'migration\\b', 'rewrite\\b', 'debug\\b',
  'fix\\b', 'bug\\b', 'compile\\b', 'typecheck\\b', 'unit test', 'test suite',
  'pull request', 'pr\\b', 'commit\\b', 'git\\b', 'package\\.json', 'cargo\\.toml',
  'typescript', 'javascript', 'python', 'rust', 'c\\+\\+', 'function\\b', 'endpoint\\b',
];

const GENERAL_RESEARCH_SIGNALS = [
  'plan\\b', 'design\\b', 'architect\\b', 'review\\b', 'strategy\\b', 'break down\\b',
];

const QUICK_SIGNALS = [
  'what time', 'what day', 'date today', 'weather', 'convert\\b', 'how many',
  'who is', 'where is', 'meaning of', 'define\\b', 'quick',
];

const matchAny = (text: string, signals: string[]): boolean =>
  signals.some((s) => new RegExp(`\\b${s}`, 'i').test(text));

/**
 * Classifies a task into a task class based on deterministic heuristics.
 */
export function classifyTask(task: string): TaskClass {
  const flat = (task || '').trim().toLowerCase();
  if (!flat) return 'quick';

  // 1. Explicit research/comparison questions come first (even if mentioning code/db)
  if (matchAny(flat, EXPLICIT_RESEARCH_SIGNALS)) {
    return 'research';
  }

  // 2. Actionable code/development work
  if (matchAny(flat, CODE_SIGNALS)) {
    return 'code';
  }

  // 3. General planning / architecture
  if (matchAny(flat, GENERAL_RESEARCH_SIGNALS)) {
    return 'research';
  }

  // 4. Short questions or quick lookup signals
  if (flat.length <= 100 || matchAny(flat, QUICK_SIGNALS)) {
    return 'quick';
  }

  return 'general';
}
