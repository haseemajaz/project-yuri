// apps/daemon/src/thread/memory-updates.ts
//
// Daily compaction may ask to keep, rewrite, complete or drop the memories it was
// shown. The model only ever names ids it was given, but it can still name an old
// id twice, invent one, or try to complete a fact. Each update is checked against
// the offered set here, so a stale memory is cleaned up without ever touching one
// the compaction did not see.

import type { MemoryEntry } from '@yuri/memory-engine';

export type MemoryAction = 'keep' | 'update' | 'complete' | 'drop';

export interface MemoryUpdate {
  id: string;
  action: MemoryAction;
  content?: string;
}

export interface MemoryUpdateOps {
  complete(id: string): boolean;
  drop(id: string): boolean;
  update(id: string, content: string): Promise<boolean>;
}

export interface MemoryUpdateCounts {
  completed: number;
  updated: number;
  dropped: number;
  ignored: number;
}

const OPEN_STATUSES = new Set<NonNullable<MemoryEntry['status']>>(['pending', 'active']);

/** Open tasks/jobs (pending|active), facts and preferences created on or before dayEndMs. */
export function memoriesOfferedFor(all: MemoryEntry[], dayEndMs: number): MemoryEntry[] {
  return all.filter((m) => {
    if (!(Date.parse(m.timestamp) <= dayEndMs)) return false;
    if (m.type === 'fact' || m.type === 'preference') return true;
    return (m.type === 'task' || m.type === 'job') && m.status !== undefined && OPEN_STATUSES.has(m.status);
  });
}

/**
 * Applies the compaction's memory updates to the memories it was offered. The first
 * update for an id claims it, even if that update turns out invalid, so a second
 * one for the same id is ignored. A keep is a no-op and is never counted.
 */
export async function applyMemoryUpdates(
  updates: MemoryUpdate[],
  offered: MemoryEntry[],
  ops: MemoryUpdateOps,
): Promise<MemoryUpdateCounts> {
  const byId = new Map(offered.map((m) => [m.id, m]));
  const claimed = new Set<string>();
  const counts: MemoryUpdateCounts = { completed: 0, updated: 0, dropped: 0, ignored: 0 };

  for (const u of updates) {
    const memory = byId.get(u.id);
    if (u.action === 'keep') {
      if (memory) claimed.add(u.id);
      continue;
    }
    if (!memory || claimed.has(u.id)) {
      counts.ignored++;
      continue;
    }
    claimed.add(u.id);

    if (u.action === 'drop') {
      if (ops.drop(u.id)) counts.dropped++;
      else counts.ignored++;
    } else if (u.action === 'complete') {
      if ((memory.type !== 'task' && memory.type !== 'job') || !ops.complete(u.id)) counts.ignored++;
      else counts.completed++;
    } else if (u.action === 'update') {
      const content = (u.content ?? '').trim();
      if (!content || content === memory.content.trim()) counts.ignored++;
      else if (await ops.update(u.id, content)) counts.updated++;
      else counts.ignored++;
    } else {
      counts.ignored++;
    }
  }

  return counts;
}
