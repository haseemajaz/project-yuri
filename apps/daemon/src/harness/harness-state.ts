// apps/daemon/src/harness/harness-state.ts
//
// Assembles the visual snapshot of the Harness state for the desktop UI.
// Covers active version, available versions, bundle (rules, tips, skills),
// offline learner health, replay eval cases, and recent ledger runs.

import fs from 'node:fs';
import path from 'node:path';
import type { HarnessStore } from '@yuri/memory-engine';
import { getHarnessDir, getActiveVersion, listVersions, loadActiveHarness } from './harness-files';
import { loadEvals, type ReplayCase } from './evals';
import type { HarnessLearner } from './learner';

export interface HarnessRunUI {
  runId: string;
  kind: string;
  taskSummary: string;
  taskClass?: string;
  status: string;
  outcome: string;
  outcomeSource?: string;
  skills?: string;
  policyReason?: string;
  createdAt: number;
  endedAt?: number;
  durationMs?: number;
  costUsd: number | null;
  costState: 'reported' | 'partial' | 'unavailable';
  attempts: Array<{
    attemptId: string;
    agent: string;
    model?: string;
    effort?: string;
    status: string;
    startedAt: number;
    endedAt?: number;
    costUsd?: number;
    fallbackReason?: string;
  }>;
}

export interface HarnessStateUI {
  enabled: boolean;
  version: string;
  versions: string[];
  bundle: {
    agentsMd: string;
    tipsMd: string;
    changelogMd: string;
    skills: Array<{
      name: string;
      version: string;
      description: string;
      taskClasses: string[];
      keywords: string[];
      content: string;
    }>;
  };
  learner: {
    callsToday: number;
    proposalsToday: number;
    streak: number;
    running: boolean;
  };
  evals: ReplayCase[];
  runs: HarnessRunUI[];
}

export function buildHarnessStateUI(opts: {
  enabled: boolean;
  harnessDir?: string;
  harnessStore?: HarnessStore;
  learner?: HarnessLearner;
}): HarnessStateUI {
  const harnessDir = opts.harnessDir ?? getHarnessDir();
  const version = getActiveVersion(harnessDir);
  const versions = listVersions(harnessDir);
  const bundle = loadActiveHarness(harnessDir);
  const evals = loadEvals(harnessDir);

  let changelogMd = '';
  try {
    const cp = path.join(harnessDir, version, 'CHANGELOG.md');
    if (fs.existsSync(cp)) changelogMd = fs.readFileSync(cp, 'utf8');
  } catch { /* ok */ }

  const learnerStatus = opts.learner?.getStatus() ?? {
    callsToday: 0,
    proposalsToday: 0,
    streak: 0,
    running: false,
  };

  const runs: HarnessRunUI[] = [];
  if (opts.harnessStore) {
    const rawRuns = opts.harnessStore.listRuns({ limit: 40 });
    for (const r of rawRuns) {
      const attempts = opts.harnessStore.listAttempts(r.runId);
      runs.push({
        runId: r.runId,
        kind: r.kind,
        taskSummary: r.taskSummary,
        taskClass: r.taskClass,
        status: r.status,
        outcome: r.outcome ?? 'unknown',
        outcomeSource: r.outcomeSource,
        skills: r.skills,
        policyReason: r.policyReason,
        createdAt: r.createdAt,
        endedAt: r.finishedAt,
        durationMs: r.finishedAt ? r.finishedAt - r.createdAt : undefined,
        costUsd: attempts.some((a) => a.costState === 'reported' && typeof a.costUsd === 'number')
          ? attempts.reduce((sum, a) => sum + (a.costState === 'reported' && typeof a.costUsd === 'number' ? a.costUsd : 0), 0)
          : null,
        costState: (() => {
          const reported = attempts.filter((a) => a.costState === 'reported' && typeof a.costUsd === 'number').length;
          return reported === 0 ? 'unavailable' : reported === attempts.length ? 'reported' : 'partial';
        })(),
        attempts: attempts.map((a) => ({
          attemptId: a.attemptId,
          agent: a.agent,
          model: a.model,
          effort: a.effort,
          status: a.status,
          startedAt: a.startedAt,
          endedAt: a.endedAt,
          costUsd: a.costUsd,
          fallbackReason: a.fallbackReason,
        })),
      });
    }
  }

  return {
    enabled: opts.enabled,
    version,
    versions,
    bundle: {
      agentsMd: bundle.agentsMd,
      tipsMd: bundle.tipsMd,
      changelogMd,
      skills: bundle.skills.map((s) => ({
        name: s.name,
        version: s.version,
        description: s.description,
        taskClasses: s.taskClasses,
        keywords: s.keywords,
        content: s.content,
      })),
    },
    learner: learnerStatus,
    evals,
    runs,
  };
}
