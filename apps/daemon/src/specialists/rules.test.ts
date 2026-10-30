import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES, folderGrant, matchRule, projectScriptRules } from './rules';
import type { JudgeRequest } from './hard-lines';

const base: JudgeRequest = {
  kind: 'shell', tool: 'Bash', target: 'git status -s', command: 'git status -s', paths: [], cwd: '/work',
};
const rule = (overrides: Partial<Parameters<typeof matchRule>[1][number]> = {}) => ({
  id: 'x', kind: 'shell' as const, pattern: 'git status', decision: 'allow' as const,
  source: 'default' as const, createdAt: 0, ...overrides,
});

describe('specialist rules', () => {
  it('ships allow and deny defaults', () => {
    expect(matchRule(base, DEFAULT_RULES)?.decision).toBe('allow');
    expect(matchRule({ ...base, kind: 'edit', target: '/work/node_modules/x', paths: ['/work/node_modules/x'] }, DEFAULT_RULES)?.decision).toBe('deny');
    expect(matchRule({ ...base, kind: 'read', target: '/tmp/x', paths: ['/tmp/x'] }, DEFAULT_RULES)?.decision).toBe('allow');
  });
  it('matches shell token prefixes without partial-token matches', () => {
    expect(matchRule(base, [rule()])).not.toBeNull();
    expect(matchRule({ ...base, command: 'git statusx', target: 'git statusx' }, [rule()])).toBeNull();
  });
  it('requires an allow rule for every compound part', () => {
    expect(matchRule({ ...base, command: 'git status; python evil.py' }, [rule()])).toBeNull();
    expect(matchRule({ ...base, command: 'git status && git diff' }, [
      rule(), rule({ id: 'diff', pattern: 'git diff' }),
    ])).not.toBeNull();
  });
  it('lets a deny on any compound part deny the request', () => {
    expect(matchRule({ ...base, command: 'git status; git push' }, [
      rule(), rule({ id: 'push', pattern: 'git push', decision: 'deny', source: 'user_verdict' }),
    ])?.decision).toBe('deny');
  });
  it('does not match find action commands with shipped or user allow rules', () => {
    const findAllow = rule({ pattern: 'find' });
    expect(matchRule({ ...base, command: 'find . -delete' }, DEFAULT_RULES)).toBeNull();
    expect(matchRule({ ...base, command: 'find . -exec rm {} \\' }, [findAllow])).toBeNull();
  });
  it('prefers user verdicts and deny wins at equal source', () => {
    const rules = [...DEFAULT_RULES, rule({ id: 'verdict', decision: 'deny', source: 'user_verdict', createdAt: 1 })];
    expect(matchRule(base, rules)?.source).toBe('user_verdict');
  });
  it('uses absolute directory prefixes for user path rules', () => {
    const userPath = rule({ kind: 'edit', pattern: '/work/node_modules', decision: 'deny' });
    expect(matchRule({ ...base, kind: 'edit', target: '/other/work/node_modules/a', paths: ['/other/work/node_modules/a'] }, [userPath])).toBeNull();
  });
  it('derives only approved project scripts', () => {
    expect(projectScriptRules('/work', () => ({ scripts: { test: 'vitest', deploy: 'ship', check: 'tsc' } })).map((row) => row.pattern)).toContain('npm run test');
  });
  it('folder grants require edits level and every real path inside folders', () => {
    const request: JudgeRequest = { ...base, kind: 'edit', paths: ['/work/a'] };
    const realpath = (value: string) => value.replace('/work/link', '/outside');
    expect(folderGrant(request, { permission: 'edits', folders: ['/work'] }, realpath)).toBe(true);
    expect(folderGrant({ ...request, paths: ['/work/link/a'] }, { permission: 'edits', folders: ['/work'] }, realpath)).toBe(false);
    expect(folderGrant(request, { permission: 'ask', folders: ['/work'] }, realpath)).toBe(false);
    expect(folderGrant({ ...request, paths: ['/work/a', '/tmp/b'] }, { permission: 'edits', folders: ['/work'] }, realpath)).toBe(false);
  });
});
