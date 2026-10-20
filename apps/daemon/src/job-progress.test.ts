import { describe, expect, it } from 'vitest';
import { formatClaudeEvent, formatOpencodeMessages, AgyEventFormatter, agyArgs, agyBlockedMessage, agyCloseMessage, agyEndedBlocked, agyEnv, agyFailureMessage, agyRunFailed, jobAnnouncement, quotaError, jobSettled, LineSplitter, opencodeWebPath, sessionDigest } from './job-progress';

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
  it('is never done when the status poll failed (unknown is not idle)', () => {
    expect(jobSettled({ ...base, status: 'unknown', sawBusy: true })).toBe(false);
    expect(jobSettled({ ...base, status: 'unknown', lastAssistantCompleted: true, elapsedMs: 60_000 })).toBe(false);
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

describe('AgyEventFormatter', () => {
  const CID = '94c52dc9-3ecc-4aa7-8b1f-cad68164f53b';
  // Shapes copied from real `agy --output-format stream-json` output (spike, agy 1.4.3).
  const init = { event: 'init', conversation_id: CID, init: { cwd: '/p', model: 'gemini-3-pro', permission_mode: 'accept-edits', tools: ['read_file'] } };
  const tool = (state: string, name: string, path: string) => ({
    event: 'step_update',
    step_update: { conversation_id: CID, step_index: 2, state, step_type: 'tool', tool_name: name, tool_info: { name, parameters: { Path: path } } },
  });

  it('shows tool steps once, joins text deltas, and captures the conversation id', () => {
    const f = new AgyEventFormatter();
    const out = [
      init,
      { event: 'step_update', step_update: { conversation_id: CID, step_index: 0, state: 'DONE', step_type: 'user_input' } },
      { event: 'step_update', step_update: { conversation_id: CID, step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'Let me ' } },
      { event: 'step_update', step_update: { conversation_id: CID, step_index: 1, state: 'ACTIVE', step_type: 'agent_response', text_delta: 'look.' } },
      tool('ACTIVE', 'read_file', 'src/a.ts'),
      tool('DONE', 'read_file', 'src/a.ts'),
      { event: 'result', result: { conversation_id: CID, status: 'SUCCESS', response: 'Done.', duration_seconds: 4.2, num_turns: 1 } },
    ].flatMap((e) => f.push(e));
    expect(out).toEqual(['▸ started · gemini-3-pro', 'Let me look.', '→ read_file  src/a.ts', '■ finished in 4.2s']);
    expect(f.sessionId).toBe(CID);
    expect(f.failure).toBeNull();
  });

  it('prints the final response when nothing was streamed', () => {
    const f = new AgyEventFormatter();
    expect(f.push({ event: 'result', result: { conversation_id: CID, status: 'SUCCESS', response: 'All good.', duration_seconds: 1 } }))
      .toEqual(['All good.', '■ finished in 1.0s']);
  });

  it('reports soft-denied tools once, from the result or stderr, without failing the run', () => {
    const f = new AgyEventFormatter();
    expect(f.noteDenied('mcp')).toEqual(["agy wasn't allowed to: mcp"]);
    const out = f.push({ event: 'result', result: { conversation_id: CID, status: 'SUCCESS', response: '', duration_seconds: 2,
      denied_actions: [{ action: 'mcp', display_name: 'CallMcpTool' }, { action: 'write_file' }] } });
    expect(out).toEqual(["agy wasn't allowed to: write_file", '■ finished in 2.0s']);
    expect(f.failure).toBeNull();
  });

  it('sets failure when the result is not SUCCESS', () => {
    const f = new AgyEventFormatter();
    const out = f.push({ event: 'result', result: { conversation_id: CID, status: 'ERROR', error: 'model overloaded', duration_seconds: 3 } });
    expect(out).toEqual(['■ failed in 3.0s']);
    expect(f.failure).toBe('model overloaded');
  });

  it('ignores unknown events and malformed input', () => {
    const f = new AgyEventFormatter();
    for (const e of [null, 'x', 42, {}, { event: 'mystery', foo: 1 }, { event: 'step_update' }, { event: 'result' }]) {
      expect(() => f.push(e)).not.toThrow();
    }
  });

  it('releases held text when the stream ends without a result', () => {
    const f = new AgyEventFormatter();
    f.push({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'half a thought' } });
    expect(f.flush()).toEqual(['half a thought']);
    expect(f.flush()).toEqual([]);
  });
});

describe('agyArgs', () => {
  it('is the bare headless run, in accept-edits mode', () => {
    expect(agyArgs('do it', {})).toEqual(['-p', 'do it', '--output-format', 'stream-json', '--mode', 'accept-edits']);
  });
  it('adds model, resume and add-dir in order', () => {
    expect(agyArgs('p', { model: 'm1', resume: 'cid', addDirs: ['/a', '/b'] })).toEqual([
      '-p', 'p', '--output-format', 'stream-json', '--mode', 'accept-edits',
      '--model', 'm1', '--conversation', 'cid', '--add-dir', '/a', '--add-dir', '/b',
    ]);
  });
  it('never asks for auto mode or skipping permissions', () => {
    const a = agyArgs('p', { model: 'm', resume: 'c' });
    expect(a).not.toContain('auto');
    expect(a).not.toContain('--dangerously-skip-permissions');
  });
});

describe('agyFailureMessage', () => {
  it.each([
    ['Error: authentication required', 1, "agy isn't signed in — run `agy` once in Terminal to log in."],
    ['unknown model "x"', 1, "agy doesn't know that model — pick one from `agy models` in Settings → Agents."],
    ['spawn agy ENOENT', null, "agy isn't installed (or not on PATH)."],
    ['something else', 1, null],
    ['unknown model "x"', 2, null],
    ['', 0, null],
  ])('%s (exit %s)', (stderr, code, want) => {
    expect(agyFailureMessage(stderr, code as number | null)).toBe(want);
  });
});

describe('jobAnnouncement', () => {
  const job = { agent: 'claude', task: 'add a retry', cwd: '/p' };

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
    expect(quotaError('claude', err)).toBe('The claude CLI is out of quota on its own account (it says to retry in 15h4m36) — retrying now will not help.');
  });

  it('ignores ordinary stderr', () => {
    expect(quotaError('claude', 'Warning: 256-color support not detected.')).toBeNull();
  });
});

describe('agyCloseMessage', () => {
  const SIGN_IN = "agy isn't signed in — run `agy` once in Terminal to log in.";
  it('names sign-in from a JSON result error even on exit 0', () => {
    const f = new AgyEventFormatter();
    f.push({ event: 'result', result: { status: 'ERROR', error: 'authentication required' } });
    expect(agyCloseMessage({ stderr: '', stdoutTail: '', failure: f.failure, code: 0 })).toBe(SIGN_IN);
  });
  it('names sign-in from a plain stdout line with exit 1', () => {
    expect(agyCloseMessage({ stderr: '', stdoutTail: 'Error: authentication required', failure: null, code: 1 })).toBe(SIGN_IN);
  });
  it('names an unknown model from a result error', () => {
    const f = new AgyEventFormatter();
    f.push({ event: 'result', result: { status: 'ERROR', error: 'unknown model "zzz"' } });
    expect(agyCloseMessage({ stderr: '', stdoutTail: '', failure: f.failure, code: 0 }))
      .toBe("agy doesn't know that model — pick one from `agy models` in Settings → Agents.");
  });
  it('is null for unrecognised failures', () => {
    expect(agyCloseMessage({ stderr: 'boom', stdoutTail: '', failure: 'overloaded', code: 1 })).toBeNull();
  });
});

describe('agyRunFailed', () => {
  const ok = { code: 0, failure: null, sawResult: true, signInError: false };
  it('exit 0 with a SUCCESS result is not a failure', () => {
    expect(agyRunFailed(ok)).toBe(false);
  });
  it('a non-zero exit or a failed result is', () => {
    expect(agyRunFailed({ ...ok, code: 1 })).toBe(true);
    expect(agyRunFailed({ ...ok, code: null })).toBe(true);
    expect(agyRunFailed({ ...ok, failure: 'boom' })).toBe(true);
  });
  it('exit 0 with a sign-in error and no result event is a failure', () => {
    expect(agyRunFailed({ ...ok, sawResult: false, signInError: true })).toBe(true);
  });
  it('a sign-in mention after a SUCCESS result does not fail the run', () => {
    expect(agyRunFailed({ ...ok, signInError: true })).toBe(false);
  });
});

describe('AgyEventFormatter.sawResult', () => {
  it('is set by a result event only', () => {
    const f = new AgyEventFormatter();
    f.push({ event: 'init', init: { cwd: '/w' } });
    expect(f.sawResult).toBe(false);
    f.push({ event: 'result', result: { status: 'SUCCESS', response: 'x' } });
    expect(f.sawResult).toBe(true);
  });
});

describe('agyEnv', () => {
  it('carries the job, loopback url and bearer when the endpoint exists', () => {
    expect(agyEnv('job_1', { baseUrl: 'http://127.0.0.1:5000', token: 'tok' })).toEqual({
      YURI_AGY_JOB: 'job_1', YURI_AGY_URL: 'http://127.0.0.1:5000', YURI_AGY_TOKEN: 'tok',
    });
  });
  it('sets none of them without an endpoint, so the bridge no-ops', () => {
    expect(agyEnv('job_1', null)).toEqual({});
    expect(agyEnv('job_1', undefined)).toEqual({});
  });
});

describe('agyBlockedMessage', () => {
  it('points at the setting when the hook is not installed', () => {
    expect(agyBlockedMessage(false)).toBe("Antigravity needed to run a shell command and wasn't allowed. Turn on 'Ask me before Antigravity runs commands' in Settings → Agents, or ask me to use Claude Code or opencode instead.");
  });
  it('says it was denied or unanswered when the hook is installed', () => {
    expect(agyBlockedMessage(true, true)).toBe("Antigravity needed to run a shell command and you denied (or didn't answer) its shell command.");
  });
  it('says Yuri could not ask when no card was raised', () => {
    expect(agyBlockedMessage(true)).toBe("Antigravity was blocked from running a command and Yuri couldn't ask you (no window open / approvals unavailable).");
    expect(agyBlockedMessage(true, false)).toMatch(/couldn't ask you/);
  });
});

describe('agyEndedBlocked', () => {
  it('blocked: denied command and no result', () => {
    expect(agyEndedBlocked({ denied: ['command'], sawResult: false, noOutput: false })).toBe(true);
  });
  it('blocked: denied command and a result with no output', () => {
    expect(agyEndedBlocked({ denied: ['command'], sawResult: true, noOutput: true })).toBe(true);
  });
  it('not blocked: succeeded with output despite the denial', () => {
    expect(agyEndedBlocked({ denied: ['command'], sawResult: true, noOutput: false })).toBe(false);
  });
  it('not blocked: other tools denied only', () => {
    expect(agyEndedBlocked({ denied: ['mcp'], sawResult: false, noOutput: false })).toBe(false);
  });
});

describe('AgyEventFormatter denial tracking', () => {
  it('records denied tools and an empty result', () => {
    const f = new AgyEventFormatter();
    f.push({ event: 'result', result: { status: 'SUCCESS', response: 'Agent: No output produced.', denied_actions: [{ action: 'command' }] } });
    expect(f.deniedTools).toEqual(['command']);
    expect(f.noOutput).toBe(true);
  });
  it('a real response is output', () => {
    const f = new AgyEventFormatter();
    f.push({ event: 'result', result: { status: 'SUCCESS', response: 'Done: 3 files' } });
    expect(f.noOutput).toBe(false);
  });
});

describe('AgyEventFormatter noOutput is not a substring match', () => {
  it('a real answer mentioning "no output" is output', () => {
    const f = new AgyEventFormatter();
    f.push({ event: 'result', result: { status: 'SUCCESS', response: 'The build produced no output on stderr, so it is clean.' } });
    expect(f.noOutput).toBe(false);
  });
  it('the bare notice is no output', () => {
    const f = new AgyEventFormatter();
    f.push({ event: 'result', result: { status: 'SUCCESS', response: 'Agent: No output produced.' } });
    expect(f.noOutput).toBe(true);
  });
});
