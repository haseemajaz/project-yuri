// apps/daemon/src/harness/harness-files.ts
//
// File and version manager for Yuri's harness layer (H5).
// Manages versioned directories (~/.yuri/harness/v<N>/) and the `current` pointer.
// Seeds v1 with baseline rules, tips, and initial skills.
// Supports instant rollback by switching the `current` pointer.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseSkill, type Skill } from './skills';

export interface HarnessBundle {
  version: string;
  agentsMd: string;
  tipsMd: string;
  skills: Skill[];
}

export const BASELINE_AGENTS_MD = `# Yuri Agent Work Rules

1. Verify before claiming done: run typecheck, test, and build commands before finishing.
2. Never commit, push, or open PRs without explicit user instruction.
3. Respect permissions: never attempt to bypass confirmation cards or safety checks.
4. Keep edits focused: match surrounding patterns and preserve documentation comments.
5. Be honest about outcomes: failing or unverified work is never reported as success.
`;

export const BASELINE_TIPS_MD = `# Harness Tips

- [tip-1] Check git diff to inspect changes before finishing (helpful: 0, harmful: 0)
- [tip-2] When a build fails, read the compiler or test output carefully (helpful: 0, harmful: 0)
`;

export const BASELINE_REPO_CHECKS_SKILL = `---
name: repo-checks
description: Verification guidelines for builds and repo health
version: 1.0.0
task_classes: [code]
keywords: [test, build, typecheck, git, diff, check]
---
# Repo Checks
Before finishing any coding job, run local build and test commands if available.
Use git diff to verify all changes match expectations.
`;

export const BASELINE_SAFE_INVESTIGATION_SKILL = `---
name: safe-investigation
description: Safe read-only investigation of codebases and logs
version: 1.0.0
task_classes: [research, quick, general]
keywords: [search, find, inspect, analyze, grep, why, log]
---
# Safe Investigation
Perform search and log analysis using read-only methods.
Do not mutate configuration or files during investigation.
`;

export const BASELINE_CHANGELOG_MD = `# Changelog

## v1
- Initial baseline harness files: AGENTS.md, tips.md, repo-checks, safe-investigation.
`;

/**
 * Returns the root harness directory (~/.yuri/harness by default).
 */
export function getHarnessDir(home?: string): string {
  const base = home ?? os.homedir();
  return path.join(base, '.yuri', 'harness');
}

/**
 * Reads the active harness version from the `current` pointer file. Defaults to 'v1'.
 */
export function getActiveVersion(harnessDir: string): string {
  const pointerPath = path.join(harnessDir, 'current');
  try {
    if (fs.existsSync(pointerPath)) {
      const v = fs.readFileSync(pointerPath, 'utf8').trim();
      if (/^v\d+$/i.test(v)) return v;
    }
  } catch {
    // fallback to v1
  }
  return 'v1';
}

/**
 * Updates the `current` pointer file to switch or rollback the active harness version.
 */
export function setActiveVersion(harnessDir: string, version: string): void {
  fs.mkdirSync(harnessDir, { recursive: true });
  const pointerPath = path.join(harnessDir, 'current');
  fs.writeFileSync(pointerPath, version.trim() + '\n', 'utf8');
}

/**
 * Lists all available version directories in the harness folder, newest first.
 */
export function listVersions(harnessDir: string): string[] {
  try {
    if (!fs.existsSync(harnessDir)) return ['v1'];
    const entries = fs.readdirSync(harnessDir, { withFileTypes: true });
    const versions = entries
      .filter((e) => e.isDirectory() && /^v\d+$/i.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => {
        const numA = parseInt(a.slice(1), 10);
        const numB = parseInt(b.slice(1), 10);
        return numB - numA;
      });
    return versions.length > 0 ? versions : ['v1'];
  } catch {
    return ['v1'];
  }
}

/**
 * Initializes the harness directory and seeds v1 if not present.
 */
export function initHarnessFiles(harnessDir: string): void {
  const v1Dir = path.join(harnessDir, 'v1');
  if (fs.existsSync(v1Dir)) return;

  fs.mkdirSync(v1Dir, { recursive: true });

  // 1. Current pointer
  setActiveVersion(harnessDir, 'v1');

  // 2. AGENTS.md
  fs.writeFileSync(path.join(v1Dir, 'AGENTS.md'), BASELINE_AGENTS_MD, 'utf8');

  // 3. tips.md
  fs.writeFileSync(path.join(v1Dir, 'tips.md'), BASELINE_TIPS_MD, 'utf8');

  // 4. CHANGELOG.md
  fs.writeFileSync(path.join(v1Dir, 'CHANGELOG.md'), BASELINE_CHANGELOG_MD, 'utf8');

  // 5. Skills
  const skillsDir = path.join(v1Dir, 'skills');
  const repoChecksDir = path.join(skillsDir, 'repo-checks');
  const safeInvestDir = path.join(skillsDir, 'safe-investigation');

  fs.mkdirSync(repoChecksDir, { recursive: true });
  fs.mkdirSync(safeInvestDir, { recursive: true });

  fs.writeFileSync(path.join(repoChecksDir, 'SKILL.md'), BASELINE_REPO_CHECKS_SKILL, 'utf8');
  fs.writeFileSync(path.join(safeInvestDir, 'SKILL.md'), BASELINE_SAFE_INVESTIGATION_SKILL, 'utf8');
}

/**
 * Loads the active bundle of harness files and skills.
 */
export function loadActiveHarness(harnessDir: string): HarnessBundle {
  initHarnessFiles(harnessDir);
  const version = getActiveVersion(harnessDir);
  const versionDir = path.join(harnessDir, version);

  let agentsMd = '';
  let tipsMd = '';
  const skills: Skill[] = [];

  try {
    const agentsPath = path.join(versionDir, 'AGENTS.md');
    if (fs.existsSync(agentsPath)) agentsMd = fs.readFileSync(agentsPath, 'utf8');
  } catch { /* ok */ }

  try {
    const tipsPath = path.join(versionDir, 'tips.md');
    if (fs.existsSync(tipsPath)) tipsMd = fs.readFileSync(tipsPath, 'utf8');
  } catch { /* ok */ }

  const skillsDir = path.join(versionDir, 'skills');
  if (fs.existsSync(skillsDir)) {
    try {
      const entries = fs.readdirSync(skillsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const skillFile = path.join(skillsDir, entry.name, 'SKILL.md');
          if (fs.existsSync(skillFile)) {
            try {
              const content = fs.readFileSync(skillFile, 'utf8');
              const skill = parseSkill(content, skillFile);
              if (skill) skills.push(skill);
            } catch { /* ignore malformed */ }
          }
        }
      }
    } catch { /* ok */ }
  }

  return {
    version,
    agentsMd,
    tipsMd,
    skills,
  };
}

export interface HarnessProposal {
  type: 'tip' | 'skill_edit' | 'skill_add';
  targetName: string;
  delta: string;
  rationale: string;
  evidence: string[];
  predictedEffect?: string;
}

/**
 * Promotes an approved proposal by copying the active version directory to v<N+1>,
 * applying the delta, updating CHANGELOG.md, and updating the `current` pointer.
 */
export function promoteProposal(harnessDir: string, proposal: HarnessProposal): string {
  initHarnessFiles(harnessDir);
  const currentVersion = getActiveVersion(harnessDir);
  const match = /^v(\d+)$/i.exec(currentVersion);
  const currentNum = match ? parseInt(match[1], 10) : 1;
  const nextNum = currentNum + 1;
  const nextVersion = `v${nextNum}`;

  const currentDir = path.join(harnessDir, currentVersion);
  const nextDir = path.join(harnessDir, nextVersion);

  // Copy current version to next version
  fs.cpSync(currentDir, nextDir, { recursive: true });

  // Apply delta
  if (proposal.type === 'tip') {
    const tipsPath = path.join(nextDir, 'tips.md');
    let content = fs.existsSync(tipsPath) ? fs.readFileSync(tipsPath, 'utf8') : '# Harness Tips\n';
    const tipLine = proposal.delta.startsWith('- ') ? proposal.delta : `- [${proposal.targetName}] ${proposal.delta}`;
    content = content.trimEnd() + '\n' + tipLine + '\n';
    fs.writeFileSync(tipsPath, content, 'utf8');
  } else {
    // skill_edit or skill_add
    const skillDir = path.join(nextDir, 'skills', proposal.targetName);
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, 'SKILL.md'), proposal.delta, 'utf8');
  }

  // Update CHANGELOG.md
  const changelogPath = path.join(nextDir, 'CHANGELOG.md');
  let changelog = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, 'utf8') : '# Changelog\n';
  const entry = `\n## ${nextVersion}\n- [Harness Learner] ${proposal.rationale} (target: ${proposal.targetName}, evidence: ${proposal.evidence.join(', ')})\n`;
  changelog = changelog.trimEnd() + entry;
  fs.writeFileSync(changelogPath, changelog, 'utf8');

  // Update current pointer atomically
  setActiveVersion(harnessDir, nextVersion);

  return nextVersion;
}

/**
 * Rolls back the active version to an earlier version if it exists.
 */
export function rollbackActiveVersion(harnessDir: string, targetVersion: string): boolean {
  const targetDir = path.join(harnessDir, targetVersion);
  if (!fs.existsSync(targetDir)) return false;
  setActiveVersion(harnessDir, targetVersion);
  return true;
}
