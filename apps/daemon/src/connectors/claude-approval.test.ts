import { describe, expect, it } from 'vitest';
import { claudeApprovalNeed, claudeApprovalOutcome, claudeJobForHint, toolApprovalNeed, withClaudeJob } from './claude-approval';

describe('claudeApprovalNeed', () => {
  const need = (t: string, i: Record<string, unknown>) => {
    const r = claudeApprovalNeed(t, i);
    if (!r.ok) throw new Error(`refused: ${r.message}`);
    return r.need;
  };

  it('Bash shows the command', () => {
    expect(need('Bash', { command: 'rm -rf build', description: 'clean' }))
      .toEqual({ kind: 'agent_shell', action: 'wants to run a command', target: 'rm -rf build', once: true });
  });

  it('Write / Edit / MultiEdit show the file', () => {
    expect(need('Write', { file_path: '/w/todo.md', content: 'x' }))
      .toEqual({ kind: 'agent_write', action: 'wants to write a file', target: '/w/todo.md', once: true });
    expect(need('Edit', { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' }))
      .toEqual({ kind: 'agent_write', action: 'wants to edit a file', target: '/w/a.ts', once: true });
    expect(need('MultiEdit', { file_path: '/w/b.ts', edits: [] }).target).toBe('/w/b.ts');
  });

  it('any other tool shows its whole input as one line of JSON, so the URL / recipient / body is visible', () => {
    expect(need('WebFetch', { url: 'https://x.test/a', prompt: 'read it' }))
      .toEqual({ kind: 'agent_tool', action: 'wants to use WebFetch', target: '{"url":"https://x.test/a","prompt":"read it"}', once: true });
    expect(need('mcp__slack__send_message', { channel: '#general', text: 'line one\nline two' }).target)
      .toBe('{"channel":"#general","text":"line one\\nline two"}');
    // A missing field falls back to the JSON too, never to a bare tool name.
    expect(need('Bash', { cmd: 'ls' })).toMatchObject({ kind: 'agent_tool', target: '{"cmd":"ls"}' });
    expect(need('Write', { file_path: 3 }).target).toBe('{"file_path":3}');
  });

  it('refuses what the card could not show in full, instead of truncating it', () => {
    const tooLong = { ok: false, message: 'That request is too long to show for approval.' };
    expect(claudeApprovalNeed('Bash', { command: 'x'.repeat(2001) })).toEqual(tooLong);
    expect(claudeApprovalNeed('Write', { file_path: `/${'d'.repeat(2001)}` })).toEqual(tooLong);
    expect(claudeApprovalNeed('WebFetch', { url: `https://x.test/${'q'.repeat(2000)}` })).toEqual(tooLong);
    expect(claudeApprovalNeed('Bash', { command: 'x'.repeat(2000) }).ok).toBe(true);
  });
});

describe('claudeApprovalOutcome', () => {
  it('once and always allow (always is never remembered)', () => {
    expect(claudeApprovalOutcome('once', false)).toEqual({ allow: true });
    expect(claudeApprovalOutcome('always', false)).toEqual({ allow: true });
  });

  it('a reject is the user, a reject at the full wait is a timeout, no window says so', () => {
    expect(claudeApprovalOutcome('reject', false)).toEqual({ allow: false, message: 'The user declined.' });
    expect(claudeApprovalOutcome('reject', true)).toEqual({ allow: false, message: 'No answer on screen in time.' });
    expect(claudeApprovalOutcome('no_window', false)).toEqual({ allow: false, message: 'No Yuri window was open to ask.' });
  });
});

describe('withClaudeJob', () => {
  const req = { id: 'yuri-conn-1', directory: '', who: 'Claude Code' };
  it('puts the job and its folder on the card', () => {
    expect(withClaudeJob(req, { id: 'job_1', task: 'add a todo', cwd: '/w' }))
      .toEqual({ ...req, directory: '/w', job: { id: 'job_1', agent: 'claude', task: 'add a todo' } });
  });
  it('leaves the card alone without a known job', () => {
    expect(withClaudeJob(req, undefined)).toBe(req);
  });
});

describe('claudeJobForHint', () => {
  const jobs = [
    { id: 'job_run', agent: 'claude', status: 'running', task: 't' },
    { id: 'job_done', agent: 'claude', status: 'done', task: 't' },
    { id: 'job_agy', agent: 'antigravity', status: 'running', task: 't' },
  ];
  it('accepts only a running Claude Code job', () => {
    expect(claudeJobForHint('job_run', jobs)?.id).toBe('job_run');
    for (const h of ['job_done', 'job_agy', 'job_nope', undefined]) expect(claudeJobForHint(h, jobs), String(h)).toBeUndefined();
  });
  it("never names her own Claude-brain job (it runs by its own bearer, not the shared one's hint)", () => {
    const brainJobs = [{ id: 'job_b', agent: 'claude', status: 'running', task: 't', viaBrain: true }];
    expect(claudeJobForHint('job_b', brainJobs)).toBeUndefined();
  });
});

describe('toolApprovalNeed', () => {
  it('uses the named shell tools, reading command or CommandLine', () => {
    expect(toolApprovalNeed('run_command', { CommandLine: 'touch x' }, ['run_command'])).toMatchObject({ ok: true, need: { kind: 'agent_shell', target: 'touch x' } });
    expect(toolApprovalNeed('Bash', { command: 'ls' }, ['run_command'])).toMatchObject({ ok: true, need: { kind: 'agent_tool' } });
  });
});
