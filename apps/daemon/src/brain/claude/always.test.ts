import { describe, it, expect } from 'vitest';
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, statSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeAllowRule, ensureClaudeSettings, persistClaudeAlways } from './always';

describe('claudeAllowRule', () => {
  it('Bash: the exact command', () => {
    expect(claudeAllowRule('Bash', { command: 'git status' })).toBe('Bash(git status)');
  });
  it('Bash: refuses multi-line, over-long, empty, or non-string commands', () => {
    expect(claudeAllowRule('Bash', { command: 'ls\nrm -rf x' })).toBeNull();
    expect(claudeAllowRule('Bash', { command: 'a'.repeat(301) })).toBeNull();
    expect(claudeAllowRule('Bash', { command: '  ' })).toBeNull();
    expect(claudeAllowRule('Bash', { command: 5 })).toBeNull();
  });
  it('Bash: refuses anything that could widen into a pattern', () => {
    for (const command of ['rm *.log', 'ls *', 'npm run:*', '(cd x && rm -rf y)', 'echo $(id)', '  git status', 'git status ', 'a?b', 'a[1]', 'a{b}', 'echo `id`'])
      expect(claudeAllowRule('Bash', { command })).toBeNull();
  });
  it('Edit/Write: absolute exact paths only, with //', () => {
    expect(claudeAllowRule('Edit', { file_path: '/a/b.ts' })).toBe('Edit(//a/b.ts)');
    expect(claudeAllowRule('Write', { file_path: '/a/b.ts' })).toBe('Write(//a/b.ts)');
    for (const file_path of ['/a/*.ts', '/a/**/x', '/app/[id]/page.tsx', '/a/b?.ts', 'src/b.ts', 'b.ts', '~/x', '/a/!b', '/a/{b}'])
      expect(claudeAllowRule('Edit', { file_path })).toBeNull();
  });
  it('Edit/Write: refuses backslashes, trailing whitespace and a trailing slash', () => {
    for (const file_path of ['/a/b\\*.ts', '/a/b\\.ts', '/a/b.ts ', '/a/b.ts\t', '/a/dir/', '/'])
      expect(claudeAllowRule('Write', { file_path })).toBeNull();
  });
  it('Edit: refuses a missing path or one with parens/newlines', () => {
    expect(claudeAllowRule('Edit', {})).toBeNull();
    expect(claudeAllowRule('Edit', { file_path: '/a/b).ts' })).toBeNull();
    expect(claudeAllowRule('Edit', { file_path: '/a/\nb' })).toBeNull();
  });
  it('MCP: never a standing rule (a whole-tool allow would cover every future call) → answered once', () => {
    expect(claudeAllowRule('mcp__yuri__x', {})).toBeNull();
    expect(claudeAllowRule('mcp__a-b__do_it', undefined)).toBeNull();
    expect(claudeAllowRule('mcp__yuri', {})).toBeNull();
    expect(claudeAllowRule('mcp__yuri__x(y)', {})).toBeNull();
  });
  it('never for sub-agents, questions or unknown tools', () => {
    for (const t of ['Agent', 'Task', 'AskUserQuestion', 'WebFetch', '']) expect(claudeAllowRule(t, { command: 'x' })).toBeNull();
    expect(claudeAllowRule('Bash', null)).toBeNull();
  });
});

describe('persistClaudeAlways', () => {
  const tmp = () => mkdtempSync(join(tmpdir(), 'yuri-always-'));

  it('creates the file 0600 (dir 0700) and appends deduped rules, keeping other keys', () => {
    const dir = join(tmp(), 'claude-brain');
    const file = join(dir, 'settings.json');
    const persist = persistClaudeAlways(file);
    expect(persist('Bash', { command: 'git status' })).toBe('saved');
    expect(persist('Bash', { command: 'git status' })).toBe('exists');
    expect(persist('Edit', { file_path: '/a/b.ts' })).toBe('saved');
    const j = JSON.parse(readFileSync(file, 'utf8'));
    expect(j.permissions.allow).toEqual(['Bash(git status)', 'Edit(//a/b.ts)']);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(readdirSync(dir)).toEqual(['settings.json']);
  });

  it('keeps other keys and existing rules', () => {
    const d = tmp();
    const file = join(d, 'settings.json');
    writeFileSync(file, JSON.stringify({ model: 'x', permissions: { allow: ['Read(src/**)'], deny: ['Bash(rm)'] } }));
    expect(persistClaudeAlways(file)('mcp__yuri__x', {})).toBe('not_exact');
    expect(persistClaudeAlways(file)('Bash', { command: 'git status' })).toBe('saved');
    const j = JSON.parse(readFileSync(file, 'utf8'));
    expect(j.model).toBe('x');
    expect(j.permissions.deny).toEqual(['Bash(rm)']);
    expect(j.permissions.allow).toEqual(['Read(src/**)', 'Bash(git status)']);
  });

  it('tightens an existing dir to 0700', () => {
    const dir = join(tmp(), 'claude-brain');
    mkdirSync(dir, { mode: 0o755 });
    chmodSync(dir, 0o755);
    expect(persistClaudeAlways(join(dir, 'settings.json'))('Bash', { command: 'ls' })).toBe('saved');
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it('writes nothing for an unrecognised shape', () => {
    const file = join(tmp(), 'settings.json');
    expect(persistClaudeAlways(file)('Task', { prompt: 'x' })).toBe('not_exact');
    expect(existsSync(file)).toBe(false);
  });

  it('never throws on an unwritable target and leaves no temp file', () => {
    const d = tmp();
    const blocker = join(d, 'blocker');
    writeFileSync(blocker, 'x');
    expect(persistClaudeAlways(join(blocker, 'sub', 'settings.json'))('Bash', { command: 'ls' })).toBe('failed');
    expect(readdirSync(d)).toEqual(['blocker']);
  });

  it('does not clobber a corrupt file', () => {
    const file = join(tmp(), 'settings.json');
    writeFileSync(file, '{not json');
    expect(persistClaudeAlways(file)('Bash', { command: 'ls' })).toBe('failed');
    expect(readFileSync(file, 'utf8')).toBe('{not json');
  });
});

describe('ensureClaudeSettings', () => {
  it('creates an empty settings file (0600, dir 0700) and leaves an existing one alone', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'yuri-always-')), 'claude-brain');
    const file = join(dir, 'settings.json');
    ensureClaudeSettings(file);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({});
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    writeFileSync(file, '{"permissions":{"allow":["Bash(ls)"]}}');
    ensureClaudeSettings(file);
    expect(JSON.parse(readFileSync(file, 'utf8')).permissions.allow).toEqual(['Bash(ls)']);
  });

  it('throws when it cannot be created', () => {
    const d = mkdtempSync(join(tmpdir(), 'yuri-always-'));
    writeFileSync(join(d, 'blocker'), 'x');
    expect(() => ensureClaudeSettings(join(d, 'blocker', 'settings.json'))).toThrow();
  });
});
