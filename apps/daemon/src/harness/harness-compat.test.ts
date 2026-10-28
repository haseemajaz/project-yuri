// apps/daemon/src/harness/harness-compat.test.ts
//
// Compatibility tests for Phase H1:
// 1. With ai.harness absent or false: prompts and consult returns are byte-for-byte identical to today (R6).
// 2. With ai.harness enabled: structured brief format, typed status, briefBytes, and context deduplication.

import { describe, expect, it, vi } from 'vitest';
import { BrainRouter, type ConsultResult } from '../brain/brain-router';
import type { Brain, BrainStatus, ThinkRequest } from '../brain/brain';
import { isHarnessEnabled } from './harness-flag';
import { buildBrief } from './brief';

const READY_STATUS: BrainStatus = { state: 'ready', binary: '/mock/bin', agent: 'opencode' };

function createMockBrain(id: 'opencode' | 'claude' | 'agy' = 'opencode', replyText = 'Test answer'): { brain: Brain; lastPrompt: () => string } {
  let capturedPrompt = '';
  const brain: Brain = {
    id,
    capabilities: {
      toolFreeRuns: true,
      approvals: 'cards',
      yuriTools: true,
      chooseSessionId: true,
      reportsCost: false,
      persistsAlways: false,
      enforcedReadonly: true,
      auditedEdits: false,
    },
    status: { ...READY_STATUS, agent: id },
    setOnStatusChange: () => {},
    warm: async () => {},
    shutdown: async () => {},
    attemptThink: async (req: ThinkRequest) => {
      capturedPrompt = req.prompt;
      return { text: replyText, sessions: ['ses_mock_1'] };
    },
    summarise: async () => 'mock summary',
    runJob: async () => replyText,
    takeUsage: () => null,
    reopenUsage: () => {},
    onSpend: null,
    onPermission: null,
    onPermissionResolved: null,
    listPermissions: () => [],
    replyPermission: async () => ({ ok: true }),
    ownsPermission: () => false,
    ownsForm: () => false,
    ownsSession: () => false,
    onForm: null,
    onFormResolved: null,
    listForms: () => [],
    replyForm: async () => true,
    sessionInfo: async () => null,
    sessionKind: async () => undefined,
    sessionWorkers: async () => [],
    digestSession: async () => null,
    openInTerminalCommand: async () => null,
    listModels: async () => null,
  };
  return { brain, lastPrompt: () => capturedPrompt };
}

describe('isHarnessEnabled', () => {
  it('returns false when harness is absent, undefined, null, or false', () => {
    expect(isHarnessEnabled(undefined)).toBe(false);
    expect(isHarnessEnabled({})).toBe(false);
    expect(isHarnessEnabled({ harness: undefined })).toBe(false);
    expect(isHarnessEnabled({ harness: false })).toBe(false);
    expect(isHarnessEnabled({ harness: null as any })).toBe(false);
  });

  it('returns true when harness is true or object with enabled true', () => {
    expect(isHarnessEnabled({ harness: true })).toBe(true);
    expect(isHarnessEnabled({ harness: { enabled: true } })).toBe(true);
    expect(isHarnessEnabled({ harness: {} })).toBe(true);
    expect(isHarnessEnabled({ harness: { enabled: false } })).toBe(false);
  });
});

describe('BrainRouter compatibility when ai.harness is ABSENT (today\'s behavior)', () => {
  it('generates the exact byte-for-byte prompt string as today when context is present', async () => {
    const { brain: mockBrain, lastPrompt } = createMockBrain('opencode', 'Original response text.');
    const router = new BrainRouter({ activity: { record: () => {} } as any, projectDirs: () => [] });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'opencode', tiers: { deep: { model: 'default' } } }],
      smartTiers: false,
      harness: false,
    });

    const task = 'Explain quantum computing in one sentence.';
    const context = 'User is a computer science undergraduate student.';

    const answer = await router.consult(task, context);

    // Expected exact today string:
    const expectedLegacyPrompt = `${context}\n\n---\n\nUser request: ${task}\n\nAnswer directly and concisely. If this needs multi-step work, do the reasoning and give the final answer/result.`;

    expect(lastPrompt()).toBe(expectedLegacyPrompt);
    expect(answer).toBe('Original response text.');
  });

  it('generates task verbatim when context is empty', async () => {
    const { brain: mockBrain, lastPrompt } = createMockBrain('opencode', 'Direct answer.');
    const router = new BrainRouter({ activity: { record: () => {} } as any, projectDirs: () => [] });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'opencode', tiers: { deep: { model: 'default' } } }],
      smartTiers: false,
      harness: false,
    });

    const task = 'What is the capital of France?';
    await router.consult(task, '');

    expect(lastPrompt()).toBe(task);
  });
});

describe('BrainRouter when ai.harness is ENABLED', () => {
  it('generates structured brief, returns typed result with parsed spoken reply', async () => {
    const replyFromModel = `SPOKEN: Quantum computing uses superposition and entanglement to solve certain problems exponentially faster.
DETAILS:
Here is the detailed explanation:
1. Qubits can exist in superposition.
2. Entanglement enables correlated computation.`;

    const { brain: mockBrain, lastPrompt } = createMockBrain('claude', replyFromModel);
    const router = new BrainRouter({ activity: { record: () => {} } as any, projectDirs: () => [] });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'claude', tiers: { deep: { model: 'sonnet' } } }],
      smartTiers: false,
      harness: true,
    });

    const task = 'Explain quantum computing in one sentence.';
    const context = 'User is a computer science undergraduate student.';

    const res: ConsultResult = await router.consultResult(task, context);

    expect(res.status).toBe('ok');
    expect(res.spoken).toBe('Quantum computing uses superposition and entanglement to solve certain problems exponentially faster.');
    expect(res.text).toBe(replyFromModel);
    expect(res.briefBytes).toBeGreaterThan(0);
    expect(res.runId).toMatch(/^bt_/);

    const promptSent = lastPrompt();
    expect(promptSent).toContain('# Goal\n\n' + task);
    expect(promptSent).toContain('# Context\n\n' + context);
    expect(promptSent).toContain('# Reply');
  });

  it('deduplicates context for opencode: prompt carries brief while standing context rides plugin hook', async () => {
    const { brain: mockBrain, lastPrompt } = createMockBrain('opencode', 'SPOKEN: Paris.\nDETAILS: Capital of France.');
    const router = new BrainRouter({ activity: { record: () => {} } as any, projectDirs: () => [] });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'opencode', tiers: { deep: { model: 'default' } } }],
      smartTiers: false,
      harness: true,
    });

    const task = 'What is the capital of France?';
    const standingContext = 'Heavy standing memory dump: user likes French history and Paris architecture.';

    await router.consultResult(task, standingContext);

    const promptSent = lastPrompt();
    // For opencode, the prompt carries the brief structure without duplicating standing context:
    expect(promptSent).toContain('# Goal\n\n' + task);
    expect(promptSent).not.toContain(standingContext);
  });
});

describe('BrainRouter with HarnessStore (H2 durable ledger)', () => {
  it('records runs and attempts in HarnessStore when harness is enabled', async () => {
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const db = openDb(':memory:');
    const store = new HarnessStore(db);

    const { brain: mockBrain } = createMockBrain('claude', 'SPOKEN: Done.\nDETAILS: All clear.');
    const router = new BrainRouter({
      activity: { record: () => {} } as any,
      projectDirs: () => [],
      harnessStore: store,
    });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'claude', tiers: { deep: { model: 'sonnet' } } }],
      smartTiers: false,
      harness: true,
    });

    const res = await router.consultResult('What is the weather?');
    expect(res.status).toBe('ok');

    const run = store.getRun(res.runId);
    expect(run).toBeDefined();
    expect(run?.kind).toBe('think');
    expect(run?.status).toBe('completed');
    expect(run?.outcome).toBe('unknown');
    expect(run?.outcomeSource).toBe('completed_unverified');

    const attempts = store.listAttempts(res.runId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.agent).toBe('claude');
    expect(attempts[0]?.status).toBe('ok');
    expect(attempts[0]?.costState).toBe('unavailable');
  });

  it('does NOT record in HarnessStore when harness is disabled', async () => {
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const db = openDb(':memory:');
    const store = new HarnessStore(db);

    const { brain: mockBrain } = createMockBrain('opencode', 'Original answer.');
    const router = new BrainRouter({
      activity: { record: () => {} } as any,
      projectDirs: () => [],
      harnessStore: store,
    });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'opencode', tiers: { deep: { model: 'default' } } }],
      smartTiers: false,
      harness: false,
    });

    const res = await router.consultResult('Calculate 2+2');
    expect(res.status).toBe('ok');

    const run = store.getRun(res.runId);
    expect(run).toBeUndefined();
    expect(store.listRuns()).toHaveLength(0);
  });

  it('records multiple attempts under the same runId when fallback occurs', async () => {
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const db = openDb(':memory:');
    const store = new HarnessStore(db);

    // Failing OpenCode
    const failingOpencode: Brain = {
      ...createMockBrain('opencode').brain,
      attemptThink: async () => {
        const { BrainUnavailable } = await import('../brain/brain');
        throw new BrainUnavailable('provider error');
      },
    };

    // Succeeding Claude
    const succeedingClaude = createMockBrain('claude', 'SPOKEN: Success after fallback.\nDETAILS: Recovered.').brain;

    const router = new BrainRouter({
      activity: { record: () => {} } as any,
      projectDirs: () => [],
      harnessStore: store,
    });
    router.register(failingOpencode);
    router.register(succeedingClaude);
    router.configure({
      choices: [
        { agent: 'opencode', tiers: { deep: { model: 'default' } } },
        { agent: 'claude', tiers: { deep: { model: 'sonnet' } } },
      ],
      smartTiers: false,
      harness: true,
    });

    const res = await router.consultResult('Explain entropy.');
    expect(res.status).toBe('ok');

    const run = store.getRun(res.runId);
    expect(run).toBeDefined();
    expect(run?.status).toBe('completed');

    const attempts = store.listAttempts(res.runId);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.agent).toBe('opencode');
    expect(attempts[0]?.status).toBe('failed');
    expect(attempts[1]?.agent).toBe('claude');
    expect(attempts[1]?.status).toBe('ok');
  });

  it('files a fast failure and deep answer under their actual attempt tiers', async () => {
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const store = new HarnessStore(openDb(':memory:'));
    const brain = createMockBrain('claude').brain;
    let calls = 0;
    brain.attemptThink = async () => ({ text: ++calls === 1 ? '' : 'Deep answer', sessions: [] });
    brain.takeUsage = () => calls === 1
      ? { costUsd: 0.1, tokensIn: 1000, tokensOut: 100, tokensCache: 0 }
      : { costUsd: 0.03, tokensIn: 500, tokensOut: 60, tokensCache: 0 };
    const router = new BrainRouter({ activity: { record: () => {} } as any, projectDirs: () => [], harnessStore: store });
    router.register(brain);
    router.configure({
      choices: [{ agent: 'claude', tiers: { fast: { model: 'haiku' }, deep: { model: 'sonnet' } } }],
      smartTiers: true,
      harness: true,
    });
    const result = await router.consultResult('What time is it in Paris?');
    const attempts = store.listAttempts(result.runId);
    expect(attempts.map((attempt) => [attempt.tier, attempt.status])).toEqual([['fast', 'failed'], ['deep', 'ok']]);
    expect(attempts.map((attempt) => [attempt.tokensIn, attempt.tokensOut, attempt.costUsd, attempt.costState])).toEqual([
      [1000, 100, 0.1, 'reported'],
      [500, 60, 0.03, 'reported'],
    ]);
  });
});

describe('BrainRouter with Phase H3 policy and budget', () => {
  it('records taskClass and policyReason in harness_runs', async () => {
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const db = openDb(':memory:');
    const store = new HarnessStore(db);

    const { brain: mockBrain } = createMockBrain('claude', 'SPOKEN: Done.\nDETAILS: Fixed.');
    const router = new BrainRouter({
      activity: { record: () => {} } as any,
      projectDirs: () => [],
      harnessStore: store,
    });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'claude', tiers: { deep: { model: 'sonnet' }, fast: { model: 'haiku' } } }],
      smartTiers: true,
      harness: true,
    });

    const res = await router.consultResult('Fix bug in auth middleware function');
    expect(res.status).toBe('ok');

    const run = store.getRun(res.runId);
    expect(run).toBeDefined();
    expect(run?.taskClass).toBe('code');
    expect(run?.policyReason).toBeDefined();
  });

  it('escalates from fast to deep tier when past success rate is below 60%', async () => {
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const db = openDb(':memory:');
    const store = new HarnessStore(db);

    // Seed 10 attempts for task_class 'quick' on agent 'claude' tier 'fast' with high failure rate
    for (let i = 0; i < 10; i++) {
      const runId = `seed_run_${i}`;
      const attId = `att_seed_${i}`;
      store.startRun({
        runId,
        kind: 'think',
        origin: 'think',
        taskSummary: 'Quick question',
        taskClass: 'quick',
        tier: 'fast',
      });
      store.recordAttempt({
        attemptId: attId,
        runId,
        agent: 'claude',
        model: 'haiku',
        startedAt: Date.now() - 10000,
        status: 'running',
      });
      store.finishAttempt(attId, i < 3 ? 'ok' : 'failed', {
        endedAt: Date.now() - 8000,
        costUsd: 0.001,
        costState: 'reported',
      });
      store.finishRun(runId, i < 3 ? 'user_accepted' : 'failed', 'test', i < 3 ? 'completed' : 'failed');
    }

    let capturedTier: string | undefined;
    const { brain: mockBrain } = createMockBrain('claude', 'SPOKEN: Answer.\nDETAILS: Quick answer.');
    const router = new BrainRouter({
      activity: { record: () => {} } as any,
      projectDirs: () => [],
      harnessStore: store,
    });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'claude', tiers: { deep: { model: 'sonnet' }, fast: { model: 'haiku' } } }],
      smartTiers: true,
      harness: true,
    });

    // "What is the capital of Peru?" normally picks 'fast' when smartTiers is enabled
    const res = await router.consultResult('What is the capital of Peru?');
    expect(res.status).toBe('ok');

    const run = store.getRun(res.runId);
    expect(run?.taskClass).toBe('quick');
    expect(run?.tier).toBe('deep');
    expect(run?.policyReason).toContain('escalated_due_to_low_success');
  });

  it('steps down tier when tier median cost exceeds per-run budget', async () => {
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const db = openDb(':memory:');
    const store = new HarnessStore(db);

    // Seed attempts where 'deep' tier costs $0.05
    for (let i = 0; i < 6; i++) {
      const runId = `seed_deep_${i}`;
      const attId = `att_deep_${i}`;
      store.startRun({
        runId,
        kind: 'think',
        origin: 'think',
        taskSummary: 'Code task',
        taskClass: 'code',
        tier: 'deep',
      });
      store.recordAttempt({
        attemptId: attId,
        runId,
        agent: 'claude',
        model: 'sonnet',
        startedAt: Date.now() - 5000,
        status: 'running',
      });
      store.finishAttempt(attId, 'ok', {
        endedAt: Date.now() - 2000,
        costUsd: 0.05,
        costState: 'reported',
      });
      store.finishRun(runId, 'user_accepted', 'test', 'completed');
    }

    const { brain: mockBrain } = createMockBrain('claude', 'SPOKEN: Done.\nDETAILS: Fixed.');
    const router = new BrainRouter({
      activity: { record: () => {} } as any,
      projectDirs: () => [],
      harnessStore: store,
    });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'claude', tiers: { deep: { model: 'sonnet' }, fast: { model: 'haiku' } } }],
      smartTiers: true,
      harness: true,
      budget: { maxCostUsd: 0.02 }, // Cap is $0.02, while deep median is $0.05
    });

    const res = await router.consultResult('Refactor the database connection logic');
    expect(res.status).toBe('ok');

    const run = store.getRun(res.runId);
    expect(run?.taskClass).toBe('code');
    expect(run?.tier).toBe('fast');
    expect(run?.policyReason).toContain('stepped_down_over_per_run_budget');
  });

  it('clamps think timeoutMs when budget timeoutMs is set', async () => {
    let capturedTimeout: number | undefined;
    const mockBrain: Brain = {
      ...createMockBrain('opencode').brain,
      attemptThink: async (req) => {
        capturedTimeout = req.timeoutMs;
        return { text: 'SPOKEN: Quick\nDETAILS: Done', sessions: ['s1'] };
      },
    };
    const router = new BrainRouter({
      activity: { record: () => {} } as any,
      projectDirs: () => [],
    });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'opencode', tiers: { deep: { model: 'default' } } }],
      smartTiers: false,
      harness: true,
      budget: { timeoutMs: 15_000 },
    });

    await router.consultResult('Calculate PI', '', { timeoutMs: 90_000 });
    expect(capturedTimeout).toBeLessThanOrEqual(15_000);
  });
});

describe('BrainRouter job verification (Phase H4)', () => {
  it('promotes outcome to verified_success when job check passes', async () => {
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const db = openDb(':memory:');
    const store = new HarnessStore(db);

    const { brain: mockBrain } = createMockBrain('opencode', 'Finished task.');
    const router = new BrainRouter({
      activity: { record: () => {} } as any,
      projectDirs: () => [],
      harnessStore: store,
    });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'opencode', tiers: { deep: { model: 'default' } } }],
      smartTiers: false,
      harness: true,
    });

    // Use a file that exists in cwd (package.json)
    const result = await router.runJob('Build the package', process.cwd(), {
      check: 'file_exists: package.json',
      jobId: 'job_verify_1',
    });
    expect(result).toBe('Finished task.');

    const runs = store.listRuns();
    expect(runs).toHaveLength(1);
    const run = runs[0];
    expect(run?.status).toBe('completed');
    expect(run?.outcome).toBe('verified_success');
    expect(run?.outcomeSource).toBe('verifier_passed');

    const feedback = store.listFeedback(run!.runId);
    expect(feedback).toHaveLength(1);
    expect(feedback[0]?.label).toBe('verified_success');
    expect(feedback[0]?.source).toBe('verifier');
    expect(feedback[0]?.confidence).toBe(1.0);
  });

  it('keeps the job result but marks the run failed (verifier_failed) when its check fails', async () => {
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const db = openDb(':memory:');
    const store = new HarnessStore(db);

    const { brain: mockBrain } = createMockBrain('opencode', 'Claimed done.');
    const router = new BrainRouter({
      activity: { record: () => {} } as any,
      projectDirs: () => [],
      harnessStore: store,
    });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'opencode', tiers: { deep: { model: 'default' } } }],
      smartTiers: false,
      harness: true,
    });

    // Check for a file that does not exist
    const out = await router.runJob('Build the package', process.cwd(), {
      check: 'file_exists: nonexistent_file_for_test.xyz',
      jobId: 'job_verify_2',
    });
    expect(out).toMatch(/Check "file_exists: nonexistent_file_for_test.xyz" failed/);

    const runs = store.listRuns();
    expect(runs).toHaveLength(1);
    const run = runs[0];
    expect(run?.status).toBe('completed');
    expect(run?.outcome).toBe('failed');
    expect(run?.outcomeSource).toBe('verifier_failed');

    const feedback = store.listFeedback(run!.runId);
    expect(feedback).toHaveLength(1);
    expect(feedback[0]?.label).toBe('failed');
    expect(feedback[0]?.source).toBe('verifier');
    expect(feedback[0]?.confidence).toBe(0.0);
  });

  it('records unknown (completed_unverified) when no check is specified', async () => {
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const db = openDb(':memory:');
    const store = new HarnessStore(db);

    const { brain: mockBrain } = createMockBrain('opencode', 'Completed work.');
    const router = new BrainRouter({
      activity: { record: () => {} } as any,
      projectDirs: () => [],
      harnessStore: store,
    });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'opencode', tiers: { deep: { model: 'default' } } }],
      smartTiers: false,
      harness: true,
    });

    // No check specified
    const result = await router.runJob('Write documentation', process.cwd(), {
      jobId: 'job_verify_3',
    });
    expect(result).toBe('Completed work.');

    const runs = store.listRuns();
    expect(runs).toHaveLength(1);
    const run = runs[0];
    expect(run?.status).toBe('completed');
    expect(run?.outcome).toBe('unknown');
    expect(run?.outcomeSource).toBe('completed_unverified');

    // Gate: An agent's confident claim without a passing check is never verified_success
    expect(run?.outcome).not.toBe('verified_success');
    expect(store.listFeedback(run!.runId)).toHaveLength(0);
  });

  it('remains unverified when check matches a prohibited command', async () => {
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const db = openDb(':memory:');
    const store = new HarnessStore(db);

    const { brain: mockBrain } = createMockBrain('opencode', 'Done.');
    const router = new BrainRouter({
      activity: { record: () => {} } as any,
      projectDirs: () => [],
      harnessStore: store,
    });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'opencode', tiers: { deep: { model: 'default' } } }],
      smartTiers: false,
      harness: true,
    });

    // Command denied by safety policy
    const result = await router.runJob('Clean files', process.cwd(), {
      check: 'rm -rf /',
      jobId: 'job_verify_4',
    });
    expect(result).toBe('Done.');

    const runs = store.listRuns();
    expect(runs).toHaveLength(1);
    const run = runs[0];
    expect(run?.status).toBe('completed');
    expect(run?.outcome).toBe('unknown');
    expect(run?.outcome).not.toBe('verified_success');

    const feedback = store.listFeedback(run!.runId);
    expect(feedback).toHaveLength(1);
    expect(feedback[0]?.label).toBe('unverified');
    expect(feedback[0]?.source).toBe('verifier');
  });

  it('never re-runs a job whose check failed (its edits may already be on disk)', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const os = await import('node:os');
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const db = openDb(':memory:');
    const store = new HarnessStore(db);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-escalate-'));
    const targetFile = path.join(tmpDir, 'output.txt');

    let runCount = 0;
    const mockBrain: Brain = {
      ...createMockBrain('claude').brain,
      runJob: async () => {
        runCount++;
        if (runCount === 2) {
          // Second run (on deep tier) creates the file
          fs.writeFileSync(targetFile, 'created on deep attempt');
        }
        return 'Attempt done';
      },
    };

    const router = new BrainRouter({
      activity: { record: () => {} } as any,
      projectDirs: () => [],
      harnessStore: store,
    });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'claude', tiers: { fast: { model: 'haiku' }, deep: { model: 'sonnet' } } }],
      smartTiers: true,
      harness: true,
    });

    const result = await router.runJob('Quick fix task', tmpDir, {
      depth: 'quick', // forces first tier to be 'fast'
      check: `file_exists: ${targetFile}`,
      jobId: 'job_escalate_1',
    });
    expect(result).toMatch(/^Attempt done\n\nCheck ".*" failed/);
    expect(runCount).toBe(1);

    const runs = store.listRuns();
    expect(runs).toHaveLength(1);
    const run = runs[0];
    expect(run?.status).toBe('completed');
    expect(run?.outcome).toBe('failed');
    expect(run?.outcomeSource).toBe('verifier_failed');
    const attempts = store.listAttempts(run!.runId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.model).toBe('haiku');
  });
});

describe('Harness files and skills delivery (Phase H5)', () => {
  it('matches applicable skills and injects them into the brief # Skills & Guidance section', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const os = await import('node:os');
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const db = openDb(':memory:');
    const store = new HarnessStore(db);

    const tmpHarnessDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-h5-test-'));
    const { initHarnessFiles } = await import('./harness-files');
    initHarnessFiles(tmpHarnessDir);

    const { brain: mockBrain, lastPrompt } = createMockBrain('claude', 'SPOKEN: Done.\nDETAILS: Checked repo.');
    const router = new BrainRouter({
      activity: { record: () => {} } as any,
      projectDirs: () => [],
      harnessStore: store,
      harnessDir: tmpHarnessDir,
    });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'claude', tiers: { deep: { model: 'sonnet' } } }],
      smartTiers: false,
      harness: true,
    });

    const res = await router.consultResult('Run build and check git diff');
    expect(res.status).toBe('ok');

    // Prompt delivered to Claude includes # Skills & Guidance with repo-checks skill
    const prompt = lastPrompt();
    expect(prompt).toContain('# Skills & Guidance');
    expect(prompt).toContain('repo-checks@1.0.0');

    // Harness run ledger records skills
    const run = store.getRun(res.runId);
    expect(run?.skills).toBeDefined();
    expect(run?.skills).toContain('repo-checks@1.0.0');

    fs.rmSync(tmpHarnessDir, { recursive: true, force: true });
  });

  it('records skills on jobs when harness is enabled', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const os = await import('node:os');
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const db = openDb(':memory:');
    const store = new HarnessStore(db);

    const tmpHarnessDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-h5-job-'));
    const { initHarnessFiles } = await import('./harness-files');
    initHarnessFiles(tmpHarnessDir);

    let capturedJobPrompt = '';
    const mockBrain: Brain = {
      ...createMockBrain('opencode').brain,
      runJob: async (prompt) => {
        capturedJobPrompt = prompt;
        return 'Job output';
      },
    };

    const router = new BrainRouter({
      activity: { record: () => {} } as any,
      projectDirs: () => [],
      harnessStore: store,
      harnessDir: tmpHarnessDir,
    });
    router.register(mockBrain);
    router.configure({
      choices: [{ agent: 'opencode', tiers: { deep: { model: 'default' } } }],
      smartTiers: false,
      harness: true,
    });

    await router.runJob('Investigate and find root cause in log files', process.cwd(), {
      jobId: 'job_h5_1',
    });

    expect(capturedJobPrompt).toContain('# Skills & Guidance');
    expect(capturedJobPrompt).toContain('safe-investigation@1.0.0');

    const runs = store.listRuns();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.skills).toContain('safe-investigation@1.0.0');

    fs.rmSync(tmpHarnessDir, { recursive: true, force: true });
  });

  it('Phase H6: offline learner runs at idle, generates deliberate-yes card, and promotes on approval', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const os = await import('node:os');
    const { openDb, HarnessStore } = await import('@yuri/memory-engine');
    const { HarnessLearner } = await import('./learner');
    const { initHarnessFiles, getActiveVersion } = await import('./harness-files');

    const db = openDb(':memory:');
    const store = new HarnessStore(db);

    const tmpHarnessDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-h6-compat-'));
    initHarnessFiles(tmpHarnessDir);

    // Seed a failing run
    store.startRun({
      runId: 'run_fail_compat_1',
      kind: 'think',
      origin: 'user',
      taskSummary: 'test failed with missing dependency',
      taskClass: 'code',
      createdAt: Date.now() - 5000,
    });
    store.finishRun('run_fail_compat_1', 'failed', 'verifier_failed', 'failed');

    const consultFast = vi.fn(async () =>
      JSON.stringify({
        type: 'tip',
        targetName: 'tip-deps-check',
        delta: 'Run pnpm install before running tests',
        rationale: 'Avoid missing dependency errors in tests',
        evidence: ['run_fail_compat_1'],
      }),
    );

    let approvalCardKind = '';
    let approvalOnce = false;
    const requestApproval = vi.fn(async (need, onOpen?: (req: any) => void) => {
      approvalCardKind = need.kind;
      approvalOnce = !!need.once;
      // The card was shown (a window is open): the learner only counts a shown card's answer.
      onOpen?.({ id: 'yuri-test' });
      return 'once' as const;
    });

    const learner = new HarnessLearner({
      now: () => Date.now(),
      today: () => '2026-10-26',
      isHarnessEnabled: () => true,
      thinkerReady: () => true,
      brainBusy: () => false,
      harnessDir: tmpHarnessDir,
      harnessStore: store,
      consultFast,
      requestApproval,
    });

    await learner.tick();

    expect(consultFast).toHaveBeenCalledTimes(1);
    expect(approvalCardKind).toBe('harness_proposal');
    expect(approvalOnce).toBe(true);
    expect(getActiveVersion(tmpHarnessDir)).toBe('v2');

    const feedback = store.listFeedback('run_fail_compat_1');
    expect(feedback.some((f) => f.label === 'proposal_accepted')).toBe(true);

    fs.rmSync(tmpHarnessDir, { recursive: true, force: true });
  });
});
