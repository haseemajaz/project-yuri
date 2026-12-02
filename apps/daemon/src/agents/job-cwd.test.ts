import { describe, it, expect } from 'vitest';
import { resolveJobCwd, delegateCwd } from './job-cwd';

const home = '/Users/dev';
const tree: Record<string, string[]> = {
  '/Users/dev/Projects': ['creamy-heaven', 'creamy', 'other_app', 'Fooo'],
  '/Users/dev/Work': ['fooo', 'bar'],
};
const dirs = new Set<string>([
  '/Users/dev', '/Users/dev/Projects', '/Users/dev/Work', '/etc',
  '/Users/dev/Projects/creamy-heaven', '/Users/dev/Projects/creamy', '/Users/dev/Projects/other_app',
  '/Users/dev/Projects/Fooo', '/Users/dev/Work/fooo', '/Users/dev/Work/bar',
]);
const base = {
  home,
  projectDirs: ['/Users/dev/Projects'],
  exists: (p: string) => dirs.has(p),
  listDir: (p: string) => tree[p] ?? [],
  realpath: (p: string) => p,
};

describe('resolveJobCwd', () => {
  it('uses a given cwd that exists', () => {
    expect(resolveJobCwd({ ...base, cwd: '/Users/dev/Work/bar', task: 'do it' })).toEqual({ cwd: '/Users/dev/Work/bar', reason: 'given' });
  });

  it('ignores a given cwd that does not exist and falls through', () => {
    expect(resolveJobCwd({ ...base, cwd: '/nope', task: 'work on bar' }).reason).toBe('none');
  });

  it('prefers the named project over the parent path in the task', () => {
    const r = resolveJobCwd({ ...base, task: 'Scan and analyze the creamy-heaven project in /Users/dev/Projects/' });
    expect(r).toEqual({ cwd: '/Users/dev/Projects/creamy-heaven', reason: 'project_named' });
  });

  it('uses an absolute path in the task when no project is named', () => {
    const r = resolveJobCwd({ ...base, task: 'look at /Users/dev/Work/bar/src/index.ts please' });
    expect(r).toEqual({ cwd: '/Users/dev/Work/bar', reason: 'path_in_task' });
  });

  it('ignores paths outside home', () => {
    expect(resolveJobCwd({ ...base, task: 'read /etc/hosts' })).toEqual({ cwd: null, reason: 'none' });
  });

  it('returns none for an unknown project name', () => {
    expect(resolveJobCwd({ ...base, task: 'analyze zzz' })).toEqual({ cwd: null, reason: 'none' });
  });

  it('matches whole words only, case-insensitive, with - and _ as word chars', () => {
    expect(resolveJobCwd({ ...base, task: 'fix the other_app thing' }).cwd).toBe('/Users/dev/Projects/other_app');
    expect(resolveJobCwd({ ...base, task: 'fix the OTHER_APP thing' }).cwd).toBe('/Users/dev/Projects/other_app');
    expect(resolveJobCwd({ ...base, task: 'fix the other_apple thing' }).cwd).toBeNull();
    expect(resolveJobCwd({ ...base, task: 'the creamy-heaven-x repo' }).cwd).toBeNull();
  });

  it('longest name wins, then first projectDir', () => {
    expect(resolveJobCwd({ ...base, task: 'creamy and creamy-heaven' }).cwd).toBe('/Users/dev/Projects/creamy-heaven');
    const r = resolveJobCwd({ ...base, projectDirs: ['/Users/dev/Projects', '/Users/dev/Work'], task: 'check fooo' });
    expect(r.cwd).toBe('/Users/dev/Projects/Fooo');
    const r2 = resolveJobCwd({ ...base, projectDirs: ['/Users/dev/Work', '/Users/dev/Projects'], task: 'check fooo' });
    expect(r2.cwd).toBe('/Users/dev/Work/fooo');
  });

  it('skips generic, dot and node_modules names', () => {
    const t2 = { ...tree, '/Users/dev/Misc': ['app', 'notes', '.git', 'node_modules'] };
    const d2 = new Set([...dirs, ...['app', 'notes', '.git', 'node_modules'].map((n) => '/Users/dev/Misc/' + n)]);
    const r = resolveJobCwd({ ...base, projectDirs: ['/Users/dev/Misc'], exists: (p) => d2.has(p), listDir: (p) => t2[p] ?? [], task: 'write notes about the app in .git and node_modules' });
    expect(r).toEqual({ cwd: null, reason: 'none' });
  });

  it('an explicit path beats a named project outside it', () => {
    const r = resolveJobCwd({ ...base, projectDirs: ['/Users/dev/Projects', '/Users/dev/Work'], task: 'in /Users/dev/Work/bar look at creamy-heaven' });
    expect(r).toEqual({ cwd: '/Users/dev/Work/bar', reason: 'path_in_task' });
  });

  it('rejects a path whose real location is outside home', () => {
    const r = resolveJobCwd({ ...base, realpath: (p) => (p === '/Users/dev/Work/bar' ? '/etc' : p), task: 'look at /Users/dev/Work/bar' });
    expect(r).toEqual({ cwd: null, reason: 'none' });
  });
});

describe('delegateCwd', () => {
  const base = { task: 'tidy it', projectDirs: [] as string[], home, exists: (p: string) => dirs.has(p), listDir: () => [] as string[] };
  it('uses the model-given directory when it exists', () => {
    expect(delegateCwd({ ...base, directory: '/Users/dev/Work/bar', sessionDir: '/Users/dev/Projects/creamy' })).toBe('/Users/dev/Work/bar');
  });
  it('a nonexistent directory falls back to the session directory', () => {
    expect(delegateCwd({ ...base, directory: '/nope/missing', sessionDir: '/Users/dev/Projects/creamy' })).toBe('/Users/dev/Projects/creamy');
  });
  it('with neither, undefined (the default workspace)', () => {
    expect(delegateCwd({ ...base, directory: '/nope', sessionDir: '/also/missing' })).toBeUndefined();
    expect(delegateCwd({ ...base })).toBeUndefined();
  });
});
