// apps/daemon/src/harness/harness-state.test.ts

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { openDb, HarnessStore } from '@yuri/memory-engine';
import { initHarnessFiles, setActiveVersion, listVersions } from './harness-files';
import { buildHarnessStateUI } from './harness-state';

describe('harness state builder', () => {
  it('lists versions sorted newest first', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-state-list-'));
    try {
      initHarnessFiles(tmpDir);
      expect(listVersions(tmpDir)).toEqual(['v1']);

      // Add v2 and v3
      fs.mkdirSync(path.join(tmpDir, 'v2'));
      fs.mkdirSync(path.join(tmpDir, 'v3'));

      expect(listVersions(tmpDir)).toEqual(['v3', 'v2', 'v1']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('builds full UI state snapshot from filesystem and store', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-state-build-'));
    try {
      initHarnessFiles(tmpDir);

      const db = openDb(':memory:');
      const store = new HarnessStore(db);

      store.startRun({
        runId: 'run_state_1',
        kind: 'job',
        origin: 'user',
        taskSummary: 'run build and tests',
        taskClass: 'code',
        skills: 'repo-checks@1.0.0',
        createdAt: 1700000000000,
      });

      store.recordAttempt({
        attemptId: 'att_state_1',
        runId: 'run_state_1',
        agent: 'claude',
        model: 'sonnet',
        startedAt: 1700000000000,
        status: 'running',
        costUsd: 0.012,
        costState: 'reported',
      });

      store.finishRun('run_state_1', 'verified_success', 'verifier_passed', 'completed', 1700000005000);

      const state = buildHarnessStateUI({
        enabled: true,
        harnessDir: tmpDir,
        harnessStore: store,
      });

      expect(state.enabled).toBe(true);
      expect(state.version).toBe('v1');
      expect(state.versions).toContain('v1');
      expect(state.bundle.skills.map((s) => s.name)).toContain('repo-checks');
      expect(state.bundle.skills.map((s) => s.name)).toContain('safe-investigation');
      expect(state.bundle.agentsMd).toContain('Yuri Agent Work Rules');
      expect(state.evals.length).toBeGreaterThanOrEqual(4);

      expect(state.runs).toHaveLength(1);
      const r = state.runs[0];
      expect(r.runId).toBe('run_state_1');
      expect(r.outcome).toBe('verified_success');
      expect(r.outcomeSource).toBe('verifier_passed');
      expect(r.taskClass).toBe('code');
      expect(r.durationMs).toBe(5000);
      expect(r.costUsd).toBe(0.012);
      expect(r.costState).toBe('reported');
      expect(r.attempts).toHaveLength(1);
      expect(r.attempts[0].agent).toBe('claude');
      expect(r.attempts[0].costUsd).toBe(0.012);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('keeps run cost null when no attempt reported a cost', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-state-cost-'));
    try {
      initHarnessFiles(tmpDir);
      const store = new HarnessStore(openDb(':memory:'));
      store.startRun({ ...baseRunForCost, runId: 'run_no_cost' });
      store.recordAttempt({ attemptId: 'att_no_cost', runId: 'run_no_cost', agent: 'agy', startedAt: 10, status: 'running' });
      store.finishAttempt('att_no_cost', 'ok', { endedAt: 20, costState: 'unavailable' });
      store.finishRun('run_no_cost', 'unknown', 'unverified');
      const state = buildHarnessStateUI({ enabled: true, harnessDir: tmpDir, harnessStore: store });
      expect(state.runs[0]?.costUsd).toBeNull();
      expect(state.runs[0]?.costState).toBe('unavailable');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

const baseRunForCost = {
  kind: 'think' as const,
  origin: 'test',
  taskSummary: 'unknown cost',
};
