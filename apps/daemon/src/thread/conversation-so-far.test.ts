import { describe, it, expect } from 'vitest';
import type { StoredMessage } from '@yuri/memory-engine';
import { buildConversationSoFar, dayLabel, loadOlderDays, promptDialogue, type OlderDay, type OlderDaySource, type SoFarInput } from './conversation-so-far';
import { buildWorkingStateBlock } from '../system-instruction';

const Y = '2026-10-15';
const T = '2026-10-16';
const NOW = Date.parse('2026-10-16T12:00:00');
let n = 0;
const msg = (role: 'user' | 'assistant', day: string, content: string, ts?: number): StoredMessage => ({
  id: `m${++n}`,
  conversationId: 'c',
  role,
  content,
  ts: ts ?? Date.parse(`${day}T09:30:00`),
  day,
});
const u = (day: string, content: string, ts?: number) => msg('user', day, content, ts);
const a = (day: string, content: string, ts?: number) => msg('assistant', day, content, ts);
const od = (day: string, summary?: string, sessionSummaries: string[] = [], messages: StoredMessage[] = []): OlderDay => ({
  day, summary, sessionSummaries, messages,
});
const inp = (o: Partial<SoFarInput>): SoFarInput => ({ today: T, yesterday: Y, olderDays: [], recent: [], now: NOW, ...o });

describe('buildConversationSoFar', () => {
  it('puts dated summaries before the verbatim recent days, newest summary last', () => {
    const { text } = buildConversationSoFar(inp({ olderDays: [od('2026-10-12', 'A'), od('2026-10-13', 'B')], recent: [u(Y, 'yo'), a(T, 'hey')] }));
    expect(text).toContain('--- CONVERSATION SO FAR ---');
    expect(text.indexOf('Oct 12: A')).toBeLessThan(text.indexOf('Oct 13: B'));
    expect(text.indexOf('Oct 13: B')).toBeLessThan(text.indexOf('Yesterday'));
    expect(text.indexOf('Yesterday')).toBeLessThan(text.indexOf('Today'));
    expect(text).toMatch(/\[\d\d:\d\d\] You: yo/);
    expect(text).toMatch(/\[\d\d:\d\d\] Yuri: hey/);
  });

  it('drops the oldest summaries past the summary budget', () => {
    const { text } = buildConversationSoFar(inp({ summaryBudget: 60, olderDays: [od('2026-10-01', 'x'.repeat(40)), od('2026-10-02', 'keep me')] }));
    expect(text).toContain('keep me');
    expect(text).not.toContain('Oct 1:');
  });

  it('falls back to session summaries, then raw messages in the leftover raw budget', () => {
    const raw = u('2026-10-11', 'raw old');
    const { text, inContextIds } = buildConversationSoFar(inp({ olderDays: [od('2026-10-10', undefined, ['s1', 's2']), od('2026-10-11', undefined, [], [raw])] }));
    expect(text).toContain('Oct 10 (not yet summarized): s1 s2');
    expect(text).toContain('Oct 11 (not yet summarized):');
    expect(text).toContain('raw old');
    expect(inContextIds.has(raw.id)).toBe(true);
  });

  it('trims the oldest raw messages first and marks the cut; reports inContextSince and ids', () => {
    const msgs = [u(T, 'first', 1), u(T, 'x'.repeat(50), 2), u(T, 'last', 3)];
    const r = buildConversationSoFar(inp({ recent: msgs, rawBudget: 90 }));
    expect(r.text).toContain('[… 1 earlier message(s) trimmed');
    expect(r.text).not.toContain('first');
    expect(r.text).toContain('x'.repeat(50));
    expect(r.text).toContain('last');
    expect(r.inContextSince).toBe(2);
    expect(r.inContextIds.has(msgs[0].id)).toBe(false);
    expect(r.inContextIds.has(msgs[1].id)).toBe(true);
    expect(r.inContextIds.has(msgs[2].id)).toBe(true);
  });

  it('keeps a trimmed fallback-day message out of inContextIds', () => {
    const old = u('2026-10-11', 'o'.repeat(100));
    const r = buildConversationSoFar(inp({ rawBudget: 50, olderDays: [od('2026-10-11', undefined, [], [old])] }));
    expect(r.inContextIds.has(old.id)).toBe(false);
    expect(r.text).not.toContain('ooo');
  });

  it('skips empty day summaries and returns empty text when nothing exists', () => {
    const r = buildConversationSoFar(inp({ olderDays: [od('2026-10-10', '')] }));
    expect(r.text).toBe('');
    expect(r.inContextSince).toBeNull();
    expect(r.inContextIds.size).toBe(0);
  });

  it('appends the working note with its age, after everything else', () => {
    const updatedAt = NOW - 3 * 3_600_000;
    const { text } = buildConversationSoFar(inp({ recent: [u(T, 'hi')], workingNote: { text: 'building the thread', updatedAt } }));
    expect(text).toContain('WHERE WE LEFT OFF (updated 3h ago)');
    expect(text).toContain(buildWorkingStateBlock('building the thread', updatedAt, NOW));
    expect(text.indexOf('You: hi')).toBeLessThan(text.indexOf('WHERE WE LEFT OFF'));
  });

  it('keeps a huge newest message truncated instead of dropping everything', () => {
    const small = u(T, 'small old', 1);
    const huge = u(T, 'L'.repeat(100_000), 2);
    const r = buildConversationSoFar(inp({ recent: [small, huge], rawBudget: 40_000 }));
    expect(r.text).toContain('LLLL');
    expect(r.text).toContain('…');
    expect(r.text.length).toBeLessThan(40_000 + 500);
    expect(r.inContextSince).toBe(2);
    expect(r.inContextIds.has(huge.id)).toBe(true);
    expect(r.inContextIds.has(small.id)).toBe(false);
  });

  it('gives recent days the raw budget first; fallback days only get the leftover', () => {
    const recent = [u(T, 'r'.repeat(80))];
    const old = u('2026-10-11', 'old fallback');
    const tight = buildConversationSoFar(inp({ recent, rawBudget: 100, olderDays: [od('2026-10-11', undefined, [], [old])] }));
    expect(tight.text).not.toContain('old fallback');
    expect(tight.inContextIds.has(old.id)).toBe(false);
    const roomy = buildConversationSoFar(inp({ recent: [u(Y, 'yo')], olderDays: [od('2026-10-11', undefined, [], [old])] }));
    expect(roomy.text.indexOf('(not yet summarized)')).toBeGreaterThan(-1);
    expect(roomy.text.indexOf('(not yet summarized)')).toBeLessThan(roomy.text.indexOf('Yesterday'));
  });

  it('re-exports dayLabel', () => {
    expect(dayLabel('2026-10-14')).toBe('Oct 14');
  });
});

describe('promptDialogue', () => {
  it('keeps user/assistant turns spoken to her and drops overheard (passive) speech and tool rows', () => {
    const spoken = u(T, 'hi Yuri');
    const overheard = { ...u(T, 'side chat'), meta: { passive: true } };
    const tool = { ...u(T, 'tool out'), role: 'tool' as const };
    expect(promptDialogue([spoken, overheard, tool, a(T, 'hello')]).map((m) => m.content)).toEqual(['hi Yuri', 'hello']);
  });
});

describe('loadOlderDays', () => {
  const day = (k: number) => `2026-10-${String(k).padStart(2, '0')}`;
  /** A source over fixed data that records which days it was asked about. */
  function source(o: { summaries?: Record<string, string>; sessions?: Record<string, string[]>; messages?: Record<string, StoredMessage[]> }) {
    const asked: string[] = [];
    const src: OlderDaySource = {
      daySummary: (d) => { asked.push(d); return o.summaries?.[d]; },
      sessionSummaries: (d) => o.sessions?.[d] ?? [],
      messages: (d) => o.messages?.[d] ?? [],
    };
    return { src, asked };
  }
  const allOf = (days: string[], src: OlderDaySource): OlderDay[] =>
    days.map((d) => ({ day: d, summary: src.daySummary(d), sessionSummaries: src.sessionSummaries(d), messages: src.messages(d) }));

  it('stops reading older days once the summary budget is spent, with the same block as loading all', () => {
    const days = Array.from({ length: 12 }, (_, i) => day(i + 1));
    const summaries = Object.fromEntries(days.map((d) => [d, 's'.repeat(40)]));
    const { src, asked } = source({ summaries });
    const loaded = loadOlderDays(days, src, 120);
    expect(asked.length).toBeLessThan(days.length);
    const full = buildConversationSoFar(inp({ summaryBudget: 120, olderDays: allOf(days, source({ summaries }).src) }));
    expect(buildConversationSoFar(inp({ summaryBudget: 120, olderDays: loaded })).text).toBe(full.text);
    expect(loaded.map((d) => d.day)).toEqual([...loaded.map((d) => d.day)].sort());
  });

  it('reads raw rows only for at most three unsummarized days, newest first, without overheard speech', () => {
    const days = [day(5), day(6), day(7), day(8), day(9)];
    const messages = Object.fromEntries(days.map((d) => [d, [u(d, `said on ${d}`), { ...u(d, `overheard ${d}`), meta: { passive: true } }]]));
    const { src } = source({ messages });
    const loaded = loadOlderDays(days, src);
    expect(loaded.filter((d) => d.messages.length).map((d) => d.day)).toEqual([day(7), day(8), day(9)]);
    expect(loaded.flatMap((d) => d.messages).map((m) => m.content)).not.toContain(`overheard ${day(9)}`);
  });

  it('does not count a day of only overheard speech as a raw fallback day', () => {
    const days = [day(5), day(6), day(7), day(8)];
    const messages: Record<string, StoredMessage[]> = Object.fromEntries(days.map((d) => [d, [u(d, `said on ${d}`)]]));
    messages[day(8)] = [{ ...u(day(8), 'overheard'), meta: { passive: true } }];
    const loaded = loadOlderDays(days, source({ messages }).src);
    expect(loaded.filter((d) => d.messages.length).map((d) => d.day)).toEqual([day(5), day(6), day(7)]);
  });

  it('never reads raw rows for a day that has a summary or session summaries', () => {
    const asked: string[] = [];
    const src: OlderDaySource = {
      daySummary: (d) => (d === day(5) ? 'S' : d === day(6) ? '' : undefined),
      sessionSummaries: (d) => (d === day(7) ? ['sess'] : []),
      messages: (d) => { asked.push(d); return [u(d, 'x')]; },
    };
    loadOlderDays([day(5), day(6), day(7), day(8)], src);
    expect(asked).toEqual([day(8)]);
  });
});
