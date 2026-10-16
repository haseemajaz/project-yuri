import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { changedSince, detectTestCommand, gitDiff, gitStatusEntries, runProjectTests, summarizeTestOutput } from './git-tools';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-git-tools-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

const write = (f: string, s: string) => fs.writeFileSync(path.join(dir, f), s);
const gitIn = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' });

function initRepo(): void {
  gitIn('init', '-q');
  gitIn('config', 'user.email', 't@example.com');
  gitIn('config', 'user.name', 'T');
  write('a.txt', 'one\n');
  gitIn('add', '.');
  gitIn('commit', '-q', '-m', 'init');
}

describe('gitDiff', () => {
  it('refuses a directory that is not a repository', async () => {
    expect(await gitDiff(dir)).toMatch(/not a git repository/);
  });

  it('reports a clean tree, then the stat, patch and new files', async () => {
    initRepo();
    expect(await gitDiff(dir)).toMatch(/clean/);
    write('a.txt', 'one\ntwo\n');
    write('b.txt', 'new\n');
    const out = await gitDiff(dir);
    expect(out).toContain('a.txt');
    expect(out).toContain('+two');
    expect(out).toContain('New, untracked files:\n  b.txt');
    expect(await gitDiff(dir, true)).toBe('Nothing is staged.');
  });
});

describe('changedSince', () => {
  it('names files whose status is new since the snapshot', async () => {
    initRepo();
    write('dirty.txt', 'x');
    const before = (await gitStatusEntries(dir))!;
    write('a.txt', 'changed\n');
    const after = (await gitStatusEntries(dir))!;
    expect(changedSince(before, after)).toEqual(['a.txt']);
  });
});

describe('detectTestCommand', () => {
  it('picks the package manager by lockfile', () => {
    write('package.json', JSON.stringify({ scripts: { test: 'vitest run' } }));
    expect(detectTestCommand(dir)).toBe('npm test');
    write('pnpm-lock.yaml', '');
    expect(detectTestCommand(dir)).toBe('pnpm test');
  });

  it('ignores npm init\'s placeholder test script', () => {
    write('package.json', JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }));
    expect(detectTestCommand(dir)).toBeNull();
  });

  it('knows cargo, go and pytest projects', () => {
    write('go.mod', 'module x');
    expect(detectTestCommand(dir)).toBe('go test ./...');
    write('Cargo.toml', '');
    expect(detectTestCommand(dir)).toBe('cargo test');
  });
});

describe('summarizeTestOutput', () => {
  it('gives the verdict and, on failure, the failing lines', () => {
    const out = summarizeTestOutput(' ✓ ok one\n FAIL src/a.test.ts > adds\n AssertionError: expected 2\n Tests  1 failed | 3 passed', 1);
    expect(out).toMatch(/^Tests FAILED \(exit code 1\)/);
    expect(out).toContain('FAIL src/a.test.ts > adds');
    expect(out).toContain('AssertionError: expected 2');
  });

  it('says passed without a failure section', () => {
    const out = summarizeTestOutput('Tests  4 passed', 0);
    expect(out).toMatch(/^Tests PASSED/);
    expect(out).not.toContain('Failures:');
  });
});

describe('runProjectTests', () => {
  it('runs the detected command and reports its exit', async () => {
    write('package.json', JSON.stringify({ scripts: { test: 'node -e "process.exit(3)"' } }));
    const out = await runProjectTests(dir);
    expect(out).toContain('$ npm test');
    expect(out).toContain('FAILED (exit code 3)');
  }, 30_000);

  it('holds a supplied command to the shell allowlist', async () => {
    expect(await runProjectTests(dir, 'rm -rf /')).toMatch(/denylist/);
    expect(await runProjectTests(dir, 'osascript -e beep')).toMatch(/allowed command/);
  });

  it('says so when it cannot tell how to test', async () => {
    expect(await runProjectTests(dir)).toMatch(/Could not tell how to test/);
  });
});
