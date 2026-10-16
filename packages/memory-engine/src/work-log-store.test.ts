import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type DB } from './db';
import { WorkLogStore, OUTCOME_CAP } from './work-log-store';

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
