import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, writeFileSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { mkdirSync, rmSync } from 'fs';
import { expandedPath, findExecutable, installSystemPath, missingCommand, nvmNodeBin } from './system-path';

describe('missingCommand', () => {
  it('explains a command that is not on the PATH instead of failing later with EPIPE', () => {
    const msg = missingCommand('definitely-not-a-real-command-xyz');
    expect(msg).toContain('definitely-not-a-real-command-xyz');
    expect(msg).toContain("isn't on Yuri's PATH");
  });
  it('is null for a command that exists, and for an absolute path that exists', () => {
    expect(missingCommand('sh')).toBeNull();
    expect(missingCommand('/bin/sh')).toBeNull();
  });
  it('explains an absolute path that does not exist', () => {
    expect(missingCommand('/nope/bin/tool')).toContain('/nope/bin/tool');
  });
});

describe('nvmNodeBin', () => {
  // Node installed only through nvm is invisible to a Finder-launched app, so every
  // `npx` MCP server died at spawn ("write EPIPE") in the packaged build.
  let nvm: string;
  const version = (v: string) => mkdirSync(path.join(nvm, 'versions', 'node', v, 'bin'), { recursive: true });
  const alias = (a: string) => { mkdirSync(path.join(nvm, 'alias'), { recursive: true }); writeFileSync(path.join(nvm, 'alias', 'default'), `${a}\n`); };
  beforeEach(() => {
    nvm = mkdtempSync(path.join(os.tmpdir(), 'yuri-nvm-'));
    for (const v of ['v22.1.0', 'v24.2.0', 'v24.16.0', 'v10.24.1']) version(v);
  });
  afterEach(() => rmSync(nvm, { recursive: true, force: true }));

  it('resolves a major-version default to the newest matching install', () => {
    alias('24');
    expect(nvmNodeBin(nvm)).toBe(path.join(nvm, 'versions', 'node', 'v24.16.0', 'bin'));
  });

  it('uses an exact default version when it is installed', () => {
    alias('v22.1.0');
    expect(nvmNodeBin(nvm)).toBe(path.join(nvm, 'versions', 'node', 'v22.1.0', 'bin'));
  });

  it('falls back to the newest install for node / lts/* / no alias', () => {
    const newest = path.join(nvm, 'versions', 'node', 'v24.16.0', 'bin');
    alias('node');
    expect(nvmNodeBin(nvm)).toBe(newest);
    alias('lts/*');
    expect(nvmNodeBin(nvm)).toBe(newest);
    rmSync(path.join(nvm, 'alias'), { recursive: true });
    expect(nvmNodeBin(nvm)).toBe(newest);
  });

  it('is null without nvm', () => {
    expect(nvmNodeBin(path.join(nvm, 'nope'))).toBeNull();
  });
});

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
