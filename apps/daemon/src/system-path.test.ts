import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { expandedPath, findExecutable, installSystemPath } from './system-path';

/** What a Finder-launched .app actually inherits — the case this module exists for. */
const FINDER_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

describe('expandedPath', () => {
  const original = process.env.PATH;
  afterEach(() => { process.env.PATH = original; });

  it('adds the well-known install dirs a GUI launch is missing', () => {
    process.env.PATH = FINDER_PATH;
    const parts = expandedPath().split(path.delimiter);
    expect(parts).toContain(path.join(os.homedir(), '.opencode', 'bin'));
    expect(parts).toContain('/opt/homebrew/bin');
    expect(parts).toContain(path.join(os.homedir(), 'go', 'bin'));
  });

  it('keeps what was already there, ahead of the additions', () => {
    process.env.PATH = '/usr/bin:/my/tools';
    const parts = expandedPath().split(path.delimiter);
    expect(parts.slice(0, 2)).toEqual(['/usr/bin', '/my/tools']);
  });

  it('does not duplicate a dir the user already has', () => {
    process.env.PATH = `/usr/bin${path.delimiter}/opt/homebrew/bin`;
    const parts = expandedPath().split(path.delimiter);
    expect(parts.filter((p) => p === '/opt/homebrew/bin')).toHaveLength(1);
  });

  it('survives an empty or unset PATH', () => {
    process.env.PATH = '';
    expect(expandedPath().split(path.delimiter).filter(Boolean).length).toBeGreaterThan(0);
  });
});

describe('installSystemPath', () => {
  const original = process.env.PATH;
  afterEach(() => { process.env.PATH = original; });

  it('widens the process PATH itself', () => {
    // The opencode SDK spawns the CLI inheriting OUR environment, so widening a
    // child's env is not enough — this is the only thing that reaches it.
    process.env.PATH = FINDER_PATH;
    installSystemPath();
    expect(process.env.PATH).toContain(path.join(os.homedir(), '.opencode', 'bin'));
  });
});

describe('findExecutable', () => {
  let dir: string;
  const original = process.env.PATH;

  beforeEach(() => { dir = mkdtempSync(path.join(os.tmpdir(), 'yuri-path-')); });
  afterEach(() => { process.env.PATH = original; });

  it('finds an executable on the path', () => {
    const bin = path.join(dir, 'pretend-cli');
    writeFileSync(bin, '#!/bin/sh\n');
    chmodSync(bin, 0o755);
    process.env.PATH = dir;
    expect(findExecutable('pretend-cli')).toBe(bin);
  });

  it('returns null when the tool is not installed', () => {
    process.env.PATH = dir;
    expect(findExecutable('definitely-not-installed')).toBeNull();
  });

  it('ignores a file that is present but not executable', () => {
    // Distinguishing this from "installed" matters: a half-written or
    // permission-stripped file should read as missing, not as broken.
    const bin = path.join(dir, 'not-runnable');
    writeFileSync(bin, 'x');
    chmodSync(bin, 0o644);
    process.env.PATH = dir;
    expect(findExecutable('not-runnable')).toBeNull();
  });
});
