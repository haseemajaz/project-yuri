import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type DB } from './db';
import { WorkLogStore, OUTCOME_CAP } from './work-log-store';
import { ConversationStore } from './conversation-store';

describe('WorkLogStore', () => {
  let db: DB; let store: WorkLogStore;
  beforeEach(() => { db = openDb(':memory:'); store = new WorkLogStore(db); });

  it('round-trips an entry, newest first', () => {
    store.record({ id: 'j1', agent: 'opencode', task: 'old', status: 'completed', startedAt: 1 });
    store.record({ id: 'j2', agent: 'claude', task: 'new', status: 'failed', outcome: 'boom', files: ['a.ts'], sessionId: 's', directory: '/d', startedAt: 2, endedAt: 3 });
    const [a, b] = store.recent();
    expect(a).toEqual({ id: 'j2', agent: 'claude', task: 'new', status: 'failed', outcome: 'boom', files: ['a.ts'], sessionId: 's', directory: '/d', startedAt: 2, endedAt: 3 });
    expect(b.id).toBe('j1');
    expect(b.files).toBeUndefined();
  });

  it('gets one entry by id', () => {
    store.record({ id: 'j9', agent: 'claude', task: 't', status: 'completed', sessionId: 'cs', directory: '/d', startedAt: 1 });
    expect(store.get('j9')?.sessionId).toBe('cs');
    expect(store.get('nope')).toBeUndefined();
  });

  it('replaces by id and caps the outcome', () => {
    store.record({ id: 'j1', agent: 'opencode', task: 't', status: 'running', startedAt: 1 });
    store.record({ id: 'j1', agent: 'opencode', task: 't', status: 'completed', outcome: 'x'.repeat(5000), startedAt: 1 });
    const all = store.recent(10);
    expect(all).toHaveLength(1);
    expect(all[0].status).toBe('completed');
    expect(all[0].outcome!.length).toBe(OUTCOME_CAP + 1);
  });
});

describe('ConversationStore catch-up', () => {
  let db: DB; let store: ConversationStore;
  beforeEach(() => { db = openDb(':memory:'); store = new ConversationStore(db); });

  const withMessages = (n: number) => {
    const id = store.startConversation();
    for (let i = 0; i < n; i++) store.addMessage(id, i % 2 ? 'assistant' : 'user', `m${i}`);
    return id;
  };

  it('lists conversations that never got a summary, skipping the current and tiny ones', () => {
    const orphan = withMessages(4);
    withMessages(1); // too short to be worth a summary
    const summarized = withMessages(3);
    store.endConversation(summarized, 'done');
    const current = withMessages(5);
    expect(store.listUnsummarized(5, current).map((c) => c.id)).toEqual([orphan]);
  });

  it('closes leftover orphans without touching the current conversation', () => {
    const a = withMessages(2);
    const current = withMessages(2);
    expect(store.closeOrphans(current)).toBe(1);
    const metas = store.listConversations(10);
    expect(metas.find((m) => m.id === a)!.endedAt).not.toBeNull();
    expect(metas.find((m) => m.id === current)!.endedAt).toBeNull();
  });
});
