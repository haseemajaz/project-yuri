// apps/daemon/src/harness/harness-files.test.ts

import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  initHarnessFiles,
  getActiveVersion,
  setActiveVersion,
  loadActiveHarness,
  promoteProposal,
  rollbackActiveVersion,
} from './harness-files';

describe('harness files & versioning', () => {
  it('seeds v1 directory with baseline files and skills', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-files-test-'));
    try {
      initHarnessFiles(tmpDir);

      expect(getActiveVersion(tmpDir)).toBe('v1');
      expect(fs.existsSync(path.join(tmpDir, 'v1', 'AGENTS.md'))).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, 'v1', 'tips.md'))).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, 'v1', 'CHANGELOG.md'))).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, 'v1', 'skills', 'repo-checks', 'SKILL.md'))).toBe(true);
      expect(fs.existsSync(path.join(tmpDir, 'v1', 'skills', 'safe-investigation', 'SKILL.md'))).toBe(true);

      const bundle = loadActiveHarness(tmpDir);
      expect(bundle.version).toBe('v1');
      expect(bundle.agentsMd).toContain('Yuri Agent Work Rules');
      expect(bundle.tipsMd).toContain('Harness Tips');
      expect(bundle.skills).toHaveLength(2);
      expect(bundle.skills.map((s) => s.name)).toContain('repo-checks');
      expect(bundle.skills.map((s) => s.name)).toContain('safe-investigation');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports version switching and instant rollback via pointer', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-rollback-test-'));
    try {
      initHarnessFiles(tmpDir);

      // Create mock v2
      const v2Dir = path.join(tmpDir, 'v2');
      fs.mkdirSync(v2Dir, { recursive: true });
      fs.writeFileSync(path.join(v2Dir, 'AGENTS.md'), '# v2 Rules', 'utf8');

      // Switch to v2
      setActiveVersion(tmpDir, 'v2');
      expect(getActiveVersion(tmpDir)).toBe('v2');
      let bundle = loadActiveHarness(tmpDir);
      expect(bundle.version).toBe('v2');
      expect(bundle.agentsMd).toBe('# v2 Rules');

      // Rollback to v1
      setActiveVersion(tmpDir, 'v1');
      expect(getActiveVersion(tmpDir)).toBe('v1');
      bundle = loadActiveHarness(tmpDir);
      expect(bundle.version).toBe('v1');
      expect(bundle.agentsMd).toContain('Yuri Agent Work Rules');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('promotes tip proposal to v2 and updates changelog', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-promote-tip-'));
    try {
      initHarnessFiles(tmpDir);
      expect(getActiveVersion(tmpDir)).toBe('v1');

      const nextVersion = promoteProposal(tmpDir, {
        type: 'tip',
        targetName: 'tip-3',
        delta: 'Check linter errors before testing',
        rationale: 'Avoid repeated test failures from syntax errors',
        evidence: ['run_fail_1'],
        predictedEffect: 'Fewer syntax errors in test phase',
      });

      expect(nextVersion).toBe('v2');
      expect(getActiveVersion(tmpDir)).toBe('v2');

      const bundle = loadActiveHarness(tmpDir);
      expect(bundle.version).toBe('v2');
      expect(bundle.tipsMd).toContain('Check linter errors before testing');
      expect(bundle.tipsMd).toContain('[tip-3]');

      const changelog = fs.readFileSync(path.join(tmpDir, 'v2', 'CHANGELOG.md'), 'utf8');
      expect(changelog).toContain('## v2');
      expect(changelog).toContain('Avoid repeated test failures from syntax errors');
      expect(changelog).toContain('run_fail_1');

      // Instant rollback to v1 works
      expect(rollbackActiveVersion(tmpDir, 'v1')).toBe(true);
      expect(getActiveVersion(tmpDir)).toBe('v1');
      expect(loadActiveHarness(tmpDir).version).toBe('v1');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('promotes skill proposal to v2 with frontmatter', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-promote-skill-'));
    try {
      initHarnessFiles(tmpDir);

      const skillContent = `---
name: lint-expert
description: Guidelines for fixing linter issues
version: 1.0.0
task_classes: [code]
keywords: [lint, eslint, prettier]
---
# Lint Expert
Always run eslint on changed files.
`;

      const nextVersion = promoteProposal(tmpDir, {
        type: 'skill_add',
        targetName: 'lint-expert',
        delta: skillContent,
        rationale: 'Provide linting guidance',
        evidence: ['run_lint_1', 'run_lint_2'],
      });

      expect(nextVersion).toBe('v2');
      const bundle = loadActiveHarness(tmpDir);
      expect(bundle.version).toBe('v2');
      expect(bundle.skills.map((s) => s.name)).toContain('lint-expert');
      const skill = bundle.skills.find((s) => s.name === 'lint-expert');
      expect(skill?.description).toBe('Guidelines for fixing linter issues');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
