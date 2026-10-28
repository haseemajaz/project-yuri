// packages/memory-engine/src/harness-store.test.ts

import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { openDb, type DB } from './db';
import { HarnessStore, type HarnessRunInput, type HarnessAttempt } from './harness-store';

describe('HarnessStore', () => {
  let db: DB;
  let store: HarnessStore;

  beforeEach(() => {
    db = openDb(':memory:');
    store = new HarnessStore(db);
  });

  const baseRun: HarnessRunInput = {
    runId: 'task_001',
    kind: 'think',
    origin: 'voice:think',
    taskSummary: 'What is the date today?',
    workspace: '/tmp/test',
    profile: 'readonly',
    tier: 'deep',
    policyReason: 'default_policy',
    briefBytes: 256,
  };

  it('starts a run and reads it back', () => {
    store.startRun(baseRun);
    const run = store.getRun('task_001');
    expect(run).toBeDefined();
    expect(run?.runId).toBe('task_001');
    expect(run?.kind).toBe('think');
    expect(run?.status).toBe('running');
    expect(run?.outcome).toBeUndefined();
    expect(run?.briefBytes).toBe(256);
  });

  it('adds attempt tier to a pre-existing ledger table during migration', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-migration-'));
    const file = path.join(dir, 'old.db');
    const oldDb = new Database(file);
    oldDb.exec(`CREATE TABLE harness_attempts (
      attempt_id TEXT PRIMARY KEY, run_id TEXT NOT NULL, agent TEXT NOT NULL, model TEXT, effort TEXT,
      external_session TEXT, started_at INTEGER NOT NULL, ended_at INTEGER, status TEXT NOT NULL,
      error_type TEXT, fallback_reason TEXT, cost_usd REAL, cost_state TEXT, tokens_in INTEGER, tokens_out INTEGER
    )`);
    oldDb.close();
    const migrated = openDb(file);
    try {
      const columns = migrated.prepare('PRAGMA table_info(harness_attempts)').all() as Array<{ name: string }>;
      expect(columns.some((column) => column.name === 'tier')).toBe(true);
    } finally {
      migrated.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('stores the tier on each attempt and returns it with run outcome', () => {
    store.startRun(baseRun);
    store.recordAttempt({ attemptId: 'att_tier', runId: 'task_001', agent: 'claude', tier: 'fast', startedAt: 1000, status: 'running' });
    store.finishAttempt('att_tier', 'failed', { endedAt: 1500 });
    store.finishRun('task_001', 'user_accepted', 'verified');
    expect(store.getRecentAttempts()).toMatchObject([{ tier: 'fast', outcome: 'user_accepted' }]);
  });

  it('finishes a run with an honest outcome', () => {
    store.startRun(baseRun);
    store.finishRun('task_001', 'user_accepted', 'user_utterance');
    const run = store.getRun('task_001');
    expect(run?.status).toBe('completed');
    expect(run?.outcome).toBe('user_accepted');
    expect(run?.outcomeSource).toBe('user_utterance');
    expect(run?.finishedAt).toBeTypeOf('number');
  });

  it('chains multiple attempts under a single run on fallback', () => {
    store.startRun(baseRun);

    // Attempt 1: OpenCode fails
    const a1: HarnessAttempt = {
      attemptId: 'att_01',
      runId: 'task_001',
      agent: 'opencode',
      model: 'default',
      startedAt: 1000,
      status: 'running',
    };
    store.recordAttempt(a1);
    store.finishAttempt('att_01', 'failed', {
      endedAt: 2000,
      errorType: 'model_overloaded',
      fallbackReason: 'quota_exhausted',
    });

    // Attempt 2: Claude Sonnet succeeds
    const a2: HarnessAttempt = {
      attemptId: 'att_02',
      runId: 'task_001',
      agent: 'claude',
      model: 'claude-3-5-sonnet-20241022',
      startedAt: 2100,
      status: 'running',
    };
    store.recordAttempt(a2);
    store.finishAttempt('att_02', 'ok', {
      endedAt: 3500,
      costUsd: 0.0025,
      costState: 'reported',
      tokensIn: 850,
      tokensOut: 120,
    });

    store.finishRun('task_001', 'user_accepted', 'auto_answered');

    const attempts = store.listAttempts('task_001');
    expect(attempts).toHaveLength(2);
    expect(attempts[0]?.agent).toBe('opencode');
    expect(attempts[0]?.status).toBe('failed');
    expect(attempts[0]?.fallbackReason).toBe('quota_exhausted');
    expect(attempts[0]?.costState).toBe('unavailable');
    expect(attempts[1]?.agent).toBe('claude');
    expect(attempts[1]?.status).toBe('ok');
    expect(attempts[1]?.costUsd).toBe(0.0025);
  });

  it('records feedback signals', () => {
    store.startRun(baseRun);
    store.recordFeedback({
      runId: 'task_001',
      label: 'thumbs_up',
      source: 'user',
      confidence: 1.0,
      at: 4000,
    });

    const fb = store.listFeedback('task_001');
    expect(fb).toHaveLength(1);
    expect(fb[0]?.label).toBe('thumbs_up');
    expect(fb[0]?.source).toBe('user');
  });

  it('sweepInterrupted marks in-flight runs and attempts as interrupted', () => {
    store.startRun(baseRun);
    store.recordAttempt({
      attemptId: 'att_live',
      runId: 'task_001',
      agent: 'opencode',
      startedAt: 1000,
      status: 'running',
    });

    const swept = store.sweepInterrupted(5000);
    expect(swept).toEqual(['task_001']);

    const run = store.getRun('task_001');
    expect(run?.status).toBe('interrupted');
    expect(run?.outcome).toBe('failed');
    expect(run?.outcomeSource).toBe('startup_sweep');

    const atts = store.listAttempts('task_001');
    expect(atts[0]?.status).toBe('failed');
    expect(atts[0]?.errorType).toBe('interrupted');
  });

  it('prunes runs older than retention threshold and cascades', () => {
    const oldTime = 1000;
    const now = 1000 + 91 * 24 * 60 * 60 * 1000; // 91 days later

    store.startRun({ ...baseRun, runId: 'old_run', createdAt: oldTime });
    store.recordAttempt({
      attemptId: 'old_att',
      runId: 'old_run',
      agent: 'opencode',
      startedAt: oldTime,
      status: 'ok',
    });
    store.recordFeedback({
      runId: 'old_run',
      label: 'good',
      source: 'rule',
      at: oldTime,
    });

    store.startRun({ ...baseRun, runId: 'fresh_run', createdAt: now });

    const result = store.prune(90, now);
    expect(result.runsDeleted).toBe(1);

    expect(store.getRun('old_run')).toBeUndefined();
    expect(store.listAttempts('old_run')).toHaveLength(0);
    expect(store.listFeedback('old_run')).toHaveLength(0);

    expect(store.getRun('fresh_run')).toBeDefined();
  });
});
