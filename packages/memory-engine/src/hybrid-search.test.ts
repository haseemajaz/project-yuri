import { describe, it, expect } from 'vitest';
import { fuseRankings, recencyMultiplier, RRF_K } from './hybrid-search';
import { openDb } from './db';
import { ConversationStore, MAIN_CONVERSATION_ID } from './conversation-store';

const DAY = 86_400_000;
const now = 1_000 * DAY;
const item = (id: string, ageDays = 0) => ({ id, ts: now - ageDays * DAY });

describe('recencyMultiplier', () => {
  it('is 1 for now and falls toward, never below, 0.5', () => {
    expect(recencyMultiplier(0)).toBe(1);
    expect(recencyMultiplier(30 * DAY)).toBeCloseTo(0.5 + 0.5 / Math.E);
    expect(recencyMultiplier(3650 * DAY)).toBeCloseTo(0.5);
    expect(recencyMultiplier(-5 * DAY)).toBe(1); // clock skew is not "the future"
  });
});

describe('fuseRankings', () => {
  it('ranks an item both methods found above one found by either alone', () => {
    const a = item('a'), b = item('b'), c = item('c');
    const out = fuseRankings([a, b], [c, b], 3, { now });
    expect(out[0].item.id).toBe('b');
    expect(out[0].score).toBeCloseTo(1 / (RRF_K + 2) + 1 / (RRF_K + 2));
  });

  it('lets recency break a tie, but not bury an old strong match', () => {
    const old = item('old', 365), fresh = item('fresh', 0);
    // Same rank each → recency decides.
    expect(fuseRankings([old], [fresh], 2, { now })[0].item.id).toBe('fresh');
    // A year-old item at the top of BOTH lists still beats fresh items that only
    // one method found — even the best of them.
    const kw = Array.from({ length: 5 }, (_, i) => item(`k${i}`, 0));
    const sem = Array.from({ length: 5 }, (_, i) => item(`s${i}`, 0));
    const out = fuseRankings([old, ...kw], [old, ...sem, fresh], 3, { now });
    expect(out[0].item.id).toBe('old');
  });

  it('honours weights and k', () => {
    const a = item('a'), b = item('b');
    expect(fuseRankings([a], [b], 2, { now, vecWeight: 2 })[0].item.id).toBe('b');
    expect(fuseRankings([a], [b], 1, { now })).toHaveLength(1);
  });
});

describe('ConversationStore.searchHybrid', () => {
  it('finds an exact token by keyword and a paraphrase by vector, in one list', () => {
    const store = new ConversationStore(openDb(':memory:'));
    store.ensureMain();
    const c = MAIN_CONVERSATION_ID;
    store.addMessage(c, 'user', 'the build fails with ERR_PNPM_IGNORED_BUILDS', { embedding: new Float32Array([0, 1, 0]) });
    store.addMessage(c, 'user', 'we chose SQLite for storage', { embedding: new Float32Array([1, 0, 0]) });
    store.addMessage(c, 'user', 'unrelated chatter', { embedding: new Float32Array([0, 0, 1]) });
    const hits = store.searchHybrid('ERR_PNPM_IGNORED_BUILDS', new Float32Array([0.9, 0.1, 0]), 2);
    expect(hits.map((h) => h.content).sort()).toEqual(['the build fails with ERR_PNPM_IGNORED_BUILDS', 'we chose SQLite for storage']);
  });

  it('falls back to keyword alone without a vector', () => {
    const store = new ConversationStore(openDb(':memory:'));
    store.ensureMain();
    const c = MAIN_CONVERSATION_ID;
    store.addMessage(c, 'user', 'deploy the canary');
    expect(store.searchHybrid('canary', null, 5).map((h) => h.content)).toEqual(['deploy the canary']);
  });
});
