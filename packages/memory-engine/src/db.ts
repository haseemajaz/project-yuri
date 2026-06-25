import Database from 'better-sqlite3';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

export type DB = Database.Database;

/**
 * Opens (and migrates) the Yuri SQLite database. Default location is
 * ~/.yuri/yuri.db; pass an explicit path (e.g. ':memory:') for tests.
 *
 * The schema is created idempotently with CREATE TABLE IF NOT EXISTS so this is
 * safe to call on every startup. WAL mode keeps concurrent reads (UI) and writes
 * (daemon) from blocking each other.
 */
export function openDb(dbPath?: string): DB {
  const resolved = dbPath ?? path.join(os.homedir(), '.yuri', 'yuri.db');

  if (resolved !== ':memory:') {
    const dir = path.dirname(resolved);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new Database(resolved);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}

function migrate(db: DB): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      id          TEXT PRIMARY KEY,
      started_at  INTEGER NOT NULL,
      ended_at    INTEGER,
      summary     TEXT
    );

    CREATE TABLE IF NOT EXISTS messages (
      id              TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      role            TEXT NOT NULL,
      content         TEXT NOT NULL,
      ts              INTEGER NOT NULL,
      tool_name       TEXT,
      meta_json       TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id);
    CREATE INDEX IF NOT EXISTS idx_messages_ts   ON messages(ts);

    -- Full-text search over message content (keyword recall).
    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      content,
      message_id UNINDEXED
    );

    -- Semantic recall: one Float32 vector per message, stored as a BLOB.
    CREATE TABLE IF NOT EXISTS embeddings (
      message_id TEXT PRIMARY KEY,
      vector     BLOB NOT NULL,
      dims       INTEGER NOT NULL
    );

    -- Durable structured memory (facts, preferences, tasks, jobs).
    CREATE TABLE IF NOT EXISTS memories (
      id                  TEXT PRIMARY KEY,
      key                 TEXT,
      content             TEXT NOT NULL,
      kind                TEXT NOT NULL,
      status              TEXT,
      timestamp           TEXT NOT NULL,
      embedding           BLOB,
      source_conversation TEXT,
      last_used           TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_memories_kind ON memories(kind);

    -- Scheduled background tasks (survive daemon restarts).
    CREATE TABLE IF NOT EXISTS tasks (
      id              TEXT PRIMARY KEY,
      label           TEXT NOT NULL,
      kind            TEXT NOT NULL,
      every_seconds   INTEGER,
      fire_at_ms      INTEGER,
      action_json     TEXT NOT NULL,
      stop_when_json  TEXT,
      speak           INTEGER NOT NULL DEFAULT 1,
      status          TEXT NOT NULL,
      created_at      INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
  `);
}

let shared: DB | null = null;

/** Process-wide singleton DB handle (lazily opened at the default path). */
export function getDb(): DB {
  if (!shared) {
    shared = openDb();
  }
  return shared;
}
