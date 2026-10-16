import { describe, it, expect } from 'vitest';
import { conversationMarkdown, memoryMarkdown, parseNodeId } from './node-markdown';

describe('parseNodeId', () => {
  it('splits on the first colon only', () => {
    expect(parseNodeId('note:Yuri/projects/a:b.md')).toEqual({ kind: 'note', ref: 'Yuri/projects/a:b.md' });
    expect(parseNodeId('yuri')).toEqual({ kind: 'yuri', ref: '' });
    expect(parseNodeId('bogus:x')).toBeNull();
  });
});

describe('markdown for non-file nodes', () => {
  it('renders a conversation summary and its last messages', () => {
    const md = conversationMarkdown('Talked about login', [
      { id: '1', conversationId: 'c', role: 'user', content: 'fix login', ts: Date.UTC(2026, 9, 15, 9, 0) },
      { id: '2', conversationId: 'c', role: 'tool', content: 'ignored', ts: 2 },
      { id: '3', conversationId: 'c', role: 'assistant', content: 'on it', ts: Date.UTC(2026, 9, 15, 9, 1) },
    ]);
    expect(md).toContain('## Summary\nTalked about login');
    expect(md).toContain('**You:** fix login');
    expect(md).toContain('**Yuri:** on it');
    expect(md).not.toContain('ignored');
  });
  it('renders a memory with its kind and status', () => {
    const md = memoryMarkdown({ id: 'm', key: 'k', content: 'likes tea', timestamp: '2026-10-15T00:00:00.000Z', type: 'task', status: 'pending' });
    expect(md).toContain('likes tea');
    expect(md).toContain('Kind: task · Status: pending');
  });
});
