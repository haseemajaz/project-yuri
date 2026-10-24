import { describe, it, expect } from 'vitest';
import type { PeriodSummary, StoredMessage } from '@yuri/memory-engine';
import { buildConversationSoFar, dayLabel, loadOlderDays, promptDialogue, type OlderDay, type OlderDaySource, type SoFarInput } from './conversation-so-far';
import { buildWorkingStateBlock } from '../system-instruction';
import { addDays } from '@yuri/memory-engine';
import { isoWeekOf, monthOf, periodLabel } from './periods';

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

  it('with no periods, the block is identical to the block without them', () => {
    const raw = u('2026-10-11', 'raw old');
    const fixtures: Partial<SoFarInput>[] = [
      { olderDays: [od('2026-10-12', 'A'), od('2026-10-13', 'B')], recent: [u(Y, 'yo'), a(T, 'hey')] },
      { summaryBudget: 60, olderDays: [od('2026-10-01', 'x'.repeat(40)), od('2026-10-02', 'keep me')] },
      { olderDays: [od('2026-10-10', undefined, ['s1', 's2']), od('2026-10-11', undefined, [], [raw])] },
      { recent: [u(T, 'first', 1), u(T, 'x'.repeat(50), 2), u(T, 'last', 3)], rawBudget: 90 },
      { olderDays: [od('2026-10-10', '')] },
      { recent: [u(T, 'hi')], workingNote: { text: 'building the thread', updatedAt: NOW - 3_600_000 } },
      { olderDays: Array.from({ length: 30 }, (_, k) => od(`2026-09-${String(k + 1).padStart(2, '0')}`, 'z'.repeat(670))), recent: [u(Y, 'yo')] },
    ];
    for (const f of fixtures) {
      const before = buildConversationSoFar(inp(f));
      const after = buildConversationSoFar(inp({ ...f, periods: [] }));
      expect(after.text).toBe(before.text);
      expect(after.inContextSince).toBe(before.inContextSince);
      expect([...after.inContextIds]).toEqual([...before.inContextIds]);
    }
  });

  it('matches the block from before week/month rows existed (golden), with no rows and with unusable ones', () => {
    // Captured from the pre-roll-up conversation-so-far.ts (git HEAD) for this input.
    const golden =
      '--- CONVERSATION SO FAR ---\nThis is one continuous conversation across sessions. Older days are summarized; ' +
      'yesterday and today are word for word. Never ask the user to repeat anything in it.\n- Oct 12: A\n- Oct 13: B\n' +
      'Oct 11 (not yet summarized):\n[09:30] You: raw old\nYesterday:\n[09:30] You: yo\nToday:\n[09:30] Yuri: hey';
    const olderDays = [
      od('2026-10-09', 'dropped by budget'), od('2026-10-10', undefined, ['s1', 's2']),
      od('2026-10-11', undefined, [], [u('2026-10-11', 'raw old')]), od('2026-10-12', 'A'), od('2026-10-13', 'B'),
    ];
    const unusable: PeriodSummary = { period: '2026-W43', kind: 'week', startDay: '2026-10-19', endDay: '2026-10-25', summary: 'later', dayCount: 7, createdAt: 1, source: 'thinker' };
    for (const periods of [undefined, [], [unusable]]) {
      const { text } = buildConversationSoFar(inp({ summaryBudget: 60, olderDays, recent: [u(Y, 'yo'), a(T, 'hey')], periods }));
      expect(text).toBe(golden);
    }
  });

  it('with periods, older weeks are shown as week lines and raw fallback days still show', () => {
    const raw = u('2026-10-14', 'raw unsummarized');
    const olderDays = [
      ...Array.from({ length: 7 }, (_, k) => od(`2026-10-${String(k + 5).padStart(2, '0')}`, 'w'.repeat(700))),
      od('2026-10-13', 'recent day'),
      od('2026-10-14', undefined, [], [raw]),
    ];
    const week: PeriodSummary = { period: '2026-W41', kind: 'week', startDay: '2026-10-05', endDay: '2026-10-11', summary: 'the week', dayCount: 7, createdAt: 1, source: 'thinker' };
    const { text, inContextIds } = buildConversationSoFar(inp({ olderDays, periods: [week], recent: [u(Y, 'yo')], summaryBudget: 2000 }));
    expect(text).toContain('- Week of Oct 5–11: the week');
    expect(text).not.toContain('www');
    expect(text).toContain('- Oct 13: recent day');
    expect(text).toContain('raw unsummarized');
    expect(inContextIds.has(raw.id)).toBe(true);
    expect(text.indexOf('Week of')).toBeLessThan(text.indexOf('Oct 13: recent'));
    expect(text.indexOf('Oct 13: recent')).toBeLessThan(text.indexOf('(not yet summarized)'));
  });

  it('shows the week that ended yesterday as its week line', () => {
    const olderDays = Array.from({ length: 6 }, (_, k) => od(`2026-10-${String(k + 5).padStart(2, '0')}`, 'd'.repeat(700)));
    const week: PeriodSummary = { period: '2026-W41', kind: 'week', startDay: '2026-10-05', endDay: '2026-10-11', summary: 'last week', dayCount: 7, createdAt: 1, source: 'thinker' };
    const { text } = buildConversationSoFar(inp({ today: '2026-10-12', yesterday: '2026-10-11', olderDays, periods: [week], recent: [u('2026-10-11', 'sunday chat')], summaryBudget: 2000 }));
    expect(text).toContain('- Week of Oct 5–11: last week');
    expect(text).not.toContain('ddd');
    expect(text).toContain('sunday chat');
  });

  it('re-exports dayLabel', () => {
    expect(dayLabel('2026-10-14')).toBe('Oct 14');
  });
});

/** Deterministic PRNG, so a failing case can be replayed by its seed. */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const TODAY = '2026-10-24';
/** 200 calendar days before yesterday: some with dialogue, summaries of mixed (often short) length, rows for most ended periods. */
function randomHistory(seed: number, o: { every?: number; len?: [number, number]; week?: number; month?: number | null; missing?: number } = {}) {
  const r = rng(seed);
  const between = ([lo, hi]: [number, number]) => lo + Math.floor(r() * (hi - lo + 1));
  const every = o.every ?? 1 + Math.floor(r() * 3);
  const len = o.len ?? (r() < 0.5 ? [20, 120] : [20, 1500]);
  const olderDays: OlderDay[] = [];
  for (let k = 200; k >= 2; k--) {
    const day = addDays(TODAY, -k);
    if (k % every !== 0) continue;
    olderDays.push(od(day, r() < 0.05 ? '' : `${day} ${'x'.repeat(between(len))}`));
  }
  const periods = new Map<string, PeriodSummary>();
  for (const d of olderDays) {
    for (const [kind, p] of [['week', isoWeekOf(d.day)], ['month', monthOf(d.day)]] as const) {
      if (p.endDay >= TODAY || periods.has(p.period) || r() < (o.missing ?? 0.15)) continue;
      const size = kind === 'week' ? o.week ?? between([100, 450]) : o.month === null ? 0 : o.month ?? between([100, 500]);
      if (size) periods.set(p.period, { ...p, kind, summary: `${p.period} ${'p'.repeat(size)}`, dayCount: 7, createdAt: 1, source: 'thinker' });
    }
  }
  return { olderDays, periods: [...periods.values()] };
}
/** Which older days the block's summary lines cover, and how many times. */
function coveredDays(text: string, olderDays: OlderDay[], periods: PeriodSummary[]): Map<string, number> {
  const count = new Map<string, number>();
  for (const line of text.split('\n').filter((l) => l.startsWith('- '))) {
    const label = line.slice(2, line.indexOf(':'));
    const p = periods.find((x) => periodLabel(x) === label);
    const hit = p ? olderDays.filter((d) => d.day >= p.startDay && d.day <= p.endDay) : olderDays.filter((d) => dayLabel(d.day) === label);
    for (const d of hit) count.set(d.day, (count.get(d.day) ?? 0) + 1);
  }
  return count;
}
const soFar = (olderDays: OlderDay[], periods?: PeriodSummary[]) =>
  buildConversationSoFar(inp({ today: TODAY, yesterday: addDays(TODAY, -1), olderDays, periods })).text;

describe('buildConversationSoFar with week and month rows', () => {
  it('covers every day the day-only block covers, each once, over mixed and short day lengths', () => {
    for (let seed = 1; seed <= 150; seed++) {
      const { olderDays, periods } = randomHistory(seed);
      const before = coveredDays(soFar(olderDays), olderDays, []);
      const after = coveredDays(soFar(olderDays, periods), olderDays, periods);
      for (const [day] of before) expect(after.has(day), `seed ${seed}: ${day}`).toBe(true);
      for (const [day, n] of after) expect(n, `seed ${seed}: ${day}`).toBe(1);
    }
  });

  it('a week line costlier than its short day lines does not cost reach (1 dialogue day in 3, 60 chars)', () => {
    const { olderDays, periods } = randomHistory(7, { every: 3, len: [60, 60], week: 450, month: null, missing: 0 });
    const before = coveredDays(soFar(olderDays), olderDays, []).size;
    const after = coveredDays(soFar(olderDays, periods), olderDays, periods).size;
    expect(before).toBeGreaterThan(60);
    expect(after).toBeGreaterThanOrEqual(before);
  });

  it('rows present but none usable: the same block as with no rows', () => {
    // Rows that end after yesterday can never be used, so the period path must reproduce the day-only block.
    const future: PeriodSummary[] = [
      { period: '2026-W44', kind: 'week', startDay: '2026-10-26', endDay: '2026-11-01', summary: 'later', dayCount: 7, createdAt: 1, source: 'thinker' },
      { period: '2026-10', kind: 'month', startDay: '2026-10-01', endDay: '2026-10-31', summary: 'this month', dayCount: 20, createdAt: 1, source: 'thinker' },
    ];
    for (let seed = 1; seed <= 60; seed++) {
      const { olderDays } = randomHistory(seed);
      expect(soFar(olderDays, future), `seed ${seed}`).toBe(soFar(olderDays));
    }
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

  it('past the summary budget reads only day summaries, with the same block as loading all', () => {
    const days = Array.from({ length: 12 }, (_, i) => day(i + 1));
    const summaries = Object.fromEntries(days.slice(4).map((d) => [d, 's'.repeat(40)]));
    const sessions = Object.fromEntries(days.map((d) => [d, ['sess']]));
    const messages = Object.fromEntries(days.map((d) => [d, [u(d, 'raw')]]));
    const asked: string[] = [];
    const src: OlderDaySource = {
      daySummary: (d) => summaries[d],
      sessionSummaries: (d) => { asked.push(`s:${d}`); return sessions[d]; },
      messages: (d) => { asked.push(`m:${d}`); return messages[d]; },
    };
    const loaded = loadOlderDays(days, src, 120);
    // Every day is listed (coverage needs the older days' summaries) ...
    expect(loaded.map((d) => d.day)).toEqual(days);
    expect(loaded.slice(4).every((d) => d.summary === 's'.repeat(40))).toBe(true);
    // ... but session summaries and raw rows are not read for days the budget cannot show.
    expect(asked.some((a) => a === `s:${day(1)}` || a.startsWith('m:'))).toBe(false);
    const full = buildConversationSoFar(inp({ summaryBudget: 120, olderDays: allOf(days, source({ summaries, sessions, messages }).src) }));
    expect(buildConversationSoFar(inp({ summaryBudget: 120, olderDays: loaded })).text).toBe(full.text);
  });

  it('past the budget stops reading day summaries at the horizon', () => {
    const days = Array.from({ length: 700 }, (_, k) => addDays('2026-10-22', k - 699));
    const asked: string[] = [];
    const src: OlderDaySource = {
      daySummary: (d) => { asked.push(d); return 's'.repeat(100); },
      sessionSummaries: () => [],
      messages: () => [],
    };
    const loaded = loadOlderDays(days, src);
    expect(loaded[0].day).toBe(addDays('2026-10-22', -500));
    expect(asked.length).toBe(501);
    expect(loaded.length).toBe(501);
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
