// apps/daemon/src/harness/policy.test.ts

import { describe, it, expect } from 'vitest';
import { computeTierStats, decideTier, statsKey, type AttemptRecord, type TierStats } from './policy';

describe('computeTierStats', () => {
  it('computes success rate, median cost, and p95 latency accurately', () => {
    const attempts: AttemptRecord[] = [
      { taskSummary: 'Fix bug A', taskClass: 'code', agent: 'claude', tier: 'deep', status: 'ok', costUsd: 0.01, durationMs: 5000 },
      { taskSummary: 'Fix bug B', taskClass: 'code', agent: 'claude', tier: 'deep', status: 'ok', costUsd: 0.02, durationMs: 6000 },
      { taskSummary: 'Fix bug C', taskClass: 'code', agent: 'claude', tier: 'deep', status: 'failed', costUsd: 0.015, durationMs: 7000 },
      { taskSummary: 'Fix bug D', taskClass: 'code', agent: 'claude', tier: 'deep', status: 'ok', costUsd: 0.03, durationMs: 8000 },
      { taskSummary: 'Fix bug E', taskClass: 'code', agent: 'claude', tier: 'deep', status: 'ok', costUsd: 0.05, durationMs: 12000 },
    ];

    const stats = computeTierStats(attempts);
    const key = statsKey('code', 'claude', 'deep');
    const s = stats.get(key);

    expect(s).toBeDefined();
    expect(s?.samples).toBe(5);
    expect(s?.successRate).toBe(4 / 5); // 0.8
    expect(s?.medianCostUsd).toBe(0.02);
    expect(s?.p95LatencyMs).toBe(12000);
  });
});

describe('decideTier rules (H3)', () => {
  const baseInput = {
    kind: 'think' as const,
    task: 'What time is it in Paris?', // baseline: 'fast'
    projectDirs: [],
    smart: true,
    agent: 'claude' as const,
  };

  it('never moves a choice when sample size is below minimum (n < 5)', () => {
    const stats = new Map<string, TierStats>([
      [statsKey('quick', 'claude', 'fast'), { samples: 3, successRate: 0.1, medianCostUsd: 0.001, p95LatencyMs: 2000 }],
    ]);

    const decision = decideTier({ ...baseInput, stats });
    expect(decision.tier).toBe('fast');
    expect(decision.policyReason).toContain('insufficient_samples');
    expect(decision.policyReason).toContain('n=3 < 5');
  });

  it('produces identical deterministic decision for identical input and stats', () => {
    const stats = new Map<string, TierStats>([
      [statsKey('quick', 'claude', 'fast'), { samples: 10, successRate: 0.95, medianCostUsd: 0.001, p95LatencyMs: 1500 }],
    ]);

    const d1 = decideTier({ ...baseInput, stats });
    const d2 = decideTier({ ...baseInput, stats });

    expect(d1.tier).toBe(d2.tier);
    expect(d1.policyReason).toBe(d2.policyReason);
  });

  it('escalates from fast to deep when fast has low success rate (n >= 5)', () => {
    const stats = new Map<string, TierStats>([
      [statsKey('quick', 'claude', 'fast'), { samples: 8, successRate: 0.35, medianCostUsd: 0.001, p95LatencyMs: 2000 }],
    ]);

    const decision = decideTier({ ...baseInput, stats });
    expect(decision.tier).toBe('deep');
    expect(decision.policyReason).toContain('escalated_due_to_low_success');
    expect(decision.policyReason).toContain('35%');
  });

  it('steps down from deep to fast when fast has high confidence and low latency', () => {
    // Task with comparison signals selects deep in tiers.ts:
    const researchTask = 'Compare the trade-offs between TCP and UDP';
    const stats = new Map<string, TierStats>([
      [statsKey('research', 'claude', 'deep'), { samples: 10, successRate: 0.9, medianCostUsd: 0.03, p95LatencyMs: 8000 }],
      [statsKey('research', 'claude', 'fast'), { samples: 10, successRate: 0.95, medianCostUsd: 0.005, p95LatencyMs: 4000 }],
    ]);

    const decision = decideTier({
      kind: 'think',
      task: researchTask,
      projectDirs: [],
      smart: true,
      agent: 'claude',
      stats,
    });

    expect(decision.tier).toBe('fast');
    expect(decision.policyReason).toContain('stepped_down_due_to_high_confidence');
    expect(decision.policyReason).toContain('95%');
  });

  it('steps down a tier when median cost exceeds per-run budget', () => {
    const stats = new Map<string, TierStats>([
      [statsKey('research', 'claude', 'deep'), { samples: 10, successRate: 1.0, medianCostUsd: 0.08, p95LatencyMs: 5000 }],
    ]);

    // Force deep tier by asking explicitly or by task
    const decision = decideTier({
      kind: 'think',
      task: 'Analyze the system performance',
      projectDirs: [],
      smart: true,
      agent: 'claude',
      stats,
      budget: { maxCostUsd: 0.05 }, // $0.05 max budget, median is $0.08
    });

    expect(decision.tier).toBe('fast');
    expect(decision.policyReason).toContain('stepped_down_over_per_run_budget');
    expect(decision.policyReason).toContain('$0.080 > budget $0.050');
  });

  it('respects explicit depth override over heuristics and stats', () => {
    const stats = new Map<string, TierStats>([
      [statsKey('quick', 'claude', 'fast'), { samples: 20, successRate: 0.1, medianCostUsd: 0.001, p95LatencyMs: 2000 }],
    ]);

    const decision = decideTier({
      ...baseInput,
      depth: 'quick',
      stats,
    });

    expect(decision.tier).toBe('fast');
  });
});
