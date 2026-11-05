import { describe, expect, it } from 'vitest';
import { DEFAULT_RULES, defaultRuleKey, defaultRulesFor, folderGrant, guidanceFor, matchRule, projectScriptRules, rulesFor } from './rules';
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
  it.each([
    // Shipped read-only commands in forms that write, delete or run something (review 2026-10-31, P0).
    'rg --pre rm x .', 'rg --pre=rm x', 'grep -r x . > src/a.ts', 'cat a >> b', 'ls 2> log.txt',
    'git log --output=out.txt', 'git diff --ext-diff', 'find . -fprint f', 'find . -fprintf f %p',
    'git branch --delete --force main', 'git branch -D main', 'git branch -m a b', 'git branch new-branch',
  ])('never lets an allow rule cover %s', (command) => {
    expect(matchRule({ ...base, command, target: command }, DEFAULT_RULES)).toBeNull();
    const userAllow = rule({ pattern: command.split(' ')[0]!, source: 'user_verdict' });
    expect(matchRule({ ...base, command, target: command }, [userAllow])).toBeNull();
  });
  it.each(['rg foo src', 'grep -rn x . 2>/dev/null', 'git branch -a', 'git branch --show-current', 'git log --oneline -5', 'find . -name "*.ts"'])(
    'still allows the read-only form %s', (command) => {
      expect(matchRule({ ...base, command, target: command }, DEFAULT_RULES)?.decision).toBe('allow');
    },
  );
  it('gives a read-only specialist no free project scripts', () => {
    const ro = defaultRulesFor('readonly');
    expect(matchRule({ ...base, command: 'pnpm test', target: 'pnpm test' }, ro as any)).toBeNull();
    expect(matchRule({ ...base, command: 'pnpm test', target: 'pnpm test' }, defaultRulesFor('edits') as any)?.decision).toBe('allow');
    expect(matchRule(base, ro as any)?.decision).toBe('allow');
  });
  it('matches tool rules by tool name, exactly or by a trailing * prefix', () => {
    const req = { ...base, kind: 'connector' as const, tool: 'mcp__github__get_issue', target: '/x', paths: ['/x'], command: undefined };
    expect(matchRule(req, [rule({ kind: 'connector', pattern: 'mcp__github__get_issue', source: 'user_edit' })])?.decision).toBe('allow');
    expect(matchRule(req, [rule({ kind: 'connector', pattern: 'mcp__github__*', decision: 'deny', source: 'user_edit' })])?.decision).toBe('deny');
    expect(matchRule(req, [rule({ kind: 'connector', pattern: 'mcp__github__get', source: 'user_edit' })])).toBeNull();
  });
  it('scopes rules to every specialist or one, and keeps guidance out of matching', () => {
    const all = rule({ id: 'all', pattern: 'pnpm e2e' });
    const mine = rule({ id: 'mine', pattern: 'pnpm e2e', specialistId: 'sp_a' } as any);
    const theirs = rule({ id: 'theirs', pattern: 'pnpm e2e', specialistId: 'sp_b' } as any);
    const note = { ...rule({ id: 'note' }), kind: 'guidance' as const, pattern: 'Never touch payments' };
    expect(rulesFor([all, mine, theirs, note] as any, 'sp_a').map((r: any) => r.id)).toEqual(['all', 'mine']);
    expect(guidanceFor([all, note, { ...note, id: 'n2', pattern: 'Only for b', specialistId: 'sp_b' }] as any, 'sp_a')).toEqual(['Never touch payments']);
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

describe('switching shipped defaults off', () => {
  it('drops exactly the switched-off defaults', () => {
    const off = new Set([defaultRuleKey({ kind: 'shell', pattern: 'git log' })]);
    expect(defaultRulesFor('edits', off).some((r) => r.pattern === 'git log')).toBe(false);
    expect(defaultRulesFor('edits', off).some((r) => r.pattern === 'git status')).toBe(true);
    expect(defaultRulesFor('edits').some((r) => r.pattern === 'git log')).toBe(true);
  });
});
