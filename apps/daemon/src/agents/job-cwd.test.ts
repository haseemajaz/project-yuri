import { describe, it, expect } from 'vitest';
import { resolveJobCwd, delegateCwd } from './job-cwd';

const home = '/Users/ankur';
const tree: Record<string, string[]> = {
  '/Users/ankur/Projects': ['creamy-heaven', 'creamy', 'other_app', 'Fooo'],
  '/Users/ankur/Work': ['fooo', 'bar'],
};
const dirs = new Set<string>([
  '/Users/ankur', '/Users/ankur/Projects', '/Users/ankur/Work', '/etc',
  '/Users/ankur/Projects/creamy-heaven', '/Users/ankur/Projects/creamy', '/Users/ankur/Projects/other_app',
  '/Users/ankur/Projects/Fooo', '/Users/ankur/Work/fooo', '/Users/ankur/Work/bar',
]);
const base = {
  home,
  projectDirs: ['/Users/ankur/Projects'],
  exists: (p: string) => dirs.has(p),
  listDir: (p: string) => tree[p] ?? [],
  realpath: (p: string) => p,
};

describe('resolveJobCwd', () => {
  it('uses a given cwd that exists', () => {
    expect(resolveJobCwd({ ...base, cwd: '/Users/ankur/Work/bar', task: 'do it' })).toEqual({ cwd: '/Users/ankur/Work/bar', reason: 'given' });
  });

  it('ignores a given cwd that does not exist and falls through', () => {
    expect(resolveJobCwd({ ...base, cwd: '/nope', task: 'work on bar' }).reason).toBe('none');
  });

  it('prefers the named project over the parent path in the task', () => {
    const r = resolveJobCwd({ ...base, task: 'Scan and analyze the creamy-heaven project in /Users/ankur/Projects/' });
    expect(r).toEqual({ cwd: '/Users/ankur/Projects/creamy-heaven', reason: 'project_named' });
  });

  it('uses an absolute path in the task when no project is named', () => {
    const r = resolveJobCwd({ ...base, task: 'look at /Users/ankur/Work/bar/src/index.ts please' });
    expect(r).toEqual({ cwd: '/Users/ankur/Work/bar', reason: 'path_in_task' });
  });

  it('ignores paths outside home', () => {
    expect(resolveJobCwd({ ...base, task: 'read /etc/hosts' })).toEqual({ cwd: null, reason: 'none' });
  });

  it('returns none for an unknown project name', () => {
    expect(resolveJobCwd({ ...base, task: 'analyze zzz' })).toEqual({ cwd: null, reason: 'none' });
  });

  it('matches whole words only, case-insensitive, with - and _ as word chars', () => {
    expect(resolveJobCwd({ ...base, task: 'fix the other_app thing' }).cwd).toBe('/Users/ankur/Projects/other_app');
    expect(resolveJobCwd({ ...base, task: 'fix the OTHER_APP thing' }).cwd).toBe('/Users/ankur/Projects/other_app');
    expect(resolveJobCwd({ ...base, task: 'fix the other_apple thing' }).cwd).toBeNull();
    expect(resolveJobCwd({ ...base, task: 'the creamy-heaven-x repo' }).cwd).toBeNull();
  });

  it('longest name wins, then first projectDir', () => {
    expect(resolveJobCwd({ ...base, task: 'creamy and creamy-heaven' }).cwd).toBe('/Users/ankur/Projects/creamy-heaven');
    const r = resolveJobCwd({ ...base, projectDirs: ['/Users/ankur/Projects', '/Users/ankur/Work'], task: 'check fooo' });
    expect(r.cwd).toBe('/Users/ankur/Projects/Fooo');
    const r2 = resolveJobCwd({ ...base, projectDirs: ['/Users/ankur/Work', '/Users/ankur/Projects'], task: 'check fooo' });
    expect(r2.cwd).toBe('/Users/ankur/Work/fooo');
  });

  it('skips generic, dot and node_modules names', () => {
    const t2 = { ...tree, '/Users/ankur/Misc': ['app', 'notes', '.git', 'node_modules'] };
    const d2 = new Set([...dirs, ...['app', 'notes', '.git', 'node_modules'].map((n) => '/Users/ankur/Misc/' + n)]);
    const r = resolveJobCwd({ ...base, projectDirs: ['/Users/ankur/Misc'], exists: (p) => d2.has(p), listDir: (p) => t2[p] ?? [], task: 'write notes about the app in .git and node_modules' });
    expect(r).toEqual({ cwd: null, reason: 'none' });
  });

  it('an explicit path beats a named project outside it', () => {
    const r = resolveJobCwd({ ...base, projectDirs: ['/Users/ankur/Projects', '/Users/ankur/Work'], task: 'in /Users/ankur/Work/bar look at creamy-heaven' });
    expect(r).toEqual({ cwd: '/Users/ankur/Work/bar', reason: 'path_in_task' });
  });

  it('rejects a path whose real location is outside home', () => {
    const r = resolveJobCwd({ ...base, realpath: (p) => (p === '/Users/ankur/Work/bar' ? '/etc' : p), task: 'look at /Users/ankur/Work/bar' });
    expect(r).toEqual({ cwd: null, reason: 'none' });
  });
});

describe('delegateCwd', () => {
  const base = { task: 'tidy it', projectDirs: [] as string[], home, exists: (p: string) => dirs.has(p), listDir: () => [] as string[] };
  it('uses the model-given directory when it exists', () => {
    expect(delegateCwd({ ...base, directory: '/Users/ankur/Work/bar', sessionDir: '/Users/ankur/Projects/creamy' })).toBe('/Users/ankur/Work/bar');
  });
  it('a nonexistent directory falls back to the session directory', () => {
    expect(delegateCwd({ ...base, directory: '/nope/missing', sessionDir: '/Users/ankur/Projects/creamy' })).toBe('/Users/ankur/Projects/creamy');
  });
  it('with neither, undefined (the default workspace)', () => {
    expect(delegateCwd({ ...base, directory: '/nope', sessionDir: '/also/missing' })).toBeUndefined();
    expect(delegateCwd({ ...base })).toBeUndefined();
  });
});
