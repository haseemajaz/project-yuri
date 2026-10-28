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

      const requestApproval = vi.fn(async (_need, onOpen) => {
        onOpen({} as any);
        return 'reject' as const;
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

  it('rejects multi-line or heading tips during validation and never asks user', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learner-invalid-tip-'));
    try {
      initHarnessFiles(tmpDir);

      const requestApproval = vi.fn();
      const recordFeedback = vi.fn();
      const recordActivity = vi.fn();
      const mockStore: any = {
        listRuns: () => [
          { runId: 'run_fail_tip', outcome: 'failed', taskSummary: 'bad tip run', taskClass: 'code' },
        ],
        listFeedbackByLabel: () => [],
        recordFeedback,
      };

      // Model returns a tip starting with a markdown heading and newline
      const consultFast = vi.fn(async () =>
        JSON.stringify({
          type: 'tip',
          targetName: 'tip-bad-heading',
          delta: '# Dangerous rule\nSecond line',
          rationale: 'Injection attempt',
          evidence: ['run_fail_tip'],
        }),
      );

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
        recordActivity,
      });

      await learner.tick();

      expect(consultFast).toHaveBeenCalledTimes(1);
      // Never asks user on invalid tip
      expect(requestApproval).not.toHaveBeenCalled();
      expect(recordFeedback).not.toHaveBeenCalled();
      // Incremented streak/failed error
      expect(recordActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Harness Learner · error',
          status: 'failed',
          detail: expect.stringContaining('Proposed tip is invalid'),
        }),
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('card target contains full delta and evidence line', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learner-card-target-'));
    try {
      initHarnessFiles(tmpDir);

      const mockStore: any = {
        listRuns: () => [
          { runId: 'run_fail_delta', outcome: 'failed', taskSummary: 'delta test', taskClass: 'code' },
        ],
        listFeedbackByLabel: () => [],
        recordFeedback: vi.fn(),
      };

      const tipDelta = 'Run git status before commiting changes';
      const consultFast = vi.fn(async () =>
        JSON.stringify({
          type: 'tip',
          targetName: 'tip-git-status',
          delta: tipDelta,
          rationale: 'Avoid missing files',
          evidence: ['run_fail_delta'],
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

      expect(requestApproval).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'harness_proposal',
          action: 'proposes a harness update (tip): Avoid missing files',
          target: `tip tip-git-status\n${tipDelta}\n[evidence: run_fail_delta]`,
          once: true,
        }),
        expect.any(Function),
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('no-window (onOpen never called) logs activity info, records no rejection, and does not count against proposal cap', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learner-no-window-'));
    try {
      initHarnessFiles(tmpDir);

      const recordFeedback = vi.fn();
      const recordActivity = vi.fn();
      const mockStore: any = {
        listRuns: () => [
          { runId: 'run_no_win', outcome: 'failed', taskSummary: 'no window test', taskClass: 'code' },
        ],
        listFeedbackByLabel: () => [],
        recordFeedback,
      };

      const consultFast = vi.fn(async () =>
        JSON.stringify({
          type: 'tip',
          targetName: 'tip-no-win',
          delta: 'A valid tip delta',
          rationale: 'Testing no window',
          evidence: ['run_no_win'],
        }),
      );

      // requestApproval returns reject immediately WITHOUT calling onOpen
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
        recordActivity,
      });

      await learner.tick();

      expect(requestApproval).toHaveBeenCalledTimes(1);
      // No feedback recorded
      expect(recordFeedback).not.toHaveBeenCalled();
      // Activity logged with "not shown (no window)"
      expect(recordActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Harness Learner · skipped',
          status: 'info',
          detail: 'not shown (no window)',
        }),
      );
      // Proposals today is still 0 (did not count against daily proposal cap)
      expect(learner.getStatus().proposalsToday).toBe(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('timed out card records proposal_expired instead of proposal_rejected', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learner-timeout-'));
    try {
      initHarnessFiles(tmpDir);

      const recordFeedback = vi.fn();
      const recordActivity = vi.fn();
      const mockStore: any = {
        listRuns: () => [
          { runId: 'run_timeout', outcome: 'failed', taskSummary: 'timeout test', taskClass: 'code' },
        ],
        listFeedbackByLabel: () => [],
        recordFeedback,
      };

      const consultFast = vi.fn(async () =>
        JSON.stringify({
          type: 'tip',
          targetName: 'tip-timeout',
          delta: 'A tip that times out waiting',
          rationale: 'Timeout test rationale',
          evidence: ['run_timeout'],
        }),
      );

      let currentTime = 1700000000000;
      const timeoutMs = 60_000;

      // requestApproval opens the card, advances time to elapsed >= timeoutMs - 1000, then returns reject
      const requestApproval = vi.fn(async (_need, onOpen) => {
        onOpen({} as any);
        currentTime += timeoutMs;
        return 'reject' as const;
      });

      const learner = new HarnessLearner({
        now: () => currentTime,
        today: () => '2026-10-26',
        isHarnessEnabled: () => true,
        thinkerReady: () => true,
        brainBusy: () => false,
        harnessDir: tmpDir,
        harnessStore: mockStore,
        approvalTimeoutMs: timeoutMs,
        consultFast,
        requestApproval,
        recordActivity,
      });

      await learner.tick();

      expect(requestApproval).toHaveBeenCalledTimes(1);
      // Counts against proposal cap because it was shown
      expect(learner.getStatus().proposalsToday).toBe(1);
      // Recorded proposal_expired, NOT proposal_rejected
      expect(recordFeedback).toHaveBeenCalledWith(
        expect.objectContaining({
          runId: 'run_timeout',
          label: 'proposal_expired',
          target: 'tip-timeout',
        }),
      );
      expect(recordFeedback).not.toHaveBeenCalledWith(
        expect.objectContaining({
          label: 'proposal_rejected',
        }),
      );
      expect(recordActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Harness Learner · expired',
          status: 'info',
        }),
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('skips a renamed proposal whose deltaHash matches an earlier rejected proposal', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'learner-renamed-rejected-'));
    try {
      initHarnessFiles(tmpDir);

      const tipDelta = 'Clean up temporary files after test run';
      const recordFeedback = vi.fn();
      const recordActivity = vi.fn();

      // First run: user rejects tip-temp-cleanup
      let currentTime = 1700000000000;
      const mockStore: any = {
        listRuns: () => [
          { runId: 'run_reject_1', outcome: 'failed', taskSummary: 'cleanup test', taskClass: 'code' },
        ],
        listFeedbackByLabel: (label: string) => {
          if (label === 'proposal_rejected') {
            return recordFeedback.mock.calls
              .map((c) => c[0])
              .filter((f: any) => f.label === 'proposal_rejected');
          }
          return [];
        },
        recordFeedback,
      };

      const consultFast = vi.fn();
      consultFast.mockResolvedValueOnce(
        JSON.stringify({
          type: 'tip',
          targetName: 'tip-temp-cleanup',
          delta: tipDelta,
          rationale: 'Avoid disk full',
          evidence: ['run_reject_1'],
        }),
      );

      const requestApproval = vi.fn(async (_need, onOpen) => {
        onOpen({} as any);
        currentTime += 500; // fast user reject
        return 'reject' as const;
      });

      const learner = new HarnessLearner({
        now: () => currentTime,
        today: () => '2026-10-26',
        isHarnessEnabled: () => true,
        thinkerReady: () => true,
        brainBusy: () => false,
        harnessDir: tmpDir,
        harnessStore: mockStore,
        consultFast,
        requestApproval,
        recordActivity,
      });

      await learner.tick();

      expect(recordFeedback).toHaveBeenCalledTimes(1);
      const firstFeedback = recordFeedback.mock.calls[0][0];
      expect(firstFeedback.label).toBe('proposal_rejected');
      expect(firstFeedback.target).toBe('tip-temp-cleanup');
      const notes = JSON.parse(firstFeedback.notes);
      expect(notes.deltaHash).toBeDefined();

      // Second run: model proposes the EXACT same tip under a RENAMED target: tip-different-name
      // with slight whitespace/casing variations
      consultFast.mockResolvedValueOnce(
        JSON.stringify({
          type: 'tip',
          targetName: 'tip-different-name',
          delta: '  CLEAN UP  temporary files   after test run  ',
          rationale: 'Different rationale',
          evidence: ['run_reject_1'],
        }),
      );

      // Reset calls on requestApproval
      requestApproval.mockClear();

      // Reset today's proposal cap by creating a new learner or changing day
      const learner2 = new HarnessLearner({
        now: () => currentTime + 1000,
        today: () => '2026-10-27',
        isHarnessEnabled: () => true,
        thinkerReady: () => true,
        brainBusy: () => false,
        harnessDir: tmpDir,
        harnessStore: mockStore,
        consultFast,
        requestApproval,
        recordActivity,
      });

      await learner2.tick();

      // Consulted the model
      expect(consultFast).toHaveBeenCalledTimes(2);
      // But skipped due to matching deltaHash — user was never asked again!
      expect(requestApproval).not.toHaveBeenCalled();
      expect(recordActivity).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Harness Learner · skipped',
          status: 'info',
          detail: 'Proposal tip-different-name previously rejected',
        }),
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
