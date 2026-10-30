import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type DB } from './db';
import { WorkLogStore, OUTCOME_CAP } from './work-log-store';
import { SpecialistStore } from './specialist-store';
import { SpendStore } from './spend-store';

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

  it('pages specialist history with spend and filters by specialist', () => {
    const specialist = new SpecialistStore(db).create({
      name: 'Researcher', goodAt: 'Research', instructions: 'Research carefully', agent: 'claude', model: 'sonnet',
      effort: 'default', permission: 'readonly', folders: ['/tmp'], connectors: [], skills: [],
    }, 'user', 'created');
    store.record({ id: 'specialist-job', agent: 'claude', task: 'Research this', status: 'completed', outcome: 'Done', startedAt: 10, endedAt: 20, specialistId: specialist.id, brain: 'claude', model: 'sonnet' });
    new SpendStore(db).record({ at: 20, day: '2026-10-30', source: 'brain-job', agent: 'claude', refId: 'specialist-job', label: 'Research', model: 'sonnet', costUsd: 0.25, tokensIn: 10, tokensOut: 5, tokensCache: 0, specialistId: specialist.id });
    const page = store.historyPage({ specialistId: specialist.id, limit: 1 });
    expect(page).toEqual({ rows: [{ jobId: 'specialist-job', specialistId: specialist.id, specialistName: 'Researcher', task: 'Research this', status: 'completed', outcome: 'Done', brain: 'claude', model: 'sonnet', startedAt: 10, endedAt: 20, costUsd: 0.25, tokensIn: 10, tokensOut: 5, flagged: false }], hasMore: false });
    expect(store.historyPage({ specialistId: 'other' }).rows).toEqual([]);
  });

  it('round-trips flagged specialist history', () => {
    const specialist = new SpecialistStore(db).create({ name: 'Flagged', goodAt: 'Review', instructions: 'Review', agent: 'claude', model: 'sonnet', effort: 'default', permission: 'readonly', folders: [], connectors: [], skills: [] }, 'user', 'created');
    store.record({ id: 'flagged', agent: 'claude', task: 'Review', status: 'completed', startedAt: 30, specialistId: specialist.id, flagged: true });
    expect(store.historyPage().rows[0]?.flagged).toBe(true);
    expect(store.get('flagged')?.flagged).toBe(true);
  });
});
