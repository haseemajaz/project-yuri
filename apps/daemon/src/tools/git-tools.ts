// apps/daemon/src/tools/git-tools.ts
//
// What a voice-driven tech lead needs to check a coding job: what changed, and
// whether the tests pass. Everything here runs ASYNCHRONOUSLY — a test suite can
// take minutes, and the daemon's event loop is also the one carrying her voice,
// so a synchronous run (the way run_shell_command works) would freeze her mid-word.

import { execFile, spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { expandedPath } from '../system-path';
import { isDenied, isWhitelisted } from './shell';

/** Diff text is read back to a model, not a human: past this it is noise. */
const DIFF_CAP = 8000;

function git(cwd: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, PATH: expandedPath() } }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: err ? (stderr || err.message).trim() : stdout });
    });
  });
}

/**
 * The working tree's changes as `--stat` plus the patch, capped. `staged` limits
 * it to what is staged. Untracked files are listed by name (git diff omits them,
 * and a new file is often the whole point of a job).
 */
export async function gitDiff(repoPath: string, staged = false): Promise<string> {
  if (!fs.existsSync(repoPath)) return `Error: ${repoPath} does not exist.`;
  const inside = await git(repoPath, ['rev-parse', '--is-inside-work-tree']);
  if (!inside.ok) return `Error: ${repoPath} is not a git repository.`;

  const base = staged ? ['diff', '--staged'] : ['diff'];
  const [stat, patch, untracked] = await Promise.all([
    git(repoPath, [...base, '--stat']),
    git(repoPath, [...base, '--no-color']),
    staged ? Promise.resolve({ ok: true, out: '' }) : git(repoPath, ['ls-files', '--others', '--exclude-standard']),
  ]);
  if (!stat.ok) return `Error: ${stat.out}`;

  const newFiles = untracked.out.split('\n').filter(Boolean);
  if (!stat.out.trim() && newFiles.length === 0) {
    return staged ? 'Nothing is staged.' : 'No changes — the working tree is clean.';
  }
  const parts = [stat.out.trim()].filter(Boolean);
  if (newFiles.length) parts.push(`New, untracked files:\n${newFiles.slice(0, 30).map((f) => `  ${f}`).join('\n')}`);
  let body = patch.out;
  if (body.length > DIFF_CAP) body = `${body.slice(0, DIFF_CAP)}\n… (diff truncated — ${patch.out.length} chars in all)`;
  if (body.trim()) parts.push(body);
  return parts.join('\n\n');
}

/** `git status --porcelain` entries, or null outside a repository. Used to tell
 *  which files a background job touched (compare before and after). */
export async function gitStatusEntries(repoPath: string): Promise<string[] | null> {
  const r = await git(repoPath, ['status', '--porcelain=v1']);
  return r.ok ? r.out.split('\n').filter(Boolean) : null;
}

/** Files whose status line is new since `before` — what a job changed (beyond
 *  files that were already modified the same way when it started). */
export function changedSince(before: string[], after: string[]): string[] {
  const seen = new Set(before);
  return after.filter((l) => !seen.has(l)).map((l) => l.slice(3).trim());
}

/**
 * The test command a project uses, from the files in its root. pnpm/yarn/bun are
 * chosen by lockfile so the right runner (and its workspace) is used.
 */
export function detectTestCommand(projectPath: string): string | null {
  const has = (f: string) => fs.existsSync(path.join(projectPath, f));
  if (has('package.json')) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(projectPath, 'package.json'), 'utf8'));
      if (typeof pkg?.scripts?.test === 'string' && !/no test specified/.test(pkg.scripts.test)) {
        if (has('pnpm-lock.yaml') || has('pnpm-workspace.yaml')) return 'pnpm test';
        if (has('yarn.lock')) return 'yarn test';
        if (has('bun.lockb') || has('bun.lock')) return 'bun test';
        return 'npm test';
      }
    } catch { /* unreadable package.json — try the others */ }
  }
  if (has('Cargo.toml')) return 'cargo test';
  if (has('go.mod')) return 'go test ./...';
  if (has('pytest.ini') || has('pyproject.toml') || has('setup.cfg') || has('tests')) return 'python3 -m pytest -q';
  if (has('Makefile')) return 'make test';
  return null;
}

/** Lines that say what failed, from typical runner output (vitest, jest, pytest, go, cargo). */
const FAILURE_LINE = /\b(FAIL(ED)?|AssertionError|panicked)\b|✗|×|^\s*---\s*FAIL|\b\d+ failed\b|^\s*Error:/;

/** What a spoken update needs from a test run: a verdict, the failures, and the tally. */
export function summarizeTestOutput(output: string, exitCode: number | null): string {
  const clean = output.replace(/\x1b\[[0-9;]*m/g, '');
  const lines = clean.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
  const failures = [...new Set(lines.filter((l) => FAILURE_LINE.test(l)))].slice(0, 15);
  const tail = lines.slice(-12);
  const verdict = exitCode === 0 ? 'PASSED' : exitCode === null ? 'DID NOT FINISH (timed out or was killed)' : `FAILED (exit code ${exitCode})`;
  const out = [`Tests ${verdict}.`];
  if (exitCode !== 0 && failures.length) out.push(`Failures:\n${failures.join('\n')}`);
  if (tail.length) out.push(`End of output:\n${tail.join('\n')}`);
  return out.join('\n\n');
}

/** Hard ceiling for one run. Long enough for a real suite, short enough that a
 *  watch-mode command (which never exits) is reaped. */
const TEST_TIMEOUT_MS = 10 * 60_000;

/**
 * Run a project's tests and return a concise result. `testCmd` overrides the
 * detected command and goes through the same allowlist/denylist as
 * run_shell_command — a voice-supplied command must not be a way around it.
 */
export async function runProjectTests(projectPath: string, testCmd?: string): Promise<string> {
  if (!fs.existsSync(projectPath)) return `Error: ${projectPath} does not exist.`;
  const command = testCmd?.trim() || detectTestCommand(projectPath);
  if (!command) return `Could not tell how to test ${projectPath} — no package.json test script, Cargo.toml, go.mod, pytest config or Makefile. Ask the user for the test command.`;
  if (isDenied(command)) return `Error: refused — "${command}" matches the safety denylist.`;
  // Detected commands are fixed strings above (`go test` included, though `go` is
  // not on the shell allowlist); only a SUPPLIED command needs the allowlist.
  if (testCmd && !isWhitelisted(command)) return `Error: "${command}" does not start with an allowed command (pnpm, npm, yarn, cargo, make, python3, …).`;

  const started = Date.now();
  return new Promise((resolve) => {
    let output = '';
    // CI=1: runners that default to watch mode (vitest, jest) run once and exit.
    const child = spawn('/bin/sh', ['-c', command], {
      cwd: projectPath,
      env: { ...process.env, PATH: expandedPath(), CI: '1', FORCE_COLOR: '0' },
      detached: true,
    });
    const keep = (d: Buffer) => {
      output += d.toString();
      if (output.length > 200_000) output = output.slice(-100_000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      try { process.kill(-child.pid!, 'SIGTERM'); } catch { /* already gone */ }
    }, TEST_TIMEOUT_MS);
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve(`Error: could not run "${command}": ${err.message}`);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      resolve(`$ ${command}  (${secs}s, in ${projectPath})\n\n${summarizeTestOutput(output, code)}`);
    });
  });
}
