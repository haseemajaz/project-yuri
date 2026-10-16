// apps/daemon/src/vault/embed-backfill.ts
//
// The user's notes are embedded gradually — newest first, a capped number per
// day — so connecting a large Obsidian vault never floods the embeddings quota.
// Until a note is embedded it is still found by keyword (FTS).

import type { VaultIndex } from '@yuri/memory-engine';
import type { VaultService } from './vault-service';

export async function runEmbedBackfill(deps: { vault: VaultService; index: VaultIndex; cap: number; day: string; batch?: number }): Promise<{ embedded: number; exhausted: boolean }> {
  const remaining = deps.cap - deps.index.embedBudgetUsed(deps.day);
  if (remaining <= 0) return { embedded: 0, exhausted: true };
  const want = Math.min(remaining, deps.batch ?? remaining);
  const pending = deps.index.pendingEmbeddings(want, 'user').length;
  const embedded = await deps.vault.embedPending(want, 'user');
  if (embedded) deps.index.addEmbedBudget(deps.day, embedded);
  const failed = embedded < pending;
  return { embedded, exhausted: failed || embedded >= remaining };
}

/** Tell the user once per day that embedding paused — only if notes are actually left waiting. */
export function shouldNotifyPaused(result: { exhausted: boolean }, pendingRemaining: boolean): boolean {
  return result.exhausted && pendingRemaining;
}
