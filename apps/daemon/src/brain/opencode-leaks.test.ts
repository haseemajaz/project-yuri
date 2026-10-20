import { describe, expect, it, vi } from 'vitest';
import { isLeakedYuriServer, sweepLeakedServers, type ProcInfo } from './opencode-leaks';

const REPO = '/Users/ankur/Projects/project-yuri';
const ROOTS = [REPO, '/tmp', '/private/tmp'];

const leak = (over: Partial<ProcInfo> = {}): ProcInfo => ({
  pid: 5001,
  ppid: 1,
  argv: '/opt/homebrew/bin/opencode serve --hostname=127.0.0.1 --port=54321',
  cwd: `${REPO}/apps/daemon`,
  hasConfigContentEnv: true,
  hasYuriMarker: false,
  isOtherYuriInstance: false,
  ...over,
});

/** A shared server (new style) whose instance is no longer the recorded one. */
const orphan = (over: Partial<ProcInfo> = {}): ProcInfo => ({
  pid: 6001,
  ppid: 1,
  argv: '/opt/homebrew/bin/opencode serve --hostname 127.0.0.1 --port 4196',
  cwd: '/Users/ankur',
  hasConfigContentEnv: false,
  hasYuriMarker: true,
  isOtherYuriInstance: true,
  ...over,
});

describe('isLeakedYuriServer', () => {
  it('matches the SDK leak shapes (repo cwd, temp cwd, either env flag)', () => {
    const shapes: Partial<ProcInfo>[] = [
      {},
      { argv: 'opencode serve --hostname=127.0.0.1 --port=1' },
      { cwd: `${REPO}/apps/daemon`, hasConfigContentEnv: false, hasYuriMarker: true },
      { cwd: '/private/tmp/claude-501/x/scratchpad/smoke1/cwd' },
      { cwd: '/tmp/claude-501/x/scratchpad/smoke1/cwd' },
      { cwd: REPO },
    ];
    for (const s of shapes) expect(isLeakedYuriServer(leak(s), ROOTS, null)).toBe(true);
  });

  it('leaves a user-started server alone', () => {
    const user = leak({
      ppid: 4242,
      argv: 'opencode serve --port 4096',
      hasConfigContentEnv: false,
      cwd: '/Users/ankur/work/site',
    });
    expect(isLeakedYuriServer(user, ROOTS, null)).toBe(false);
  });

  it('rejects the SDK argv when cwd is outside every root', () => {
    expect(isLeakedYuriServer(leak({ cwd: '/Users/ankur/work/site' }), ROOTS, null)).toBe(false);
    expect(isLeakedYuriServer(leak({ cwd: null }), ROOTS, null)).toBe(false);
  });

  it('uses a real path-prefix check, not startsWith', () => {
    expect(isLeakedYuriServer(leak({ cwd: `${REPO}-other/apps` }), ROOTS, null)).toBe(false);
    expect(isLeakedYuriServer(leak({ cwd: '/tmpfoo/x' }), ROOTS, null)).toBe(false);
    expect(isLeakedYuriServer(leak({ cwd: '/private/tmpfoo' }), ROOTS, null)).toBe(false);
  });

  it('requires ppid 1, an env flag and the exact argv', () => {
    expect(isLeakedYuriServer(leak({ ppid: 77 }), ROOTS, null)).toBe(false);
    expect(isLeakedYuriServer(leak({ hasConfigContentEnv: false, hasYuriMarker: false }), ROOTS, null)).toBe(false);
    expect(isLeakedYuriServer(leak({ argv: 'opencode serve --hostname=0.0.0.0 --port=1' }), ROOTS, null)).toBe(false);
    expect(isLeakedYuriServer(leak({ argv: 'opencode serve --hostname=127.0.0.1 --port=1 --x' }), ROOTS, null)).toBe(false);
  });

  it('never sweeps the current shared server', () => {
    expect(isLeakedYuriServer(leak({ pid: 900 }), ROOTS, 900)).toBe(false);
    expect(isLeakedYuriServer(leak({ pid: 901 }), ROOTS, 900)).toBe(true);
  });
});

describe('isLeakedYuriServer — orphaned shared servers', () => {
  it('matches a Yuri-marked shared server from another instance, whatever its cwd', () => {
    expect(isLeakedYuriServer(orphan(), ROOTS, null)).toBe(true);
    expect(isLeakedYuriServer(orphan({ argv: 'node /usr/local/lib/node_modules/opencode-ai/bin/opencode serve --hostname 127.0.0.1 --port 50123' }), ROOTS, 1)).toBe(true);
  });

  it('spares the current instance, keepPid, a live parent and anything without the marker', () => {
    expect(isLeakedYuriServer(orphan({ isOtherYuriInstance: false }), ROOTS, null)).toBe(false);
    expect(isLeakedYuriServer(orphan({ pid: 900 }), ROOTS, 900)).toBe(false);
    expect(isLeakedYuriServer(orphan({ ppid: 77 }), ROOTS, null)).toBe(false);
    expect(isLeakedYuriServer(orphan({ hasYuriMarker: false, isOtherYuriInstance: false }), ROOTS, null)).toBe(false);
  });

  it('never matches a user-started server, even one on Yuri\'s port', () => {
    const user = orphan({ hasYuriMarker: false, isOtherYuriInstance: false, argv: 'opencode serve --port 4196' });
    expect(isLeakedYuriServer(user, ROOTS, null)).toBe(false);
    expect(isLeakedYuriServer({ ...user, argv: 'opencode serve --hostname 127.0.0.1 --port 4196' }, ROOTS, null)).toBe(false);
  });
});

describe('sweepLeakedServers', () => {
  it('kills only the leaks, returns the count, spares keepPid', async () => {
    const procs = [leak({ pid: 1 }), leak({ pid: 2 }), leak({ pid: 3, ppid: 9 }), leak({ pid: 4 })];
    const kill = vi.fn(async () => {});
    const n = await sweepLeakedServers(async () => procs, kill, ROOTS, 4);
    expect(n).toBe(2);
    expect(kill.mock.calls.map((c) => (c as unknown[])[0])).toEqual([1, 2]);
  });

  it('survives a failing kill and a failing list', async () => {
    const kill = vi.fn(async (pid: number) => {
      if (pid === 1) throw new Error('ESRCH');
    });
    expect(await sweepLeakedServers(async () => [leak({ pid: 1 }), leak({ pid: 2 })], kill, ROOTS, null)).toBe(1);
    expect(await sweepLeakedServers(async () => { throw new Error('ps failed'); }, kill, ROOTS, null)).toBe(0);
  });
});
