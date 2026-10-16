import { addDays, localDayKey } from './day-key';

/** Unsummarized messages a partly summarized day may carry before it is recompacted for real. */
export const PARTIAL_DAY_RECOMPACT_MIN = 10;

export interface MigrationConversation {
  id: string;
  startedAt: number;
  summary: string | null;
}

/** user/assistant message rows of one conversation on one day. */
export interface MigrationMessageCount {
  conversationId: string;
  day: string;
  count: number;
}

export interface PlannedDay {
  day: string;
  summary: string | null;
  archive: boolean;
  recompact: boolean;
  messageCount: number;
}

/**
 * Decides how each past day's old conversations fold into the single thread.
 * Pure: no db, no model. Yesterday and today are left alone, since they stay live.
 */
export function planThreadMigration(i: {
  conversations: MigrationConversation[];
  counts: MigrationMessageCount[];
  today: string;
  timeZone?: string;
}): PlannedDay[] {
  const cutoff = addDays(i.today, -1);
  const tz = i.timeZone;
  const dayOf = (c: MigrationConversation) => localDayKey(c.startedAt, tz);
  const hasSummary = (s: string | null): s is string => !!s && s.trim().length > 0;

  const days = new Set<string>();
  for (const c of i.conversations) days.add(dayOf(c));
  for (const k of i.counts) days.add(k.day);

  // Any conversation without a non-empty summary, whichever day it started on.
  const summarizedIds = new Set(i.conversations.filter((c) => hasSummary(c.summary)).map((c) => c.id));

  const planned: PlannedDay[] = [];
  for (const day of [...days].filter((d) => d < cutoff).sort()) {
    const convs = i.conversations.filter((c) => dayOf(c) === day);
    const summarized = convs
      .filter((c) => hasSummary(c.summary))
      .sort((a, b) => a.startedAt - b.startedAt);
    const dayCounts = i.counts.filter((k) => k.day === day);

    const messageCount = dayCounts.reduce((sum, k) => sum + k.count, 0);
    if (summarized.length === 0) {
      planned.push({ day, summary: null, archive: false, recompact: false, messageCount });
      continue;
    }
    // Counted by the day the messages fell on: a conversation can start before midnight and run past it.
    const unsummarized = dayCounts
      .filter((k) => !summarizedIds.has(k.conversationId))
      .reduce((sum, k) => sum + k.count, 0);
    planned.push({
      day,
      summary: summarized.map((c) => (c.summary as string).trim()).join(' '),
      archive: true,
      recompact: unsummarized >= PARTIAL_DAY_RECOMPACT_MIN,
      messageCount,
    });
  }
  return planned;
}
