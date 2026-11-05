import type { DB } from './db';
import { localDayKey } from './day-key';

const DAY = 86_400_000;

/** How long each never-pruned table keeps its rows (the 2026-11-02 DB audit). The Activity log
 *  (7 d), awareness (30 d) and specialist decisions (90 d) keep their own prunes. */
export const RETENTION = {
  spendMs: 180 * DAY,
  workLogMs: 365 * DAY,
  routineRunsMs: 90 * DAY,
  /** A routine keeps at least its newest runs, however old, so its history never reads empty. */
  routineRunsKeep: 50,
  /** Day-keyed counters (`compaction_calls:<day>`, `awareness_samples:<day>`, `suggestions:<day>`)
   *  and the vault embed budget: only today's matters; two months is generous. */
  dayCountersMs: 60 * DAY,
} as const;

/** Day-keyed kv counters, by prefix. Only these are ever deleted from kv. */
const DAY_COUNTER_PREFIXES = ['compaction_calls:', 'awareness_samples:', 'suggestions:'];

export interface RetentionCounts { spend: number; workLog: number; routineRuns: number; kv: number; vaultBudget: number }

/** One transaction, so a crash never leaves half a prune. Rows deleted per table. */
export function pruneRetention(db: DB, now: number = Date.now(), timeZone?: string): RetentionCounts {
  const cutoffDay = localDayKey(now - RETENTION.dayCountersMs, timeZone);
  return db.transaction((): RetentionCounts => ({
    spend: db.prepare('DELETE FROM spend_entries WHERE at < ?').run(now - RETENTION.spendMs).changes,
    workLog: db.prepare('DELETE FROM work_log WHERE started_at < ?').run(now - RETENTION.workLogMs).changes,
    routineRuns: db.prepare(
      `DELETE FROM routine_runs WHERE scheduled_for < ? AND id NOT IN (
         SELECT r2.id FROM routine_runs r2 WHERE r2.routine_id = routine_runs.routine_id
         ORDER BY r2.scheduled_for DESC LIMIT ?
       )`,
    ).run(now - RETENTION.routineRunsMs, RETENTION.routineRunsKeep).changes,
    // Day keys are YYYY-MM-DD, so they compare as strings.
    kv: DAY_COUNTER_PREFIXES.reduce((n, prefix) => n + db.prepare(
      'DELETE FROM kv WHERE substr(key, 1, ?) = ? AND substr(key, ?) < ?',
    ).run(prefix.length, prefix, prefix.length + 1, cutoffDay).changes, 0),
    vaultBudget: db.prepare('DELETE FROM vault_embed_budget WHERE day < ?').run(cutoffDay).changes,
  }))();
}
