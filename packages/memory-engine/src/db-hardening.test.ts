import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { openDb, type DB } from './db';
import { ConversationStore, MAIN_CONVERSATION_ID, SEMANTIC_WINDOW_MS } from './conversation-store';
import { pruneRetention } from './retention';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 2, 12);

describe('openDb PRAGMAs (17a)', () => {
  let dir = '';
  afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

  it('a file database is WAL with NORMAL sync, a 5 s busy timeout, memory temp store and a 32 MB cache', () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-db-'));
    const db = openDb(path.join(dir, 'y.db'));
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(db.pragma('synchronous', { simple: true })).toBe(1); // NORMAL
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(db.pragma('temp_store', { simple: true })).toBe(2); // MEMORY
    expect(db.pragma('cache_size', { simple: true })).toBe(-32000);
    db.close();
  });
});

describe('indexes (17b)', () => {
  it('spend by ref, work log by specialist, awareness by kind and time', () => {
    const db = openDb(':memory:');
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all() as Array<{ name: string }>).map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(['idx_spend_ref', 'idx_work_specialist', 'idx_awareness_kind_ts']));
  });
});

describe('pruneRetention (17c)', () => {
  function seed(db: DB) {
    const spend = db.prepare("INSERT INTO spend_entries (at, day, source, agent, ref_id, label, tokens_in, tokens_out, tokens_cache) VALUES (?, '', 'think', 'opencode', 'r', 'l', 0, 0, 0)");
    spend.run(NOW - 181 * DAY); spend.run(NOW - 10 * DAY);
    const work = db.prepare("INSERT INTO work_log (id, agent, task, status, started_at) VALUES (?, 'opencode', 't', 'done', ?)");
    work.run('old', NOW - 366 * DAY); work.run('new', NOW - 10 * DAY);
    const run = db.prepare("INSERT INTO routine_runs (id, routine_id, scheduled_for, status) VALUES (?, ?, ?, 'ready')");
    // routine A: 60 runs, all older than 90 days → its newest 50 stay. routine B has 2 runs: under 50, so both stay.
    for (let i = 0; i < 60; i++) run.run(`a${i}`, 'A', NOW - (100 + i) * DAY);
    run.run('b0', 'B', NOW - 200 * DAY);
    run.run('b1', 'B', NOW - 5 * DAY);
    const kv = db.prepare('INSERT INTO kv (key, value) VALUES (?, ?)');
    kv.run('compaction_calls:2026-08-01', '3'); kv.run('compaction_calls:2026-11-01', '1');
    kv.run('awareness_samples:2026-08-01', '8'); kv.run('suggestions:2026-08-01', '3');
    kv.run('memory_extracted_until', '123');
    db.prepare('INSERT INTO vault_embed_budget (day, used) VALUES (?, ?)').run('2026-08-01', 5);
    db.prepare('INSERT INTO vault_embed_budget (day, used) VALUES (?, ?)').run('2026-11-01', 5);
  }

  it('drops old rows per table in one pass and keeps the rest', () => {
    const db = openDb(':memory:');
    seed(db);
    const r = pruneRetention(db, NOW, 'UTC');
    expect((db.prepare('SELECT COUNT(*) n FROM spend_entries').get() as any).n).toBe(1);
    expect((db.prepare("SELECT id FROM work_log").all() as any[]).map((x) => x.id)).toEqual(['new']);
    expect((db.prepare("SELECT COUNT(*) n FROM routine_runs WHERE routine_id = 'A'").get() as any).n).toBe(50);
    expect((db.prepare("SELECT id FROM routine_runs WHERE routine_id = 'A' ORDER BY scheduled_for DESC LIMIT 1").get() as any).id).toBe('a0');
    expect((db.prepare("SELECT id FROM routine_runs WHERE routine_id = 'B' ORDER BY id").all() as any[]).map((x) => x.id)).toEqual(['b0', 'b1']);
    expect((db.prepare('SELECT key FROM kv ORDER BY key').all() as any[]).map((x) => x.key)).toEqual(['compaction_calls:2026-11-01', 'memory_extracted_until']);
    expect((db.prepare('SELECT day FROM vault_embed_budget').all() as any[]).map((x) => x.day)).toEqual(['2026-11-01']);
    expect(r).toMatchObject({ spend: 1, workLog: 1, routineRuns: 10, kv: 3, vaultBudget: 1 });
  });
});

describe('searchSemantic window (17e)', () => {
  it('ranks only messages inside the semantic window; keyword search still reaches all history', () => {
    const db = openDb(':memory:');
    const store = new ConversationStore(db);
    const old = store.addMessage(MAIN_CONVERSATION_ID, 'user', 'about cats long ago', { embedding: new Float32Array([1, 0, 0]) });
    store.addMessage(MAIN_CONVERSATION_ID, 'user', 'about dogs recently', { embedding: new Float32Array([0.6, 0.8, 0]) });
    db.prepare('UPDATE messages SET ts = ? WHERE id = ?').run(Date.now() - SEMANTIC_WINDOW_MS - DAY, old);
    const hits = store.searchSemantic(new Float32Array([1, 0, 0]), 5);
    expect(hits.map((h) => h.message.content)).toEqual(['about dogs recently']);
    expect(store.searchKeyword('cats').map((m) => m.content)).toEqual(['about cats long ago']);
    expect(SEMANTIC_WINDOW_MS).toBe(180 * DAY);
  });
});
