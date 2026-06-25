import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type DB } from './db';
import { ConversationStore } from './conversation-store';
import { PersistentMemory } from './persistent-store';
import { cosineSim, vecToBlob, blobToVec } from './embeddings';

function v(...nums: number[]): Float32Array {
  return new Float32Array(nums);
}

describe('vector math', () => {
  it('cosineSim: identical vectors = 1, orthogonal = 0', () => {
    expect(cosineSim(v(1, 0, 0), v(1, 0, 0))).toBeCloseTo(1);
    expect(cosineSim(v(1, 0), v(0, 1))).toBeCloseTo(0);
  });

  it('cosineSim: mismatched/empty lengths return 0', () => {
    expect(cosineSim(v(1, 2, 3), v(1, 2))).toBe(0);
    expect(cosineSim(v(), v())).toBe(0);
  });

  it('vecToBlob / blobToVec roundtrip preserves values', () => {
    const original = v(0.1, -0.5, 3.25, 100);
    const back = blobToVec(vecToBlob(original));
    expect(Array.from(back)).toEqual(Array.from(original));
  });
});

describe('ConversationStore', () => {
  let db: DB;
  let store: ConversationStore;

  beforeEach(() => {
    db = openDb(':memory:');
    store = new ConversationStore(db);
  });

  it('stores and retrieves messages in chronological order', () => {
    const c = store.startConversation();
    store.addMessage(c, 'user', 'hello there');
    store.addMessage(c, 'assistant', 'hi, how can I help');
    const msgs = store.getRecentMessages(c);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(msgs[0].content).toBe('hello there');
  });

  it('keyword search finds messages by token (FTS5)', () => {
    const c = store.startConversation();
    store.addMessage(c, 'user', 'I need a freelance lead for a React project');
    store.addMessage(c, 'assistant', 'sure, here is a calendar update');
    const hits = store.searchKeyword('freelance');
    expect(hits).toHaveLength(1);
    expect(hits[0].content).toContain('freelance');
  });

  it('keyword search tolerates punctuation / empty queries', () => {
    const c = store.startConversation();
    store.addMessage(c, 'user', 'meeting at 3pm?');
    expect(store.searchKeyword('???')).toEqual([]);
    expect(store.searchKeyword('meeting')).toHaveLength(1);
  });

  it('semantic search ranks by cosine similarity', () => {
    const c = store.startConversation();
    store.addMessage(c, 'user', 'about cats', { embedding: v(1, 0, 0) });
    store.addMessage(c, 'user', 'about dogs', { embedding: v(0, 1, 0) });
    const hits = store.searchSemantic(v(0.9, 0.1, 0), 2);
    expect(hits[0].message.content).toBe('about cats');
    expect(hits[0].score).toBeGreaterThan(hits[1].score);
  });

  it('endConversation records summary, surfaced by getRecentSummaries', () => {
    const c = store.startConversation();
    store.addMessage(c, 'user', 'plan my week');
    store.endConversation(c, 'Discussed weekly planning.');
    const summaries = store.getRecentSummaries(5);
    expect(summaries[0].summary).toBe('Discussed weekly planning.');
  });
});

describe('PersistentMemory (SQLite)', () => {
  let db: DB;
  let mem: PersistentMemory;

  beforeEach(() => {
    db = openDb(':memory:');
    mem = new PersistentMemory(db, { migrateLegacy: false });
  });

  it('CRUD: add, get, update status, delete', () => {
    const e = mem.addMemory('user_name', 'Ankur', 'fact');
    expect(mem.getMemories('fact')).toHaveLength(1);
    const job = mem.addMemory('job1', 'build app', 'job');
    expect(job.status).toBe('pending');
    expect(mem.updateStatus(job.id, 'active')).toBe(true);
    expect(mem.getMemories('job')[0].status).toBe('active');
    expect(mem.deleteMemory(e.id)).toBe(true);
    expect(mem.getMemories('fact')).toHaveLength(0);
  });

  it('getPreferences returns only preference entries', () => {
    mem.addMemory('p1', 'open links in Chrome', 'preference');
    mem.addMemory('f1', 'lives in Bangalore', 'fact');
    const prefs = mem.getPreferences();
    expect(prefs).toHaveLength(1);
    expect(prefs[0].content).toContain('Chrome');
  });

  it('upsertMemory dedups near-identical embeddings', () => {
    const first = mem.upsertMemory('k', 'likes coffee', 'preference', v(1, 0, 0));
    expect(first.created).toBe(true);
    const dup = mem.upsertMemory('k', 'enjoys coffee', 'preference', v(0.99, 0.01, 0));
    expect(dup.created).toBe(false);
    const distinct = mem.upsertMemory('k', 'likes tea', 'preference', v(0, 1, 0));
    expect(distinct.created).toBe(true);
    expect(mem.getPreferences()).toHaveLength(2);
  });

  it('onChange fires on mutation', () => {
    let fired = 0;
    mem.onChange = () => { fired++; };
    mem.addMemory('k', 'v', 'fact');
    expect(fired).toBe(1);
  });
});
