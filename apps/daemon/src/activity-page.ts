// apps/daemon/src/activity-page.ts
import type { ActivityPageQuery } from '@yuri/memory-engine';

const KINDS = ['tool', 'think', 'job', 'task', 'mcp', 'error', 'system'];
const STATUSES = ['running', 'ok', 'failed', 'info'];
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;
const MAX_QUERY = 200;

const known = (v: unknown, allowed: string[]): string[] | undefined => {
  if (!Array.isArray(v)) return undefined;
  const out = v.filter((x): x is string => typeof x === 'string' && allowed.includes(x));
  return out.length ? out : undefined;
};

/** The renderer's `get_activity_page.request`, made safe: limit clamped, unknown kinds/statuses ignored. */
export function parseActivityPageRequest(raw: unknown): { seq: number; query: ActivityPageQuery } {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const seq = typeof r.seq === 'number' && Number.isFinite(r.seq) ? r.seq : 0;
  const lim = typeof r.limit === 'number' && Number.isFinite(r.limit) ? Math.floor(r.limit) : DEFAULT_LIMIT;
  const query: ActivityPageQuery = { limit: Math.min(Math.max(lim, 1), MAX_LIMIT) };
  const b = r.before;
  if (b && typeof b.ts === 'number' && Number.isFinite(b.ts) && typeof b.id === 'string') query.before = { ts: b.ts, id: b.id };
  const kinds = known(r.kinds, KINDS);
  if (kinds) query.kinds = kinds;
  const statuses = known(r.statuses, STATUSES);
  if (statuses) query.statuses = statuses;
  if (typeof r.query === 'string') {
    const q = r.query.trim().slice(0, MAX_QUERY);
    if (q) query.query = q;
  }
  return { seq, query };
}
