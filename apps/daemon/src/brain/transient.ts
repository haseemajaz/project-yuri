// apps/daemon/src/brain/transient.ts
//
// Telling a passing overload from a real failure. Gemini answers a demand spike
// with 503 UNAVAILABLE ("This model is currently experiencing high demand") — it
// is about the MODEL, clears in seconds to minutes, and costs no quota, so it is
// worth failing over and trying again. A 429 / RESOURCE_EXHAUSTED is the daily
// free-tier quota and must not be retried (CLAUDE.md §6); auth and bad-request
// errors never get better by waiting.

/** Whether an error (or its message) is a transient model overload. */
export function isOverloaded(err: unknown): boolean {
  if (err && typeof err === 'object' && (err as { status?: unknown }).status === 503) return true;
  const m = typeof err === 'string' ? err : err instanceof Error ? err.message : (err as { message?: unknown })?.message;
  if (typeof m !== 'string') return false;
  if (/RESOURCE_EXHAUSTED|\b429\b|quota/i.test(m)) return false;
  return /\b503\b|UNAVAILABLE|high demand|overloaded/i.test(m);
}

/** Whether an error (or its message) is the daily / per-project free-tier quota
 *  (429 / RESOURCE_EXHAUSTED / PerDay / PerProject). Won't clear in seconds, so
 *  callers must not retry it. */
export function isDailyQuota(err: unknown): boolean {
  const m = typeof err === 'string' ? err : err instanceof Error ? err.message : (err as { message?: unknown })?.message;
  return typeof m === 'string' && /RESOURCE_EXHAUSTED|\b429\b|PerDay|PerProject/i.test(m);
}

/** Wait before re-summarizing a conversation whose memory pass hit an overload
 *  (attempt 0 = first retry), or null to stop — startup catch-up still covers it. */
export function memoryRetryDelayMs(attempt: number): number | null {
  return [60_000, 300_000, 900_000][attempt] ?? null;
}
