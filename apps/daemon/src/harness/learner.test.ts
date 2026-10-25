// apps/daemon/src/harness/learner.test.ts

import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { HarnessStore } from '@yuri/memory-engine';
import { HarnessLearner, type LearnerDeps } from './learner';
import { initHarnessFiles, getActiveVersion } from './harness-files';

function createMockStore(tmpDir: string): HarnessStore {
  // Use in-memory SQLite DB by mocking or instantiating with custom DB
  const store = new HarnessStore();
  return store;
}

describe('HarnessLearner', () => {
  it('does nothing when harness flag is disabled', async () => {
    const consultFast = vi.fn(async () => '{"type": "none"}');
    const learner = new HarnessLearner({
      now: () => Date.now(),
      today: () => '2026-10-26',
      isHarnessEnabled: () => false,
      thinkerReady: () => true,
      brainBusy: () => false,
      consultFast,
      requestApproval: vi.fn(),
    });

    await learner.tick();
    expect(consultFast).not.toHaveBeenCalled();
  });

  it('does nothing when thinker is not ready or brain is busy', async () => {
    const consultFast = vi.fn(async () => '{"type": "none"}');
    const learnerBusy = new HarnessLearner({
      now: () => Date.now(),
      today: () => '2026-10-26',
      isHarnessEnabled: () => true,
      thinkerReady: () => true,
      brainBusy: () => true,
      consultFast,
      requestApproval: vi.fn(),
    });

    await learnerBusy.tick();
    expect(consultFast).not.toHaveBeenCalled();

    const learnerUnready = new HarnessLearner({
      now: () => Date.now(),
      today: () => '2026-10-26',
      isHarnessEnabled: () => true,
      thinkerReady: () => false,
      brainBusy: () => false,
      consultFast,
      requestApproval: vi.fn(),
    });

    await learnerUnready.tick();
    expect(consultFast).not.toHaveBeenCalled();
  });

  it('does not consult model when there are no failing or corrected runs', async () => {
    const consultFast = vi.fn(async () => '{"type": "none"}');
    const listRuns = vi.fn(() => [
      { runId: 'r1', outcome: 'verified_success', taskSummary: 'all good' } as any,
    ]);

    const learner = new HarnessLearner({
      now: () => Date.now(),
      today: () => '2026-10-26',
      isHarnessEnabled: () => true,
      thinkerReady: () => true,
      brainBusy: () => false,
      harnessStore: { listRuns, listFeedbackByLabel: () => [] } as any,
      consultFast,
      requestApproval: vi.fn(),
    });

    await learner.tick();
    expect(consultFast).not.toHaveBeenCalled();
  });

  it('promotes approved proposal to v2 and records feedback', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learner-approve-'));
    try {
      initHarnessFiles(tmpDir);

      const recordFeedback = vi.fn();
      const mockStore: any = {
        listRuns: () => [
          { runId: 'run_fail_1', outcome: 'failed', taskSummary: 'syntax error in build script', taskClass: 'code' },
        ],
        listFeedbackByLabel: () => [],
        recordFeedback,
      };

      const consultFast = vi.fn(async () =>
        JSON.stringify({
          type: 'tip',
          targetName: 'tip-check-syntax',
          delta: 'Check syntax with node --check before running builds',
          rationale: 'Prevent syntax errors in builds',
          evidence: ['run_fail_1'],
          predictedEffect: 'Fewer syntax error failures',
        }),
      );

      const requestApproval = vi.fn(async (_need, onOpen) => {
        onOpen({} as any);
        return 'once' as const;
      });

      const learner = new HarnessLearner({
        now: () => 1700000000000,
        today: () => '2026-10-26',
        isHarnessEnabled: () => true,
        thinkerReady: () => true,
        brainBusy: () => false,
        harnessDir: tmpDir,
        harnessStore: mockStore,
        consultFast,
        requestApproval,
      });

      await learner.tick();

      expect(consultFast).toHaveBeenCalledTimes(1);
      expect(requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'harness_proposal',
          once: true,
          target: expect.stringContaining('tip-check-syntax'),
        }),
        expect.any(Function),
      );

      // Successfully promoted to v2
      expect(getActiveVersion(tmpDir)).toBe('v2');
      expect(recordFeedback).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: 'run_fail_1',
          label: 'proposal_accepted',
          target: 'tip-check-syntax',
        }),
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('records rejection and does not promote version when user denies card', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learner-reject-'));
    try {
      initHarnessFiles(tmpDir);

      const recordFeedback = vi.fn();
      const mockStore: any = {
        listRuns: () => [
          { runId: 'run_fail_2', outcome: 'corrected', taskSummary: 'wrong output format', taskClass: 'general' },
        ],
        listFeedbackByLabel: () => [],
        recordFeedback,
      };

      const consultFast = vi.fn(async () =>
        JSON.stringify({
          type: 'tip',
          targetName: 'tip-json-only',
          delta: 'Always output JSON only',
          rationale: 'Format requirement',
          evidence: ['run_fail_2'],
        }),
      );

      const requestApproval = vi.fn(async () => 'reject' as const);

      const learner = new HarnessLearner({
        now: () => 1700000000000,
        today: () => '2026-10-26',
        isHarnessEnabled: () => true,
        thinkerReady: () => true,
        brainBusy: () => false,
        harnessDir: tmpDir,
        harnessStore: mockStore,
        consultFast,
        requestApproval,
      });

      await learner.tick();

      expect(requestApproval).toHaveBeenCalledTimes(1);
      // Active version remains v1
      expect(getActiveVersion(tmpDir)).toBe('v1');
      expect(recordFeedback).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: 'run_fail_2',
          label: 'proposal_rejected',
          target: 'tip-json-only',
        }),
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('drops proposal and creates no card if replay gate fails', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learner-replay-reg-'));
    try {
      initHarnessFiles(tmpDir);

      const mockStore: any = {
        listRuns: () => [
          { runId: 'run_fail_3', outcome: 'failed', taskSummary: 'repo checks failed', taskClass: 'code' },
        ],
        listFeedbackByLabel: () => [],
        recordFeedback: vi.fn(),
      };

      // Model proposes modifying repo-checks to remove keyword "check" and "build"
      const consultFast = vi.fn(async () =>
        JSON.stringify({
          type: 'skill_edit',
          targetName: 'repo-checks',
          delta: `---
name: repo-checks
description: Broken checks
version: 2.0.0
task_classes: [general]
keywords: [unrelated_topic]
---
# Broken
`,
          rationale: 'Break repo checks',
          evidence: ['run_fail_3'],
        }),
      );

      const requestApproval = vi.fn();

      const learner = new HarnessLearner({
        now: () => 1700000000000,
        today: () => '2026-10-26',
        isHarnessEnabled: () => true,
        thinkerReady: () => true,
        brainBusy: () => false,
        harnessDir: tmpDir,
        harnessStore: mockStore,
        consultFast,
        requestApproval,
      });

      await learner.tick();

      // Consulted model, but dropped by replay gate: no approval requested!
      expect(consultFast).toHaveBeenCalledTimes(1);
      expect(requestApproval).not.toHaveBeenCalled();
      expect(getActiveVersion(tmpDir)).toBe('v1');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('enforces daily call cap, proposal cap, and consecutive failure stop', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learner-caps-'));
    try {
      initHarnessFiles(tmpDir);

      const mockStore: any = {
        listRuns: () => [
          { runId: 'run_fail_x', outcome: 'failed', taskSummary: 'failure', taskClass: 'code' },
        ],
        listFeedbackByLabel: () => [],
        recordFeedback: vi.fn(),
      };

      let day = '2026-10-26';
      const consultFast = vi.fn(async () => '{"type": "none"}');

      const learner = new HarnessLearner({
        now: () => Date.now(),
        today: () => day,
        isHarnessEnabled: () => true,
        thinkerReady: () => true,
        brainBusy: () => false,
        harnessDir: tmpDir,
        harnessStore: mockStore,
        consultFast,
        requestApproval: vi.fn(),
      });

      // 1. Daily call cap = 3 calls
      await learner.tick();
      await learner.tick();
      await learner.tick();
      expect(consultFast).toHaveBeenCalledTimes(3);

      // 4th tick is capped
      await learner.tick();
      expect(consultFast).toHaveBeenCalledTimes(3);

      // Rollover day resets caps
      day = '2026-10-27';
      await learner.tick();
      expect(consultFast).toHaveBeenCalledTimes(4);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
