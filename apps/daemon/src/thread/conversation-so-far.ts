// apps/daemon/src/thread/conversation-so-far.ts
//
// The CONVERSATION SO FAR block of her system prompt: dated summaries of older days, yesterday and
// today word for word, then the working note. Pure: the caller loads the rows, this only fits them
// into the character budgets.

import { addDays, type PeriodSummary, type StoredMessage } from '@yuri/memory-engine';
import { buildWorkingStateBlock } from '../system-instruction';
import { RAW_BUDGET_CHARS, SUMMARY_BUDGET_CHARS } from '../brain/conversation-budget';
import { dayLabel } from './day-label';
import { coverageLines, summaryLine } from './summary-coverage';

export { SUMMARY_BUDGET_CHARS, RAW_BUDGET_CHARS, dayLabel };

export interface OlderDay {
  day: string;
  summary?: string;
  sessionSummaries: string[];
  messages: StoredMessage[];
}

export interface SoFarInput {
  today: string;
  yesterday: string;
  /** Every day with messages that is not shown raw, ascending. */
  olderDays: OlderDay[];
  /** Unarchived user/assistant messages of yesterday + today, ascending. */
  recent: StoredMessage[];
  workingNote?: { text?: string; updatedAt?: number };
  /** Week and month roll-ups. With none, the summaries are day lines only, exactly as before they existed. */
  periods?: PeriodSummary[];
  now: number;
  summaryBudget?: number;
  rawBudget?: number;
}

export interface SoFar {
  text: string;
  /** ts of the oldest recent message that made it into the text, or null. */
  inContextSince: number | null;
  /** id of every raw message placed in the text (recent and fallback days). */
  inContextIds: Set<string>;
}

const HEADER = [
  '--- CONVERSATION SO FAR ---',
  'This is one continuous conversation across sessions. Older days are summarized; yesterday and today are word for word. ' +
    'Never ask the user to repeat anything in it.',
].join('\n');

const hhmm = (ts: number) => new Date(ts).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
const renderMsg = (m: StoredMessage) => `[${hhmm(m.ts)}] ${m.role === 'user' ? 'You' : 'Yuri'}: ${m.content}`;
const isChat = (m: StoredMessage) => (m.role === 'user' || m.role === 'assistant') && m.content.trim().length > 0;

/**
 * Keeps items newest-first while their lines (+1 for the newline) fit; returns the kept ones oldest-first.
 * If the newest item alone is over budget, `cut` shrinks it to fit rather than dropping it (and everything
 * with it): one pasted log must never make her forget today.
 */
function fitNewest<T>(
  items: T[],
  line: (t: T) => string,
  budget: number,
  cut?: (t: T, maxLine: number) => T | null,
): { kept: T[]; used: number } {
  const kept: T[] = [];
  let used = 0;
  for (let i = items.length - 1; i >= 0; i--) {
    const cost = line(items[i]).length + 1;
    if (used + cost > budget) {
      if (!kept.length && cut) {
        const shrunk = cut(items[i], budget - 1);
        if (shrunk) {
          kept.push(shrunk);
          used += line(shrunk).length + 1;
        }
      }
      break;
    }
    used += cost;
    kept.unshift(items[i]);
  }
  return { kept, used };
}

const cutText = (s: string, max: number): string | null => (max < 2 ? null : `${s.slice(0, max - 1)}…`);
const cutMsg = (m: StoredMessage, max: number): StoredMessage | null => {
  const room = max - renderMsg({ ...m, content: '' }).length;
  const content = room < 2 ? null : cutText(m.content, room);
  return content === null ? null : { ...m, content };
};

/** Overheard speech (capturePassive) stays searchable for recall, but she was not part of it. */
const isPassive = (m: StoredMessage) => m.meta?.passive === true;

/** The rows her prompt may replay: user/assistant turns that were spoken to her. */
export function promptDialogue(messages: StoredMessage[]): StoredMessage[] {
  return messages.filter((m) => (m.role === 'user' || m.role === 'assistant') && !isPassive(m));
}

export interface OlderDaySource {
  daySummary(day: string): string | undefined;
  sessionSummaries(day: string): string[];
  messages(day: string): StoredMessage[];
}

/** Past this many unsummarized days, the leftover raw budget is long spent; compaction catches them up. */
export const MAX_RAW_FALLBACK_DAYS = 3;

/**
 * How far back (calendar days before the newest older day) day summaries are read past the summary budget.
 * 8,000 chars of month lines reach ~16 months at the 500-char target, so nothing older could be shown.
 */
export const SUMMARY_HORIZON_DAYS = 500;

/**
 * Reads the older days newest first. Until their summary lines fill the summary budget it reads each
 * day's summary, session summaries and (for at most `maxRawDays` unsummarized days) raw rows; past that
 * only the day summary, one keyed row per day back to `horizonDays` before the newest, so week/month
 * coverage can still see the older days. Session summaries and raw rows of days the budget cannot show
 * are never read.
 */
export function loadOlderDays(
  days: string[],
  src: OlderDaySource,
  summaryBudget = SUMMARY_BUDGET_CHARS,
  maxRawDays = MAX_RAW_FALLBACK_DAYS,
  horizonDays = SUMMARY_HORIZON_DAYS,
): OlderDay[] {
  const out: OlderDay[] = [];
  const horizon = days.length ? addDays(days[days.length - 1], -horizonDays) : '';
  let used = 0;
  let rawDays = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    const day = days[i];
    if (used >= summaryBudget && day < horizon) break;
    const summary = src.daySummary(day);
    if (used >= summaryBudget) {
      out.unshift({ day, summary, sessionSummaries: [], messages: [] });
      continue;
    }
    const sessionSummaries = src.sessionSummaries(day);
    const d: OlderDay = { day, summary, sessionSummaries, messages: [] };
    const line = summaryLine(d);
    if (line) used += line.length + 1;
    // Raw rows only as a last resort, for a day nothing has summarized yet.
    else if (summary === undefined && sessionSummaries.length === 0 && rawDays < maxRawDays) {
      d.messages = promptDialogue(src.messages(day));
      if (d.messages.some(isChat)) rawDays++;
    }
    out.unshift(d);
  }
  return out;
}

export function buildConversationSoFar(i: SoFarInput): SoFar {
  const summaryBudget = i.summaryBudget ?? SUMMARY_BUDGET_CHARS;
  const rawBudget = i.rawBudget ?? RAW_BUDGET_CHARS;
  const inContextIds = new Set<string>();
  const parts: string[] = [];
  let inContextSince: number | null = null;

  // 1. Older days: a day summary, else its session summaries; a day with neither is a raw fallback.
  const summaryLines: string[] = [];
  const rawFallback: OlderDay[] = [];
  for (const d of i.olderDays) {
    const line = summaryLine(d);
    if (line) summaryLines.push(line);
    else if (d.messages.some(isChat)) rawFallback.push(d);
  }
  // With week/month roll-ups, older days are covered by the finest line each share affords.
  const summaries = i.periods?.length
    ? coverageLines(i.olderDays, i.periods, summaryBudget, i.yesterday)
    : fitNewest(summaryLines, (l) => l, summaryBudget, cutText).kept;
  if (summaries.length) parts.push(summaries.join('\n'));

  // 2. Yesterday + today word for word, oldest dropped first.
  const recent = i.recent.filter(isChat);
  const { kept, used } = fitNewest(recent, renderMsg, rawBudget, cutMsg);
  if (recent.length) {
    const lines: string[] = [];
    if (kept.length < recent.length) lines.push(`[… ${recent.length - kept.length} earlier message(s) trimmed — use think to search them]`);
    // Anything not from yesterday is shown under Today, as a catch-all.
    for (const [label, day] of [['Yesterday', i.yesterday], ['Today', i.today]] as const) {
      const ofDay = kept.filter((m) => (day === i.yesterday ? m.day === day : m.day !== i.yesterday));
      if (!ofDay.length) continue;
      lines.push(`${label}:`, ...ofDay.map(renderMsg));
    }
    parts.push(lines.join('\n'));
  }
  for (const m of kept) inContextIds.add(m.id);
  inContextSince = kept.length ? kept[0].ts : null;

  // Fallback days sit between the summaries and the recent days, so the block reads oldest to newest.
  // 3. Unsummarized older days take whatever raw budget is left, newest day first.
  let left = rawBudget - used;
  const fallbackBlocks: string[] = [];
  for (const d of [...rawFallback].reverse()) {
    const fit = fitNewest(d.messages.filter(isChat), renderMsg, left);
    if (!fit.kept.length) continue;
    left -= fit.used;
    for (const m of fit.kept) inContextIds.add(m.id);
    fallbackBlocks.unshift([`${dayLabel(d.day)} (not yet summarized):`, ...fit.kept.map(renderMsg)].join('\n'));
  }
  if (fallbackBlocks.length) parts.splice(summaries.length ? 1 : 0, 0, ...fallbackBlocks);

  const body = parts.length ? [HEADER, ...parts].join('\n') : '';

  // 4. The working note goes last.
  const note = buildWorkingStateBlock(i.workingNote?.text, i.workingNote?.updatedAt, i.now);
  return { text: [body, note].filter(Boolean).join('\n\n'), inContextSince, inContextIds };
}
