import { describe, it, expect } from 'vitest';
import { dayLabel } from '../thread/day-label';
import { dayMarkdown, memoryMarkdown, parseNodeId } from './node-markdown';

describe('parseNodeId', () => {
  it('splits on the first colon only', () => {
    expect(parseNodeId('note:Yuri/projects/a:b.md')).toEqual({ kind: 'note', ref: 'Yuri/projects/a:b.md' });
    expect(parseNodeId('yuri')).toEqual({ kind: 'yuri', ref: '' });
    expect(parseNodeId('bogus:x')).toBeNull();
    expect(parseNodeId('day:2026-10-14')).toEqual({ kind: 'day', ref: '2026-10-14' });
    expect(parseNodeId('conv:x')).toBeNull();
  });
});

describe('markdown for non-file nodes', () => {
  it('renders a day summary and its last messages', () => {
    const md = dayMarkdown(dayLabel('2026-10-14'), 'Talked about login', [
      { id: '1', conversationId: 'c', role: 'user', content: 'fix login', ts: Date.UTC(2026, 9, 15, 9, 0) },
      { id: '2', conversationId: 'c', role: 'tool', content: 'ignored', ts: 2 },
      { id: '3', conversationId: 'c', role: 'assistant', content: 'on it', ts: Date.UTC(2026, 9, 15, 9, 1) },
    ]);
    expect(md).toContain('## Oct 14');
    expect(md).toContain('Talked about login');
    expect(md).toContain('**You:** fix login');
    expect(md).toContain('**Yuri:** on it');
    expect(md).not.toContain('ignored');
  });
  it('renders the Recent node with no summary yet', () => {
    const md = dayMarkdown('Recent', null, [{ id: '1', conversationId: 'c', role: 'user', content: 'hi', ts: 1 }]);
    expect(md).toContain('## Recent');
    expect(md).toContain('_Not summarized yet._');
    expect(md).toContain('## Last messages');
  });
  it('omits Last messages when there are none', () => {
    expect(dayMarkdown(dayLabel('2026-10-14'), '', [])).not.toContain('## Last messages');
  });
  it('renders a memory with its kind and status', () => {
    const md = memoryMarkdown({ id: 'm', key: 'k', content: 'likes tea', timestamp: '2026-10-15T00:00:00.000Z', type: 'task', status: 'pending' });
    expect(md).toContain('likes tea');
    expect(md).toContain('Kind: task · Status: pending');
  });
});
