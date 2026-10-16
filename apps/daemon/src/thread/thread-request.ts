// apps/daemon/src/thread/thread-request.ts
//
// Reads a renderer `get_thread` request. The socket is a trust boundary in name only, but a bad
// `before` would page from a nonsense key and a bad `limit` could ask for every day at once.

export const THREAD_PAGE_DAYS = 14;
const MAX_PAGE_DAYS = 60;
const DAY_KEY = /^\d{4}-\d{2}-\d{2}$/;

export function parseThreadRequest(payload: { limit?: unknown; before?: unknown }): { limit: number; before?: string } {
  const n = payload.limit == null ? NaN : Math.floor(Number(payload.limit));
  // Only an absent or unreadable limit means "the default"; a real number is clamped instead.
  const limit = Number.isFinite(n) ? Math.min(MAX_PAGE_DAYS, Math.max(1, n)) : THREAD_PAGE_DAYS;
  const before = typeof payload.before === 'string' && DAY_KEY.test(payload.before) ? payload.before : undefined;
  return { limit, ...(before ? { before } : {}) };
}
