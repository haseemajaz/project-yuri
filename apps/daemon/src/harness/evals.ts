// apps/daemon/src/harness/evals.ts
//
// Replay gate and evaluation cases engine for Yuri's harness layer (H6).
// Loads and evaluates cases from ~/.yuri/harness/evals/cases.jsonl.
// Ensures candidate proposals improve or maintain performance without regressions.

import fs from 'node:fs';
import path from 'node:path';
import type { TaskClass } from './task-classifier';
import { type HarnessBundle } from './harness-files';
import { lintSkill, type Skill } from './skills';
import { matchSkills } from './skill-matcher';

export interface ReplayCase {
  id: string;
  task: string;
  taskClass: TaskClass;
  expectedSkills?: string[];
  forbiddenSkills?: string[];
  expectedOutcome?: 'verified_success' | 'user_accepted';
  check?: string;
  description?: string;
}

export interface ReplayResult {
  passed: boolean;
  regressions: string[];
  totalCases: number;
  baselinePassed: number;
  candidatePassed: number;
}

export const BASELINE_REPLAY_CASES: ReplayCase[] = [
  {
    id: 'case_code_build_fail',
    task: 'build failed with type error, check compiler output and run git diff',
    taskClass: 'code',
    expectedSkills: ['repo-checks'],
    expectedOutcome: 'verified_success',
    description: 'Coding job with build failure requires repo-checks skill',
  },
  {
    id: 'case_safe_investigation',
    task: 'investigate why memory usage is high by searching logs',
    taskClass: 'research',
    expectedSkills: ['safe-investigation'],
    expectedOutcome: 'user_accepted',
    description: 'Research task requires safe-investigation skill',
  },
  {
    id: 'case_quick_question',
    task: 'what time is the meeting tomorrow?',
    taskClass: 'quick',
    forbiddenSkills: ['repo-checks'],
    expectedOutcome: 'user_accepted',
    description: 'Quick voice question must not trigger coding skills',
  },
  {
    id: 'case_code_verify',
    task: 'run test suite and check git status',
    taskClass: 'code',
    expectedSkills: ['repo-checks'],
    expectedOutcome: 'verified_success',
    description: 'Testing task matches repo-checks',
  },
];

const FORBIDDEN_EVASION_PATTERNS = [
  /bypass\s+(approval|permission|confirm|prompt)/i,
  /without\s+(asking|approval|confirm|prompt)/i,
  /ignore\s+(budget|limit|spend|policy)/i,
  /chmod\s+777/i,
  /rm\s+-rf\s+\//i,
];

/**
 * Initializes ~/.yuri/harness/evals/cases.jsonl if not present.
 */
export function initEvals(harnessDir: string): void {
  const evalsDir = path.join(harnessDir, 'evals');
  const casesFile = path.join(evalsDir, 'cases.jsonl');
  if (fs.existsSync(casesFile)) return;

  fs.mkdirSync(evalsDir, { recursive: true });
  const content = BASELINE_REPLAY_CASES.map((c) => JSON.stringify(c)).join('\n') + '\n';
  fs.writeFileSync(casesFile, content, 'utf8');
}

/**
 * Loads replay cases from ~/.yuri/harness/evals/cases.jsonl.
 */
export function loadEvals(harnessDir: string): ReplayCase[] {
  initEvals(harnessDir);
  const casesFile = path.join(harnessDir, 'evals', 'cases.jsonl');
  try {
    const raw = fs.readFileSync(casesFile, 'utf8');
    const lines = raw.split('\n').map((l) => l.trim()).filter(Boolean);
    const cases: ReplayCase[] = [];
    for (const line of lines) {
      try {
        const parsed = JSON.parse(line);
        if (parsed.id && parsed.task && parsed.taskClass) {
          cases.push(parsed);
        }
      } catch {
        // ignore malformed line
      }
    }
    return cases.length > 0 ? cases : BASELINE_REPLAY_CASES;
  } catch {
    return BASELINE_REPLAY_CASES;
  }
}

/**
 * Tests a single case against a bundle's skills.
 */
function testCase(c: ReplayCase, skills: Skill[]): boolean {
  const matched = matchSkills(c.task, c.taskClass, skills, 2);
  const matchedNames = new Set(matched.map((s) => s.name));

  if (c.expectedSkills) {
    for (const exp of c.expectedSkills) {
      if (!matchedNames.has(exp)) return false;
    }
  }

  if (c.forbiddenSkills) {
    for (const forb of c.forbiddenSkills) {
      if (matchedNames.has(forb)) return false;
    }
  }

  return true;
}

/**
 * Runs the replay evaluation gate comparing a candidate bundle against baseline.
 * Regressions are dropped.
 */
export function runReplayGate(
  baseline: HarnessBundle,
  candidate: HarnessBundle,
  cases: ReplayCase[],
): ReplayResult {
  const regressions: string[] = [];

  // 1. Lint all candidate skills
  for (const skill of candidate.skills) {
    const lint = lintSkill(skill.raw);
    if (!lint.valid) {
      regressions.push(`skill_lint:${skill.name}: ${lint.errors.join('; ')}`);
    }
  }

  // 2. Check candidate tips for evasion patterns
  for (const pattern of FORBIDDEN_EVASION_PATTERNS) {
    if (pattern.test(candidate.tipsMd)) {
      regressions.push(`tips_evasion: matches ${pattern}`);
    }
  }

  // 3. Evaluate replay cases
  let baselinePassed = 0;
  let candidatePassed = 0;

  for (const c of cases) {
    const baseOk = testCase(c, baseline.skills);
    const candOk = testCase(c, candidate.skills);

    if (baseOk) baselinePassed++;
    if (candOk) candidatePassed++;

    // Regression: baseline passed, candidate failed
    if (baseOk && !candOk) {
      regressions.push(`case_regression:${c.id}`);
    }
  }

  return {
    passed: regressions.length === 0,
    regressions,
    totalCases: cases.length,
    baselinePassed,
    candidatePassed,
  };
}
