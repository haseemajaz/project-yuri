// apps/daemon/src/harness/policy.ts
//
// Evidence-based policy and per-run budget for Yuri's harness layer (H3).
// Extends pickTier with historical ledger evidence per (task class × brain × tier).
// Conservative priors, minimum sample size (n >= 5), and per-run budget enforcement.
// Pure, deterministic, zero model calls.

import type { Tier } from '../brain/brain';
import type { BrainId } from '../brain/brain-choice';
import { pickTier, type Depth } from '../brain/tiers';
import { classifyTask, type TaskClass } from './task-classifier';
import type { HarnessBudgetConfig } from '@yuri/shared-types';

export const MIN_POLICY_SAMPLES = 5;

export interface TierStats {
  samples: number;
  successRate: number;
  medianCostUsd?: number;
  p95LatencyMs?: number;
}

export interface AttemptRecord {
  taskSummary: string;
  taskClass?: string;
  agent: string;
  tier?: string;
  status: string;
  outcome?: string;
  costUsd?: number;
  costState?: 'reported' | 'estimated' | 'unavailable';
  durationMs?: number;
}

export interface PolicyInput {
  kind: 'think' | 'summary' | 'job' | 'routine' | 'bootstrap';
  task: string;
  cwd?: string;
  projectDirs: string[];
  smart: boolean;
  depth?: Depth;
  agent: BrainId;
  stats?: Map<string, TierStats>;
  budget?: HarnessBudgetConfig;
}

export interface PolicyDecision {
  tier: Tier;
  policyReason: string;
  taskClass: TaskClass;
}

/** Formats the lookup key for tier statistics. */
export function statsKey(taskClass: TaskClass, agent: string, tier: string): string {
  return `${taskClass}:${agent}:${tier}`;
}

/** Calculates the median of an array of numbers. */
function median(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Calculates the 95th percentile of an array of numbers. */
function percentile95(values: number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
  return sorted[idx];
}

/**
 * Computes aggregated statistics per (task class × agent × tier) from past attempts.
 */
export function computeTierStats(attempts: AttemptRecord[]): Map<string, TierStats> {
  const groups = new Map<string, { total: number; ok: number; costs: number[]; durations: number[] }>();

  for (const a of attempts) {
    if (!a.tier || !a.agent) continue;
    const taskClass = (a.taskClass as TaskClass) || classifyTask(a.taskSummary);
    const key = statsKey(taskClass, a.agent, a.tier);

    let g = groups.get(key);
    if (!g) {
      g = { total: 0, ok: 0, costs: [], durations: [] };
      groups.set(key, g);
    }

    if (a.status === 'cancelled') continue;
    if (a.status === 'failed') {
      g.total++;
    } else if (a.status === 'ok' && (a.outcome === 'verified_success' || a.outcome === 'user_accepted')) {
      g.total++;
      g.ok++;
    } else if (a.status === 'ok' && ['failed', 'corrected', 'user_rejected', 'timed_out'].includes(a.outcome ?? '')) {
      g.total++;
    } else {
      continue;
    }
    if (a.costState === 'reported' && typeof a.costUsd === 'number') g.costs.push(a.costUsd);
    if (typeof a.durationMs === 'number' && a.durationMs > 0) g.durations.push(a.durationMs);
  }

  const result = new Map<string, TierStats>();
  for (const [key, g] of groups.entries()) {
    result.set(key, {
      samples: g.total,
      successRate: g.total > 0 ? g.ok / g.total : 0,
      medianCostUsd: median(g.costs),
      p95LatencyMs: percentile95(g.durations),
    });
  }
  return result;
}

/**
 * Decides the tier and policy reason for a run, combining heuristics with evidence.
 */
export function decideTier(input: PolicyInput): PolicyDecision {
  const taskClass = classifyTask(input.task);

  if (!input.smart) {
    return { tier: 'deep', policyReason: 'smart_tiers_disabled', taskClass };
  }

  // Baseline tier from existing heuristic
  const baseTier = pickTier({
    kind: input.kind,
    task: input.task,
    cwd: input.cwd,
    projectDirs: input.projectDirs,
    smart: true,
    depth: input.depth,
  });

  let chosenTier: Tier = baseTier;
  let reason = 'baseline_heuristic';

  // If historical evidence is available, evaluate conservative adjustments
  if (input.stats && !input.depth) {
    const currentKey = statsKey(taskClass, input.agent, baseTier);
    const currentStats = input.stats.get(currentKey);

    if (!currentStats || currentStats.samples < MIN_POLICY_SAMPLES) {
      reason = `insufficient_samples (n=${currentStats?.samples ?? 0} < ${MIN_POLICY_SAMPLES})`;
    } else {
      // 1. Escalation: fast tier failing frequently on this task class
      if (baseTier === 'fast' && currentStats.successRate < 0.6) {
        chosenTier = 'deep';
        reason = `escalated_due_to_low_success (successRate=${Math.round(currentStats.successRate * 100)}% on fast)`;
      }

      // 2. Step-down: deep tier where fast has proven highly reliable and fast
      if (baseTier === 'deep' && input.kind === 'think') {
        const fastKey = statsKey(taskClass, input.agent, 'fast');
        const fastStats = input.stats.get(fastKey);
        if (
          fastStats &&
          fastStats.samples >= MIN_POLICY_SAMPLES &&
          fastStats.successRate >= 0.9 &&
          (fastStats.p95LatencyMs ?? 0) <= 25_000
        ) {
          chosenTier = 'fast';
          reason = `stepped_down_due_to_high_confidence (successRate=${Math.round(fastStats.successRate * 100)}% on fast)`;
        }
      }
    }
  }

  // 3. Per-run budget evaluation
  const budget = input.budget;
  if (budget) {
    const maxCost =
      input.kind === 'think' && typeof budget.thinkMaxCostUsd === 'number'
        ? budget.thinkMaxCostUsd
        : input.kind === 'job' && typeof budget.jobMaxCostUsd === 'number'
        ? budget.jobMaxCostUsd
        : typeof budget.maxCostUsd === 'number'
        ? budget.maxCostUsd
        : undefined;

    if (maxCost !== undefined && input.stats) {
      const tierKey = statsKey(taskClass, input.agent, chosenTier);
      const tierStats = input.stats.get(tierKey);
      if (!input.depth && tierStats && tierStats.samples >= MIN_POLICY_SAMPLES && typeof tierStats.medianCostUsd === 'number' && tierStats.medianCostUsd > maxCost) {
        if (chosenTier === 'max') {
          chosenTier = 'deep';
          reason = `stepped_down_over_per_run_budget (median cost $${tierStats.medianCostUsd.toFixed(3)} > budget $${maxCost.toFixed(3)})`;
        } else if (chosenTier === 'deep' && input.kind === 'think') {
          chosenTier = 'fast';
          reason = `stepped_down_over_per_run_budget (median cost $${tierStats.medianCostUsd.toFixed(3)} > budget $${maxCost.toFixed(3)})`;
        }
      }
    }
  }

  return {
    tier: chosenTier,
    policyReason: reason,
    taskClass,
  };
}
