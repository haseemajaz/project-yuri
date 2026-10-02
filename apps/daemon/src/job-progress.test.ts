import { describe, expect, it } from 'vitest';
import { formatClaudeEvent, formatOpencodeMessages, LineSplitter } from './job-progress';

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

  it('surfaces a message-level provider error', () => {
    expect(formatOpencodeMessages([{ info: { role: 'assistant', error: { name: 'ProviderError', data: { message: 'rate limited' } } }, parts: [] }]))
      .toBe('✗ rate limited');
  });
});
