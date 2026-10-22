import * as fs from 'fs';
import * as path from 'path';

/**
 * The ids of the opencode sessions Yuri created, kept across daemon restarts: the shared
 * server outlives the daemon, so a job's session is still hers (and its permissions still
 * hers to handle) after a restart. Not secret, but written 0600 like the other state files.
 */
export interface OwnSessionEntry { id: string; at: number }

const FILE = 'opencode-own-sessions.json';
const MAX_ENTRIES = 500;
const MAX_AGE_MS = 7 * 24 * 60 * 60_000;

const filePath = (home: string) => path.join(home, '.yuri', FILE);

export function loadOwnSessions(home: string, now = Date.now()): OwnSessionEntry[] {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath(home), 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((e): e is OwnSessionEntry => typeof e?.id === 'string' && typeof e?.at === 'number' && now - e.at <= MAX_AGE_MS)
      .slice(-MAX_ENTRIES);
  } catch {
    return []; // missing or corrupt: nothing on record
  }
}

/** Newest 500, written via temp + rename so a crash never leaves half a file. Never throws. */
export function saveOwnSessions(home: string, entries: OwnSessionEntry[], now = Date.now()): void {
  try {
    const keep = entries.filter((e) => now - e.at <= MAX_AGE_MS).sort((a, b) => a.at - b.at).slice(-MAX_ENTRIES);
    const file = filePath(home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(keep), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
  } catch (err) {
    console.warn('[YURI:brain] could not save own-session ids:', (err as Error)?.message ?? err);
  }
}
