// apps/daemon/src/thread/classify-days.ts
//
// Which days her prompt shows word for word and which it shows as summaries.

import { addDays, type DayStat } from '@yuri/memory-engine';

/**
 * Yesterday and today are raw; every earlier day is summarized. A yesterday with nothing left
 * unarchived (already compacted) has no raw rows to show, so it falls back to its summary.
 * Today is never summarized: it is still being written.
 */
export function classifyDays(stats: DayStat[], today: string): { recentDays: string[]; olderDays: string[] } {
  const yesterday = addDays(today, -1);
  const recentDays: string[] = [];
  const olderDays: string[] = [];
  for (const s of stats) {
    if (s.day > today) continue;
    if (s.day === today || (s.day === yesterday && s.unarchived > 0)) recentDays.push(s.day);
    else olderDays.push(s.day);
  }
  return { recentDays, olderDays };
}
