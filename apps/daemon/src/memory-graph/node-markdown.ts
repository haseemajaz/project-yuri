import type { MemoryEntry, StoredMessage } from '@yuri/memory-engine';

export type NodeKind = 'yuri' | 'project' | 'note' | 'vault' | 'person' | 'day' | 'mem' | 'skill' | 'tip';

const KINDS = new Set<string>(['yuri', 'project', 'note', 'vault', 'person', 'day', 'mem', 'skill', 'tip']);

/** Node ids are `<kind>:<ref>`; the ref may itself contain colons (file paths), so split on the first only. */
export function parseNodeId(id: string): { kind: NodeKind; ref: string } | null {
  if (id === 'yuri') return { kind: 'yuri', ref: '' };
  const i = id.indexOf(':');
  if (i === -1) return null;
  const kind = id.slice(0, i);
  return KINDS.has(kind) ? { kind: kind as NodeKind, ref: id.slice(i + 1) } : null;
}

/** `heading` is the display text ("Oct 14" or "Recent"), not a day key, so a non-date node renders too. */
export function dayMarkdown(heading: string, summary: string | null, messages: StoredMessage[]): string {
  const lines = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => `- **${m.role === 'user' ? 'You' : 'Yuri'}:** ${m.content.replace(/\s+/g, ' ').slice(0, 400)}`);
  return [`## ${heading}\n${summary?.trim() || '_Not summarized yet._'}`, lines.length ? `## Last messages\n${lines.join('\n')}` : ''].filter(Boolean).join('\n\n');
}

export function memoryMarkdown(m: MemoryEntry): string {
  return `${m.content}\n\n---\nKind: ${m.type}${m.status ? ` · Status: ${m.status}` : ''} · Saved: ${m.timestamp.slice(0, 10)}`;
}
