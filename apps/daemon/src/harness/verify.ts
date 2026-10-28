// apps/daemon/src/harness/verify.ts
//
// Deterministic verifier for background jobs in Yuri's harness layer (H4). Zero model calls;
// thinks are never verified by running commands.
//
// The check text comes from the voice model's tool arguments, which can carry words read aloud
// from an email or a page, so it never names a command: it picks one of a FIXED set of checks.
// A project script (test / typecheck / build / lint) is the project's own script, run as argv with
// no shell, asynchronously (the daemon's thread also carries her voice), and only after an
// on-screen yes — shell always asks (CLAUDE.md, Routines). Anything else is `unverified`.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ProfileName } from '../brain/permission-profiles';
import { expandedPath } from '../system-path';

export type VerificationStatus = 'passed' | 'failed' | 'unverified';

export type CheckType = 'script' | 'file_exists' | 'diff_non_empty' | 'none' | 'unsupported';

/** The project scripts a check may run. */
export const CHECK_SCRIPTS = ['test', 'typecheck', 'build', 'lint'] as const;
export type CheckScript = (typeof CHECK_SCRIPTS)[number];

export interface CheckSpec {
  type: CheckType;
  script?: CheckScript;
  target?: string;
  raw?: string;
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

export interface ExecResult { code: number | null; stdout: string; stderr: string; timedOut?: boolean }

export interface VerifyDeps {
  /** Runs argv (never a shell string). Default: async spawn in its own process group. */
  execArgv?: (argv: string[], cwd: string, timeoutMs: number) => Promise<ExecResult>;
  fileExists?: (path: string) => boolean;
  /** Asks the user on screen before a project script runs. Absent ⇒ scripts are never run. */
  approve?: (command: string, cwd: string) => Promise<boolean>;
}

const SCRIPT_RE = new RegExp(`^(?:(?:pnpm|npm|yarn|bun)\\s+(?:run\\s+)?)?(${CHECK_SCRIPTS.join('|')})$`, 'i');
const OUTPUT_CAP = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 5 * 60_000;

/** Parses a check string into one of the fixed check kinds. */
export function parseCheckSpec(check?: string): CheckSpec {
  const trimmed = (check ?? '').trim();
  if (!trimmed) return { type: 'none' };

  if (/^file_exists:\s*/i.test(trimmed)) {
    const target = trimmed.replace(/^file_exists:\s*/i, '').trim();
    return target ? { type: 'file_exists', target } : { type: 'unsupported', raw: trimmed };
  }
  if (/^(?:diff_non_empty|git_diff)$/i.test(trimmed)) return { type: 'diff_non_empty' };

  const m = SCRIPT_RE.exec(trimmed);
  if (m) return { type: 'script', script: m[1].toLowerCase() as CheckScript };
  return { type: 'unsupported', raw: trimmed };
}

/** The runner and argv for a project script, from the project's own files; null when it has none. */
export function scriptArgv(cwd: string, script: CheckScript, exists: (p: string) => boolean = fs.existsSync): string[] | null {
  let scripts: Record<string, unknown> | undefined;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf8'));
    scripts = pkg && typeof pkg.scripts === 'object' ? pkg.scripts : undefined;
  } catch {
    return null;
  }
  if (typeof scripts?.[script] !== 'string') return null;
  const has = (f: string) => exists(path.join(cwd, f));
  if (has('pnpm-lock.yaml') || has('pnpm-workspace.yaml')) return ['pnpm', 'run', script];
  if (has('yarn.lock')) return ['yarn', 'run', script];
  if (has('bun.lockb') || has('bun.lock')) return ['bun', 'run', script];
  return ['npm', 'run', script];
}

/** A path inside `cwd`, or null when it would leave it. */
function insideCwd(cwd: string, target: string): string | null {
  const root = path.resolve(cwd);
  const resolved = path.resolve(root, target);
  const rel = path.relative(root, resolved);
  return rel.startsWith('..') || path.isAbsolute(rel) ? null : resolved;
}

/** Async argv runner: no shell, own process group, the group is killed at the timeout, output capped. */
export function runArgv(argv: string[], cwd: string, timeoutMs: number): Promise<ExecResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const cap = (s: string, d: Buffer) => (s.length >= OUTPUT_CAP ? s : (s + d.toString()).slice(0, OUTPUT_CAP));
    const child = spawn(argv[0], argv.slice(1), {
      cwd,
      env: { ...process.env, PATH: expandedPath(), CI: '1', FORCE_COLOR: '0' },
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d: Buffer) => { stdout = cap(stdout, d); });
    child.stderr?.on('data', (d: Buffer) => { stderr = cap(stderr, d); });
    const timer = setTimeout(() => {
      timedOut = true;
      try { process.kill(-child.pid!, 'SIGTERM'); } catch { /* already gone */ }
      setTimeout(() => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ } }, 5_000).unref();
    }, timeoutMs);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: stderr || err.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, ...(timedOut ? { timedOut } : {}) });
    });
  });
}

/** Runs deterministic verification for a completed job. Never throws. */
export async function runVerification(input: VerifyInput, deps: VerifyDeps = {}): Promise<VerificationResult> {
  const t0 = Date.now();
  const spec = parseCheckSpec(input.check);
  const cwd = input.cwd ?? process.cwd();
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const exec = deps.execArgv ?? runArgv;
  const exists = deps.fileExists ?? fs.existsSync;
  const done = (r: Omit<VerificationResult, 'durationMs'>): VerificationResult => ({ ...r, durationMs: Date.now() - t0 });

  try {
    switch (spec.type) {
      case 'none':
        return done({ status: 'unverified', checkType: 'none', reason: 'no_check_specified' });

      case 'unsupported':
        return done({
          status: 'unverified',
          checkType: 'unsupported',
          checkCommand: spec.raw,
          reason: `unsupported_check: use ${CHECK_SCRIPTS.join(', ')}, "file_exists: <path>" or "diff_non_empty"`,
        });

      case 'file_exists': {
        const resolved = insideCwd(cwd, spec.target!);
        if (!resolved) {
          return done({ status: 'unverified', checkType: 'file_exists', checkCommand: `file_exists: ${spec.target}`, reason: 'path_outside_workspace' });
        }
        const ok = exists(resolved);
        return done({
          status: ok ? 'passed' : 'failed',
          checkType: 'file_exists',
          checkCommand: `file_exists: ${spec.target}`,
          ...(ok ? { output: `File exists: ${resolved}` } : { reason: `File does not exist: ${spec.target}` }),
        });
      }

      case 'diff_non_empty': {
        const res = await exec(['git', 'status', '--porcelain'], cwd, Math.min(timeoutMs, 30_000));
        if (res.code !== 0) {
          return done({ status: 'unverified', checkType: 'diff_non_empty', checkCommand: 'git status --porcelain', reason: `git status failed: ${(res.stderr || res.stdout).trim().slice(0, 200)}` });
        }
        const hasDiff = res.stdout.trim().length > 0;
        return done({
          status: hasDiff ? 'passed' : 'failed',
          checkType: 'diff_non_empty',
          checkCommand: 'git status --porcelain',
          ...(hasDiff ? { output: res.stdout.trim() } : { reason: 'No files were modified (clean git status)' }),
        });
      }

      case 'script': {
        const argv = scriptArgv(cwd, spec.script!, exists);
        const shown = argv ? argv.join(' ') : spec.script!;
        if (input.profile === 'readonly') {
          return done({ status: 'unverified', checkType: 'script', checkCommand: shown, reason: 'shell_prohibited_in_readonly_profile' });
        }
        if (!argv) {
          return done({ status: 'unverified', checkType: 'script', checkCommand: shown, reason: `no "${spec.script}" script in ${cwd}/package.json` });
        }
        if (!deps.approve || !(await deps.approve(shown, cwd))) {
          return done({ status: 'unverified', checkType: 'script', checkCommand: shown, reason: 'not_approved' });
        }
        const res = await exec(argv, cwd, timeoutMs);
        if (res.timedOut) {
          return done({ status: 'failed', checkType: 'script', checkCommand: shown, reason: 'command_timed_out', output: (res.stdout || res.stderr).trim() });
        }
        if (res.code === null) {
          return done({ status: 'unverified', checkType: 'script', checkCommand: shown, reason: `could not run: ${res.stderr.trim().slice(0, 200)}` });
        }
        const passed = res.code === 0;
        return done({
          status: passed ? 'passed' : 'failed',
          checkType: 'script',
          checkCommand: shown,
          ...(passed ? {} : { reason: `Command exited with exit code ${res.code}` }),
          output: (res.stdout || res.stderr).trim(),
        });
      }
    }
  } catch (err) {
    return done({ status: 'unverified', checkType: spec.type, reason: `verification_error: ${(err as Error)?.message ?? String(err)}` });
  }
}
