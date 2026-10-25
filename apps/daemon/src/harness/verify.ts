// apps/daemon/src/harness/verify.ts
//
// Deterministic verifier for background jobs in Yuri's harness layer (H4).
// Runs post-run checks (command, file_exists, diff_non_empty) through the same safety
// permission rules.
// Deterministic, zero model calls. Thinks are never verified by running commands.

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import type { ProfileName } from '../brain/permission-profiles';
import { isDenied, isWhitelisted } from '../tools/shell';

export type VerificationStatus = 'passed' | 'failed' | 'unverified';

export type CheckType = 'command' | 'file_exists' | 'diff_non_empty' | 'none';

export interface CheckSpec {
  type: CheckType;
  command?: string;
  target?: string;
}

export interface VerifyInput {
  check?: string;
  cwd?: string;
  profile?: ProfileName;
  timeoutMs?: number;
}

export interface VerificationResult {
  status: VerificationStatus;
  checkType: CheckType;
  checkCommand?: string;
  reason?: string;
  output?: string;
  durationMs?: number;
}

export interface VerifyDeps {
  execCommand?: (cmd: string, cwd: string, timeoutMs: number) => { code: number; stdout: string; stderr: string };
  fileExists?: (path: string) => boolean;
}

/**
 * Parses a check string into a typed CheckSpec.
 */
export function parseCheckSpec(check?: string): CheckSpec {
  const trimmed = (check ?? '').trim();
  if (!trimmed) return { type: 'none' };

  if (/^file_exists:\s*/i.test(trimmed)) {
    const target = trimmed.replace(/^file_exists:\s*/i, '').trim();
    return { type: 'file_exists', target };
  }

  if (/^(?:diff_non_empty|git_diff)$/i.test(trimmed)) {
    return { type: 'diff_non_empty' };
  }

  return { type: 'command', command: trimmed };
}

/**
 * Runs deterministic verification for a completed job.
 */
export async function runVerification(input: VerifyInput, deps: VerifyDeps = {}): Promise<VerificationResult> {
  const t0 = Date.now();
  const spec = parseCheckSpec(input.check);
  const cwd = input.cwd ?? process.cwd();
  const timeoutMs = input.timeoutMs ?? 30_000;

  if (spec.type === 'none') {
    return {
      status: 'unverified',
      checkType: 'none',
      reason: 'no_check_specified',
      durationMs: Date.now() - t0,
    };
  }

  // 1. File existence check
  if (spec.type === 'file_exists' && spec.target) {
    const fileExistsFn = deps.fileExists ?? fs.existsSync;
    const resolvedPath = path.isAbsolute(spec.target) ? spec.target : path.resolve(cwd, spec.target);
    const exists = fileExistsFn(resolvedPath);

    return {
      status: exists ? 'passed' : 'failed',
      checkType: 'file_exists',
      checkCommand: `file_exists: ${spec.target}`,
      reason: exists ? undefined : `File does not exist: ${spec.target}`,
      output: exists ? `File exists: ${resolvedPath}` : undefined,
      durationMs: Date.now() - t0,
    };
  }

  // 2. Non-empty git diff check
  if (spec.type === 'diff_non_empty') {
    const execFn =
      deps.execCommand ??
      ((cmd, dir, to) => {
        try {
          const out = execSync(cmd, { cwd: dir, timeout: to, encoding: 'utf8', maxBuffer: 1024 * 1024 });
          return { code: 0, stdout: out, stderr: '' };
        } catch (err: any) {
          return { code: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? err.message };
        }
      });

    try {
      const res = execFn('git status --porcelain', cwd, timeoutMs);
      if (res.code !== 0) {
        return {
          status: 'failed',
          checkType: 'diff_non_empty',
          checkCommand: 'git status --porcelain',
          reason: `Git status command failed: ${res.stderr || res.stdout}`,
          durationMs: Date.now() - t0,
        };
      }

      const hasDiff = res.stdout.trim().length > 0;
      return {
        status: hasDiff ? 'passed' : 'failed',
        checkType: 'diff_non_empty',
        checkCommand: 'git status --porcelain',
        reason: hasDiff ? undefined : 'No files were modified (clean git status)',
        output: hasDiff ? res.stdout.trim() : undefined,
        durationMs: Date.now() - t0,
      };
    } catch (err: any) {
      return {
        status: 'failed',
        checkType: 'diff_non_empty',
        checkCommand: 'git status --porcelain',
        reason: `Verification error: ${err.message}`,
        durationMs: Date.now() - t0,
      };
    }
  }

  // 3. Command check
  const command = spec.command!;

  // Safety permission check: readonly profile prohibits running shell commands
  if (input.profile === 'readonly') {
    return {
      status: 'unverified',
      checkType: 'command',
      checkCommand: command,
      reason: 'shell_prohibited_in_readonly_profile',
      durationMs: Date.now() - t0,
    };
  }

  // Safety permission check: denylist patterns (e.g. rm -rf, sudo, shutdown)
  if (isDenied(command)) {
    return {
      status: 'unverified',
      checkType: 'command',
      checkCommand: command,
      reason: 'command_denied_by_safety_policy',
      durationMs: Date.now() - t0,
    };
  }

  // Safety permission check: whitelist commands
  if (!isWhitelisted(command)) {
    return {
      status: 'unverified',
      checkType: 'command',
      checkCommand: command,
      reason: 'command_denied_by_safety_policy: not in whitelist',
      durationMs: Date.now() - t0,
    };
  }

  const execFn =
    deps.execCommand ??
    ((cmd, dir, to) => {
      try {
        const out = execSync(cmd, { cwd: dir, timeout: to, encoding: 'utf8', maxBuffer: 1024 * 1024 });
        return { code: 0, stdout: out, stderr: '' };
      } catch (err: any) {
        return { code: err.status ?? 1, stdout: err.stdout ?? '', stderr: err.stderr ?? err.message };
      }
    });

  try {
    const res = execFn(command, cwd, timeoutMs);
    const passed = res.code === 0;

    return {
      status: passed ? 'passed' : 'failed',
      checkType: 'command',
      checkCommand: command,
      reason: passed ? undefined : `Command exited with exit code ${res.code}`,
      output: (res.stdout || res.stderr).trim(),
      durationMs: Date.now() - t0,
    };
  } catch (err: any) {
    const isTimeout = err?.code === 'ETIMEDOUT' || /timed? ?out/i.test(err?.message ?? '');
    return {
      status: 'failed',
      checkType: 'command',
      checkCommand: command,
      reason: isTimeout ? 'command_timed_out' : `Execution error: ${err.message}`,
      output: err.stdout ? String(err.stdout).trim() : undefined,
      durationMs: Date.now() - t0,
    };
  }
}
