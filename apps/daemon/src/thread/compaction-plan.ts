// apps/daemon/src/thread/compaction-plan.ts
//
// Which past days get compacted into summaries today. Pure: the caller supplies the
// per-day stats and how many calls were already spent, and runs the plan.

import { addDays, type DayStat } from '@yuri/memory-engine';

// Free-tier Gemini is 20 requests/day per model; compaction must leave room for the rest.
export const COMPACTION_DAILY_CAP = 5;

export interface CompactionPlanInput {
  today: string;
  stats: DayStat[];
  summaries: Array<{ day: string; recompact: boolean }>;
  rawBudget: number;
  callsUsedToday: number;
  coolingDown: boolean;
}

export interface CompactionPlan {
  /** Run order: oldest first. */
  days: string[];
  /** Newest candidate before the budget is applied; the only day allowed to rewrite state.md. */
  newestCandidate: string | null;
  earlyYesterday: boolean;
}

export function planCompaction(i: CompactionPlanInput): CompactionPlan {
  const yesterday = addDays(i.today, -1);
  const recompact = new Set(i.summaries.filter((s) => s.recompact).map((s) => s.day));
  const byDay = new Map(i.stats.map((s) => [s.day, s]));

  const candidates: string[] = [];
  const free: string[] = [];
  for (const s of i.stats) {
    if (s.day >= yesterday) continue;
    if (s.unarchived > 0 || recompact.has(s.day)) candidates.push(s.day);
    // Only tool rows left: archiving them needs no summary, so no call and no cap.
    else if (s.rawRows > 0) free.push(s.day);
  }

  const y = byDay.get(yesterday);
  const earlyYesterday =
    !!y && y.unarchived > 0 && y.dialogueChars + (byDay.get(i.today)?.dialogueChars ?? 0) > i.rawBudget;
  if (earlyYesterday) candidates.push(yesterday);

  candidates.sort();
  const newestCandidate = candidates.length ? candidates[candidates.length - 1] : null;

  const room = i.coolingDown ? 0 : Math.max(0, COMPACTION_DAILY_CAP - i.callsUsedToday);
  const chosen = room > 0 ? candidates.slice(-room) : [];
  const days = [...chosen, ...free].sort();

  return { days, newestCandidate, earlyYesterday: earlyYesterday && chosen.includes(yesterday) };
}

export function shouldApplyState(o: {
  day: string;
  newestCandidate: string | null;
  stateUpdatedAt?: number;
  dayEndMs: number;
}): boolean {
  return o.day === o.newestCandidate && (o.stateUpdatedAt === undefined || o.stateUpdatedAt < o.dayEndMs);
}
