// A read-only sqlite opener for the agents whose history lives in their own database (Antigravity,
// Hermes). OpenCode is not one of them any more: its history comes from the user's v2 service.
import Database from 'better-sqlite3'

export interface SessionDb { prepare(sql: string): { get(...args: unknown[]): unknown; all(...args: unknown[]): unknown[] }; close?(): void }

/** Null when the file is missing or unreadable (the agent never ran). */
export function openReadonlyDb(p: string): SessionDb | null {
  try {
    return new Database(p, { readonly: true, fileMustExist: true }) as unknown as SessionDb
  } catch {
    return null
  }
}
