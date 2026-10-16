import type { MemoryEntry, StoredMessage } from '@yuri/memory-engine';

export type NodeKind = 'yuri' | 'project' | 'note' | 'vault' | 'person' | 'conv' | 'mem';

const KINDS = new Set<string>(['yuri', 'project', 'note', 'vault', 'person', 'conv', 'mem']);

/** Node ids are `<kind>:<ref>`; the ref may itself contain colons (file paths), so split on the first only. */
export function parseNodeId(id: string): { kind: NodeKind; ref: string } | null {
  if (id === 'yuri') return { kind: 'yuri', ref: '' };
  const i = id.indexOf(':');
  if (i === -1) return null;
  const kind = id.slice(0, i);
  return KINDS.has(kind) ? { kind: kind as NodeKind, ref: id.slice(i + 1) } : null;
}

export function conversationMarkdown(summary: string | null, messages: StoredMessage[]): string {
  const lines = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => `- **${m.role === 'user' ? 'You' : 'Yuri'}:** ${m.content.replace(/\s+/g, ' ').slice(0, 400)}`);
  return [`## Summary\n${summary?.trim() || '_Not summarized yet._'}`, lines.length ? `## Last messages\n${lines.join('\n')}` : ''].filter(Boolean).join('\n\n');
}

export function memoryMarkdown(m: MemoryEntry): string {
  return `${m.content}\n\n---\nKind: ${m.type}${m.status ? ` · Status: ${m.status}` : ''} · Saved: ${m.timestamp.slice(0, 10)}`;
}
