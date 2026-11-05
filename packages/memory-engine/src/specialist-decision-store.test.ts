import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, type DB } from './db';
import { SpecialistDecisionStore } from './specialist-decision-store';
import { SpendStore } from './spend-store';

describe('SpecialistDecisionStore', () => {
  let db: DB; let store: SpecialistDecisionStore;
  beforeEach(() => { db = openDb(':memory:'); store = new SpecialistDecisionStore(db); });
  const row = (at: number, extra: Record<string, unknown> = {}) => ({ at, runId: 'run', specialistId: 'sp_a', kind: 'edit' as const, target: '/work/a.ts', decision: 'allow' as const, reasonType: 'rule' as const, reason: 'ok', costUsd: null, ...extra });
  it('records and pages newest first with filters and limit clamp', () => {
    const a = store.record(row(10)); store.record(row(20, { specialistId: 'sp_b', reasonType: 'brain' }));
    expect(store.page({}).rows.map((r) => r.at)).toEqual([20, 10]);
    expect(store.page({ specialistId: 'sp_a' }).rows).toEqual([a]);
    expect(store.page({ reasonType: 'brain' }).rows[0].specialistId).toBe('sp_b');
    expect(store.page({ limit: 0 }).rows).toHaveLength(2);
  });
  it('sets and returns a verdict row', () => {
    const r = store.record(row(10));
    expect(store.setVerdict(r.id, 'wrong')?.verdict).toBe('wrong');
    expect(store.setVerdict('missing', 'wrong')).toBeNull();
  });
  it('adds, lists and deletes policy rules', () => {
    const r = store.addRule({ kind: 'shell', pattern: 'git status', decision: 'allow', source: 'user_verdict' });
    expect(store.rules()).toEqual([r]); expect(store.deleteRule(r.id)).toBe(true); expect(store.deleteRule(r.id)).toBe(false);
  });
  it('stores a rule scoped to one specialist and edits pattern, decision and scope', () => {
    const r = store.addRule({ kind: 'shell', pattern: 'pnpm test:e2e', decision: 'allow', source: 'user_edit', specialistId: 'sp_a' });
    expect(store.rules()[0]).toMatchObject({ specialistId: 'sp_a', source: 'user_edit' });
    expect(store.updateRule(r.id, { decision: 'deny', specialistId: null })).toMatchObject({ decision: 'deny', specialistId: null });
    expect(store.rules()[0]).toMatchObject({ pattern: 'pnpm test:e2e', decision: 'deny', specialistId: null });
    expect(store.updateRule('spr_missing', { decision: 'allow' })).toBeNull();
  });
  it('reads a pre-existing rule with no scope as every specialist', () => {
    const r = store.addRule({ kind: 'guidance', pattern: 'Never touch payments code', decision: 'deny', source: 'user_edit' });
    expect(store.rules()).toEqual([{ ...r, specialistId: null }]);
  });
  it('prunes decisions older than retention threshold', () => {
    store.record(row(100)); store.record(row(200));
    expect(store.prune(150, 300)).toBe(1); expect(store.page({}).rows.map((r) => r.at)).toEqual([200]);
  });
  it('accepts judge spend source', () => {
    new SpendStore(db).record({ at: 1, day: '2026-10-30', source: 'judge', agent: 'claude', refId: 'r', label: 'judge', costUsd: 0.1, tokensIn: 1, tokensOut: 2, tokensCache: 0 });
  });
});
