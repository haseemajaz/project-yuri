import { describe, it, expect } from 'vitest';
import type { StoredMessage } from '@yuri/memory-engine';
import { formatRecall, MIN_COSINE, selectRecall, worthRecalling } from './proactive-recall';

const now = 100 * 86_400_000;
const msg = (id: string, conv: string, content: string, ageDays = 2): StoredMessage => ({
  id, conversationId: conv, role: 'user', content, ts: now - ageDays * 86_400_000,
});

const decision = msg('d', 'old', 'we decided to keep SQLite over Postgres for the memory engine');
const current = msg('c', 'now', 'what database did we pick for the memory engine again');
const loose = msg('l', 'old', 'something loosely related about storage tiers');
const short = msg('s', 'old', 'sqlite ok');

describe('worthRecalling', () => {
  it('skips acknowledgements', () => {
    expect(worthRecalling('okay')).toBe(false);
    expect(worthRecalling('what did we pick for storage')).toBe(true);
  });
});

describe('selectRecall', () => {
  const base = { currentConversationId: 'now', alreadyShared: new Set<string>(), now };

  it('volunteers a past message both searches agree on', () => {
    const out = selectRecall({ ...base, keyword: [decision], semantic: [{ message: decision, score: 0.6 }] });
    expect(out.map((m) => m.id)).toEqual(['d']);
  });

  it('takes a vector-only match only when it is strong', () => {
    expect(selectRecall({ ...base, keyword: [], semantic: [{ message: loose, score: MIN_COSINE - 0.01 }] })).toEqual([]);
    expect(selectRecall({ ...base, keyword: [], semantic: [{ message: loose, score: MIN_COSINE }] })).toHaveLength(1);
  });

  it('never repeats the current conversation, what was already shared, or fragments', () => {
    const out = selectRecall({
      ...base,
      alreadyShared: new Set(['d']),
      keyword: [current, decision, short],
      semantic: [{ message: current, score: 0.99 }, { message: decision, score: 0.99 }, { message: short, score: 0.99 }],
    });
    expect(out).toEqual([]);
  });
});

describe('formatRecall', () => {
  it('dates each snippet and tells her not to recite it', () => {
    const out = formatRecall([decision], now);
    expect(out).toContain('do not mention this note');
    expect(out).toContain('- (2 days ago) user: we decided to keep SQLite');
  });
});
