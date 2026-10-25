import { describe, expect, it } from 'vitest';
import { claudeArgv, claudeProfileArgs } from './argv';
import { BRAIN_RUNS_DIR } from '../run-files';

const ID = '123e4567-e89b-12d3-a456-426614174000';
const after = (a: string[], f: string) => a[a.indexOf(f) + 1];
const denied = (a: string[]) => {
  const s = a.indexOf('--disallowedTools') + 1;
  const out: string[] = [];
  for (let k = s; k < a.length && !a[k].startsWith('--'); k++) out.push(a[k]);
  return out;
};
const base = { prompt: 'hi', sessionId: ID, model: { model: 'sonnet' }, profile: 'readonly' as const, mcpConfig: '/m.json', settingsFile: '/s.json' };

describe('claudeProfileArgs', () => {
  it('readonly', () => {
    const a = claudeProfileArgs('readonly', '/m.json');
    expect(after(a, '--permission-mode')).toBe('default');
    const d = denied(a);
    for (const t of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Task', 'Agent', 'AskUserQuestion']) expect(d).toContain(t);
    for (const t of ['Read', 'Grep', 'Glob']) expect(d).toContain(`${t}(/${BRAIN_RUNS_DIR}/**)`);
    expect(after(a, '--allowedTools')).toBe('mcp__yuri');
    expect(after(a, '--permission-prompt-tool')).toBe('mcp__yuri__approval_prompt');
    expect(after(a, '--mcp-config')).toBe('/m.json');
  });
  it('absolute path rules use the // form (literal)', () => {
    const d = denied(claudeProfileArgs('readonly', '/m.json', '/tmp/x/runs'));
    expect(d).toEqual(expect.arrayContaining(['Read(//tmp/x/runs/**)', 'Grep(//tmp/x/runs/**)', 'Glob(//tmp/x/runs/**)']));
  });
  it('non-summary profile without an mcp config throws', () => {
    expect(() => claudeProfileArgs('readonly', null)).toThrow();
    expect(() => claudeProfileArgs('default', null)).toThrow();
  });
  it('summary has no tools, mcp, prompt tool', () => {
    const a = claudeProfileArgs('summary', null);
    expect(a[a.indexOf('--tools') + 1]).toBe('');
    expect(a).toEqual(expect.arrayContaining(['--strict-mcp-config', '--max-turns', '1']));
    expect(a).not.toContain('--mcp-config');
    expect(a).not.toContain('--permission-prompt-tool');
  });
  it('routine-allow denies sub-agents and questions but not edits', () => {
    const d = denied(claudeProfileArgs('routine-allow', '/m.json'));
    expect(d).toEqual(expect.arrayContaining(['Task', 'Agent', 'AskUserQuestion']));
    expect(d).not.toContain('Edit');
    expect(d).not.toContain('Write');
    expect(d).toContain(`Read(/${BRAIN_RUNS_DIR}/**)`);
  });
  it('default denies only AskUserQuestion', () => {
    expect(denied(claudeProfileArgs('default', '/m.json'))).toEqual(['AskUserQuestion']);
  });
});

describe('claudeArgv', () => {
  it('fresh run', () => {
    const a = claudeArgv({ ...base, briefFile: '/b.md' });
    expect(a[0]).toBe('-p');
    expect(a.slice(-2)).toEqual(['--', 'hi']);
    expect(a).toEqual(expect.arrayContaining(['--output-format', 'stream-json', '--verbose']));
    expect(after(a, '--model')).toBe('sonnet');
    expect(after(a, '--session-id')).toBe(ID);
    expect(after(a, '--settings')).toBe('/s.json');
    expect(after(a, '--append-system-prompt-file')).toBe('/b.md');
    expect(a).not.toContain('--resume');
    expect(a).not.toContain('--bare');
    expect(a).not.toContain('--effort');
  });
  it('resume prepends the brief to the prompt and drops the file flag', () => {
    const a = claudeArgv({ ...base, resume: true, briefFile: '/b.md', briefText: 'BRIEF' });
    expect(after(a, '--resume')).toBe(ID);
    expect(a).not.toContain('--session-id');
    expect(a).not.toContain('--append-system-prompt-file');
    expect(a[a.length - 1]).toBe('BRIEF\n\n## Your task\nhi');
  });
  it('resume without a brief leaves the prompt alone', () => {
    expect(claudeArgv({ ...base, resume: true }).at(-1)).toBe('hi');
  });
  it('effort', () => {
    expect(after(claudeArgv({ ...base, model: { model: 'opus', effort: 'high' } }), '--effort')).toBe('high');
    expect(claudeArgv({ ...base, model: { model: 'opus', effort: 'default' } })).not.toContain('--effort');
  });
  it('empty model falls back to sonnet; aliases allowed', () => {
    expect(after(claudeArgv({ ...base, model: { model: '' } }), '--model')).toBe('sonnet');
    expect(after(claudeArgv({ ...base, model: { model: 'sonnet[1m]' } }), '--model')).toBe('sonnet[1m]');
  });
  it('rejects bad model and session ids', () => {
    for (const m of ['--evil', 'a b', 'x;rm', '-x']) expect(() => claudeArgv({ ...base, model: { model: m } })).toThrow();
    for (const s of ['abc', '--resume', `${ID};x`]) expect(() => claudeArgv({ ...base, sessionId: s })).toThrow();
  });
  it('a prompt starting with - sits after -- as the last element', () => {
    const a = claudeArgv({ ...base, prompt: '--dangerously-skip-permissions' });
    expect(a.at(-1)).toBe('--dangerously-skip-permissions');
    expect(a.at(-2)).toBe('--');
    expect(a.indexOf('--')).toBe(a.length - 2);
  });
});
