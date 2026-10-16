import { describe, it, expect } from 'vitest';
import type { StoredMessage } from '@yuri/memory-engine';
import { formatRecall, MIN_COSINE, selectRecall, worthRecalling } from './proactive-recall';

const now = 100 * 86_400_000;
const msg = (id: string, conv: string, content: string, ageDays = 2): StoredMessage => ({
  id, conversationId: conv, role: 'user', content, ts: now - ageDays * 86_400_000,
});

const decision = msg('d', 'old', 'we decided to keep SQLite over Postgres for the memory engine');
const current = msg('c', 'now', 'what database did we pick for the memory engine again', 0.1);
const loose = msg('l', 'old', 'something loosely related about storage tiers');
const short = msg('s', 'old', 'sqlite ok');

describe('worthRecalling', () => {
  it('skips acknowledgements', () => {
    expect(worthRecalling('okay')).toBe(false);
    expect(worthRecalling('what did we pick for storage')).toBe(true);
  });
});

describe('selectRecall', () => {
  const base = { inContextSince: now - 86_400_000, inContext: new Set<string>(), alreadyShared: new Set<string>(), now };

  it('volunteers a past message both searches agree on', () => {
    const out = selectRecall({ ...base, keyword: [decision], semantic: [{ message: decision, score: 0.6 }] });
    expect(out.map((m) => m.id)).toEqual(['d']);
  });

  it('takes a vector-only match only when it is strong', () => {
    expect(selectRecall({ ...base, keyword: [], semantic: [{ message: loose, score: MIN_COSINE - 0.01 }] })).toEqual([]);
    expect(selectRecall({ ...base, keyword: [], semantic: [{ message: loose, score: MIN_COSINE }] })).toHaveLength(1);
  });

  it('never repeats recent messages, what was already shared, or fragments', () => {
    const out = selectRecall({
      ...base,
      alreadyShared: new Set(['d']),
      keyword: [current, decision, short],
      semantic: [{ message: current, score: 0.99 }, { message: decision, score: 0.99 }, { message: short, score: 0.99 }],
    });
    expect(out).toEqual([]);
  });
});

describe('selectRecall context floor', () => {
  const base = { inContextSince: now - 86_400_000, inContext: new Set<string>(), alreadyShared: new Set<string>(), now };

  it('recalls archived old messages but never ones already in the prompt', () => {
    const old = msg('o', 'main', 'we decided to keep SQLite over Postgres for the memory engine', 3);
    const inPrompt = msg('p', 'main', 'we decided to keep SQLite over Postgres for the memory engine', 0.5);
    const out = selectRecall({ ...base, keyword: [old, inPrompt], semantic: [{ message: old, score: 0.9 }, { message: inPrompt, score: 0.9 }] });
    expect(out.map((m) => m.id)).toEqual(['o']);
  });

  it('skips an old message whose id is in context (raw fallback day below the floor)', () => {
    const a = msg('a', 'main', 'we decided to keep SQLite over Postgres for the memory engine', 3);
    const b = msg('b', 'main', 'we decided to keep SQLite over Postgres for the memory engine', 4);
    const out = selectRecall({ ...base, inContext: new Set(['a']), keyword: [a, b], semantic: [{ message: a, score: 0.9 }, { message: b, score: 0.9 }] });
    expect(out.map((m) => m.id)).toEqual(['b']);
  });
});

describe('formatRecall', () => {
  it('dates each snippet and tells her not to recite it', () => {
    const out = formatRecall([decision], now);
    expect(out).toContain('do not mention this note');
    expect(out).toContain('- (2 days ago) user: we decided to keep SQLite');
  });
});
