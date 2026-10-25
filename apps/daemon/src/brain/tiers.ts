// apps/daemon/src/brain/tiers.ts
//
// Which tier (fast / deep / max) a run uses, and which model + reasoning effort
// that tier resolves to for a brain choice. Pure, no model call (CLAUDE.md §6):
// the voice model's optional `depth` wins, else a cheap keyword/length heuristic.

import * as path from 'node:path';
import type { Tier } from './brain';
import type { BrainChoice, BrainId, ReasoningEffort, TierModel } from './brain-choice';

export type Depth = 'quick' | 'deep' | 'max';

/** A quick think is short AND carries none of these. Unsure means deep. */
const DEEP_SIGNALS = [
  'compare', 'analy', 'plan', 'design', 'research', 'debug', 'architect', 'review', 'write',
  'code', 'why', 'pros and cons', 'step by step', 'trade-off', 'tradeoff', 'strategy',
  // Heavy-coding words are never a quick think either.
  'refactor', 'implement', 'migrat', 'rewrite', 'redesign',
];
const QUICK_MAX_CHARS = 160;

/** Word-start match: stems ('migrat') cover their endings, but never the middle of a word ('report'). A signal may end in \\b to demand a whole word. */
const hasSignal = (text: string, signals: string[]): boolean =>
  signals.some((s) => new RegExp(`\\b${s}`).test(text));

/** Heavy-coding signals: a job in one of the user's project folders reaches max on these. */
const HEAVY_CODING_SIGNALS = [
  'implement', 'refactor', 'migrate', 'migration', 'build the feature', 'rewrite', 'port\\b',
  'architecture', 'redesign', 'end-to-end', 'end to end',
];

/** Never 'max': a think reaches max only by an explicit depth. */
export function thinkTier(task: string): 'fast' | 'deep' {
  const t = task.toLowerCase();
  if (task.length > QUICK_MAX_CHARS) return 'deep';
  return hasSignal(t, DEEP_SIGNALS) ? 'deep' : 'fast';
}

function inProject(cwd: string, projectDirs: string[]): boolean {
  const c = path.resolve(cwd);
  return projectDirs.some((d) => {
    const rel = path.relative(path.resolve(d), c);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  });
}

export function jobTier(task: string, cwd: string | undefined, projectDirs: string[]): 'deep' | 'max' {
  if (!cwd || !inProject(cwd, projectDirs)) return 'deep';
  return hasSignal(task.toLowerCase(), HEAVY_CODING_SIGNALS) ? 'max' : 'deep';
}

export function pickTier(i: {
  kind: 'think' | 'summary' | 'job' | 'routine' | 'bootstrap';
  depth?: Depth;
  task: string;
  cwd?: string;
  projectDirs: string[];
  smart: boolean;
}): Tier {
  if (!i.smart) return 'deep';
  const fromDepth = (d: Depth): Tier => (d === 'quick' ? 'fast' : d);
  switch (i.kind) {
    case 'summary': return 'fast';
    case 'bootstrap': return 'deep';
    // Routines may change things; they reach max only when explicitly asked.
    case 'routine': return i.depth === 'max' ? 'max' : 'deep';
    case 'think': return i.depth ? fromDepth(i.depth) : thinkTier(i.task);
    case 'job': return i.depth ? fromDepth(i.depth) : jobTier(i.task, i.cwd, i.projectDirs);
  }
}

/**
 * The model for a tier. A missing fast/max tier runs as deep. An opencode choice with no
 * deep pin runs the brain's own default (empty model). Null only when another brain lacks
 * a deep model. agy has no effort control, so it never carries one.
 */
export function tierModel(
  choice: BrainChoice,
  tier: Tier,
  effortOverride?: ReasoningEffort,
): { tier: Tier; model: TierModel } | null {
  let resolved: Tier = tier;
  let m = choice.tiers[tier];
  if (!m) {
    resolved = 'deep';
    m = choice.tiers.deep;
  }
  if (!m) {
    return choice.agent === 'opencode' ? { tier: 'deep', model: { model: '' } } : null;
  }
  const out: TierModel = { model: m.model };
  const effort = effortOverride ?? m.effort;
  if (effort !== undefined && choice.agent !== 'agy') out.effort = effort;
  return { tier: resolved, model: out };
}

export function describeTier(agent: BrainId, tier: Tier, m: TierModel): string {
  const name = m.model || 'default';
  const effort = m.effort && m.effort !== 'default' ? `, effort ${m.effort}` : '';
  return `${agent}/${name} (${tier}${effort})`;
}
