import { describe, expect, it } from 'vitest';
import { formatClaudeEvent, formatOpencodeMessages, GeminiEventFormatter, jobAnnouncement, quotaError, jobSettled, LineSplitter, opencodeWebPath, sessionDigest } from './job-progress';

describe('formatClaudeEvent', () => {
  it('shows the start, text, tool calls and their results', () => {
    expect(formatClaudeEvent({ type: 'system', subtype: 'init', model: 'claude-sonnet', cwd: '/w' })).toBe('▸ started · claude-sonnet · /w');
    expect(formatClaudeEvent({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Looking at the repo.' }, { type: 'tool_use', name: 'Read', input: { file_path: '/w/package.json' } }] },
    })).toBe('Looking at the repo.\n→ Read  /w/package.json');
    expect(formatClaudeEvent({
      type: 'user',
      message: { content: [{ type: 'tool_result', content: [{ type: 'text', text: 'ENOENT: no such file' }], is_error: true }] },
    })).toBe('✗ ENOENT: no such file');
  });

  it('marks the final result, success or failure, with its answer', () => {
    expect(formatClaudeEvent({ type: 'result', subtype: 'success', duration_ms: 4200, result: 'Done.' })).toBe('■ finished in 4.2s\n\nDone.');
    expect(formatClaudeEvent({ type: 'result', subtype: 'error_max_turns', is_error: true })).toBe('■ failed (error_max_turns)');
  });

  it('ignores events it does not know', () => {
    expect(formatClaudeEvent({ type: 'stream_event' })).toBeNull();
    expect(formatClaudeEvent(null)).toBeNull();
    expect(formatClaudeEvent({ type: 'assistant', message: { content: [{ type: 'thinking' }] } })).toBeNull();
  });

  it('keeps a tool input to one short line', () => {
    const line = formatClaudeEvent({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'x'.repeat(500) } }] } })!;
    expect(line.length).toBeLessThan(140);
  });
});

describe('LineSplitter', () => {
  it('carries a partial line over to the next chunk', () => {
    const s = new LineSplitter();
    expect(s.push('{"a":1}\n{"b"')).toEqual(['{"a":1}']);
    expect(s.push(':2}\n')).toEqual(['{"b":2}']);
    expect(s.push('{"c":3}')).toEqual([]);
    expect(s.flush()).toEqual(['{"c":3}']);
  });
});

describe('formatOpencodeMessages', () => {
  it('lists the agent text and each tool step, skipping the prompt', () => {
    const t = formatOpencodeMessages([
      { info: { role: 'user' }, parts: [{ type: 'text', text: 'the task' }] },
      { info: { role: 'assistant' }, parts: [
        { type: 'text', text: 'Checking.' },
        { type: 'tool', tool: 'bash', state: { status: 'completed', title: 'ls src' } },
        { type: 'tool', tool: 'read', state: { status: 'running', input: { filePath: '/a.ts' } } },
        { type: 'tool', tool: 'edit', state: { status: 'error', input: { filePath: '/b.ts' }, error: 'not found' } },
      ] },
    ]);
    expect(t).toBe('Checking.\n← bash  ls src\n→ read  /a.ts\n✗ edit  /b.ts — not found');
  });

  it("never shows a routine run's write grant", () => {
    const grant = `rg_${'ab'.repeat(32)}`;
    const t = formatOpencodeMessages([
      { info: { role: 'assistant' }, parts: [
        { type: 'tool', tool: 'yuri_use_connected_tool', state: { status: 'completed', input: { name: 'gmail.send', arguments: { yuri_grant: grant, to: 'a@b.c' } } } },
        { type: 'tool', tool: 'yuri_send', state: { status: 'running', input: { yuri_grant: grant } } },
        { type: 'tool', tool: 'x', state: { status: 'completed', title: `sent with ${grant}` } },
      ] },
    ]);
    expect(t).not.toContain(grant);
    expect(t).not.toContain('abab');
    expect(t).toContain('[redacted]');
    expect(t).toContain('a@b.c');
  });

  it('surfaces a message-level provider error', () => {
    expect(formatOpencodeMessages([{ info: { role: 'assistant', error: { name: 'ProviderError', data: { message: 'rate limited' } } }, parts: [] }]))
      .toBe('✗ rate limited');
  });
});

describe('jobSettled', () => {
  const base = { status: 'idle' as const, sawBusy: false, lastAssistantCompleted: false, elapsedMs: 2000 };
  it('does not treat the idle moment before it starts as done', () => {
    expect(jobSettled(base)).toBe(false);
  });
  it('is never done while busy or retrying', () => {
    expect(jobSettled({ ...base, status: 'busy', sawBusy: true })).toBe(false);
    expect(jobSettled({ ...base, status: 'retry', sawBusy: true, elapsedMs: 60_000 })).toBe(false);
  });
  it('is done once idle after running, or with a completed reply', () => {
    expect(jobSettled({ ...base, sawBusy: true })).toBe(true);
    expect(jobSettled({ ...base, lastAssistantCompleted: true })).toBe(true);
    expect(jobSettled({ ...base, status: undefined, sawBusy: true })).toBe(true);
  });
  it('gives a run too quick to catch a grace period, then calls it done', () => {
    expect(jobSettled({ ...base, elapsedMs: 16_000 })).toBe(true);
  });
});

describe('opencodeWebPath', () => {
  it('encodes the directory the way the web UI does', () => {
    // btoa('/Users/ankur/x') = 'L1VzZXJzL2Fua3VyL3g=' → padding stripped
    expect(opencodeWebPath('/Users/ankur/x', 'ses_1')).toBe('/L1VzZXJzL2Fua3VyL3g/session/ses_1');
  });
  it('uses URL-safe characters and keeps non-ASCII paths intact', () => {
    const p = opencodeWebPath('/tmp/ü?>');
    expect(p.slice(1)).toMatch(/^[A-Za-z0-9_-]+$/);
    const dir = p.slice(1).replace(/-/g, '+').replace(/_/g, '/');
    expect(Buffer.from(dir, 'base64').toString('utf8')).toBe('/tmp/ü?>');
  });
  it('falls back to the home page or the project page', () => {
    expect(opencodeWebPath()).toBe('/');
    expect(opencodeWebPath('/a')).toBe('/L2E');
  });
});

describe('sessionDigest', () => {
  const asst = (text: string, summary = false) => ({ info: { role: 'assistant', ...(summary ? { summary: true } : {}) }, parts: [{ type: 'text', text }] });
  const user = (text: string) => ({ info: { role: 'user' }, parts: [{ type: 'text', text }] });

  it('uses the final answer when the session was never compacted', () => {
    expect(sessionDigest([user('task'), asst('step'), asst('Final: 3 issues')], [{ file: 'a.ts' }, { file: 'a.ts' }, { file: 'b.ts' }]))
      .toEqual({ outcome: 'Final: 3 issues', files: ['a.ts', 'b.ts'], compacted: false });
  });

  it('prefers the latest compacted summary, plus anything said after it', () => {
    const d = sessionDigest([user('t'), asst('old summary', true), asst('more'), asst('new summary', true), asst('Done, tests pass')]);
    expect(d.compacted).toBe(true);
    expect(d.outcome).toBe('new summary\n\nThen: Done, tests pass');
  });

  it('does not repeat the summary when it is the last word', () => {
    expect(sessionDigest([asst('only summary', true)]).outcome).toBe('only summary');
  });

  it('copes with an empty or tool-only session', () => {
    expect(sessionDigest([])).toEqual({ outcome: '', files: [], compacted: false });
    expect(sessionDigest([{ info: { role: 'assistant' }, parts: [{ type: 'tool' }] }]).outcome).toBe('');
  });
});

describe('GeminiEventFormatter', () => {
  it('joins streamed text deltas into one block and shows tool steps', () => {
    const f = new GeminiEventFormatter();
    const out = [
      { type: 'init', session_id: 'abc-123', model: 'gemini-2.5-pro' },
      { type: 'message', role: 'user', content: 'fix the bug' },
      { type: 'message', role: 'assistant', content: 'Let me ', delta: true },
      { type: 'message', role: 'assistant', content: 'look at the file.', delta: true },
      { type: 'tool_use', tool_name: 'read_file', tool_id: 't1', parameters: { file_path: 'src/a.ts' } },
      { type: 'tool_result', tool_id: 't1', status: 'success', output: 'export const a = 1' },
      { type: 'message', role: 'assistant', content: 'Fixed.', delta: true },
      { type: 'result', status: 'success', stats: { duration_ms: 4200 } },
    ].flatMap((e) => f.push(e));
    expect(out).toEqual([
      '▸ started · gemini-2.5-pro',
      'Let me look at the file.',
      '→ read_file  src/a.ts',
      '← export const a = 1',
      'Fixed.',
      '■ finished in 4.2s',
    ]);
    expect(f.sessionId).toBe('abc-123');
  });

  it('marks failed tools, errors and a failed run', () => {
    const f = new GeminiEventFormatter();
    expect(f.push({ type: 'tool_result', status: 'error', error: { message: 'permission denied' } })).toEqual(['✗ permission denied']);
    expect(f.push({ type: 'error', severity: 'warning', message: 'Loop detected' })).toEqual(['! Loop detected']);
    expect(f.push({ type: 'result', status: 'error' })).toEqual(['■ failed']);
  });

  it('releases held text when the stream ends without a result', () => {
    const f = new GeminiEventFormatter();
    f.push({ type: 'message', role: 'assistant', content: 'half a thought' });
    expect(f.flush()).toEqual(['half a thought']);
    expect(f.flush()).toEqual([]);
  });
});

describe('jobAnnouncement', () => {
  const job = { agent: 'gemini', task: 'add a retry', cwd: '/p' };

  it('names the changed files and offers a review', () => {
    const t = jobAnnouncement(job, 'finished', 'done', ['src/a.ts', 'src/b.ts']);
    expect(t).toContain('Files changed (2): src/a.ts, src/b.ts');
    expect(t).toContain('git_diff');
    expect(t).toContain('never claim they passed');
  });

  it('says when git saw nothing, and leaves files out off-repo', () => {
    expect(jobAnnouncement(job, 'finished', 'x', [])).toContain('Files changed: none');
    expect(jobAnnouncement(job, 'failed', 'x', null)).not.toContain('Files changed');
    expect(jobAnnouncement(job, 'failed', 'x', null)).toContain('offer to retry');
  });
});

describe('quotaError', () => {
  it('names an exhausted quota and when to retry', () => {
    const err = "TerminalQuotaError: You have exhausted your daily quota on this model.\n  message: 'Please retry in 15h4m36.390034066s.'";
    expect(quotaError('gemini', err)).toBe('The gemini CLI is out of quota on its own account (it says to retry in 15h4m36) — retrying now will not help.');
  });

  it('ignores ordinary stderr', () => {
    expect(quotaError('gemini', 'Warning: 256-color support not detected.')).toBeNull();
  });
});
