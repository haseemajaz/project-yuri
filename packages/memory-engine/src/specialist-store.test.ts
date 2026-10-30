import { afterEach, describe, expect, it } from 'vitest';
import { openDb, migrate, type DB } from './db';
import { SpecialistStore } from './specialist-store';
import { WorkLogStore } from './work-log-store';
import { SpendStore } from './spend-store';

const input = { name: 'Code reviewer', goodAt: 'Reviews a diff', instructions: 'Review it.', agent: 'claude' as const, model: 'sonnet', effort: 'default' as const, permission: 'readonly' as const, folders: ['/tmp/x'], connectors: [], skills: [] };
let db: DB;
afterEach(() => db?.close());
describe('SpecialistStore', () => {
  it('creates with sp_ id, initials and a version row', () => { db = openDb(':memory:'); const store = new SpecialistStore(db); const s = store.create(input, 'user', 'created'); expect(s.id).toMatch(/^sp_/); expect(s.initials).toBe('CR'); expect(store.versions(s.id)).toHaveLength(1); });
  it('persists an optional imported source on creation', () => { db = openDb(':memory:'); const store = new SpecialistStore(db); const source = { kind: 'claude-agent' as const, path: '/home/a.md', importedAt: 10, sha256: 'abc' }; const s = store.create(input, 'user', 'imported', source); expect(s.source).toEqual(source); expect(store.get(s.id)?.source).toEqual(source); expect(store.versions(s.id)[0]?.snapshot.source).toEqual(source); });
  it('list skips a corrupt row instead of failing the roster', () => { db = openDb(':memory:'); const store = new SpecialistStore(db); store.create(input, 'user', ''); const bad = store.create({ ...input, name: 'Broken' }, 'user', ''); db.prepare('UPDATE specialists SET folders_json = ? WHERE id = ?').run('{not json', bad.id); expect(store.list().map((s) => s.name)).toEqual(['Code reviewer']); });
  it('byName is case-insensitive', () => { db = openDb(':memory:'); const store = new SpecialistStore(db); store.create(input, 'user', ''); expect(store.byName('  code REVIEWER ')?.name).toBe('Code reviewer'); });
  it('refuses a duplicate name', () => { db = openDb(':memory:'); const store = new SpecialistStore(db); store.create(input, 'user', ''); expect(() => store.create(input, 'user', '')).toThrow(/name/i); });
  it('update snapshots the previous state', () => { db = openDb(':memory:'); const store = new SpecialistStore(db); const s = store.create(input, 'user', ''); store.update(s.id, { goodAt: 'new' }, 'yuri', 'tune'); const v = store.versions(s.id)[0]; expect(v.snapshot.goodAt).toBe('Reviews a diff'); expect(v.changedBy).toBe('yuri'); });
  it('work_log and spend_entries accept specialist_id, brain, model', () => { db = openDb(':memory:'); const wl = new WorkLogStore(db); wl.record({ id: 'job', agent: 'opencode', task: 'x', status: 'done', startedAt: 1, specialistId: 'sp_x', brain: 'claude', model: 'sonnet' }); new SpendStore(db).record({ at: 1, day: '2026-01-01', source: 'job', agent: 'claude', refId: 'job', label: 'x', costUsd: null, tokensIn: 0, tokensOut: 0, tokensCache: 0, specialistId: 'sp_x' }); expect(db.prepare('SELECT specialist_id, brain, model FROM work_log').get()).toEqual({ specialist_id: 'sp_x', brain: 'claude', model: 'sonnet' }); expect((db.prepare('SELECT specialist_id FROM spend_entries').get() as any).specialist_id).toBe('sp_x'); });
  it('pruneVersions drops rows older than 90 days', () => { db = openDb(':memory:'); const store = new SpecialistStore(db); const s = store.create(input, 'user', ''); db.prepare('UPDATE specialist_versions SET at = ?').run(1); expect(store.pruneVersions(90 * 86400000, 90 * 86400000 + 2)).toBe(1); expect(store.versions(s.id)).toHaveLength(0); });
  it('migrate is idempotent on the same database', () => { db = openDb(':memory:'); expect(() => migrate(db)).not.toThrow(); });
});
