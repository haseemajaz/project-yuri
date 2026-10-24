import type { ActivityEvent, ActivityKind, ActivityStatus } from '../stores/activity'

export interface ActivityFilter { kinds?: ActivityKind[]; statuses?: ActivityStatus[]; query?: string }

const newestFirst = (a: ActivityEvent, b: ActivityEvent) => b.ts - a.ts || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)

/** Append an older page to what is shown, dropping ids already present; newest first. */
export function mergeOlder(current: ActivityEvent[], page: ActivityEvent[]): ActivityEvent[] {
  const seen = new Set(current.map((e) => e.id))
  const add = page.filter((e) => !seen.has(e.id) && seen.add(e.id))
  return [...current, ...add].sort(newestFirst)
}

/** Same rules as the daemon's search: kinds, statuses, and a case-insensitive substring of title or detail. */
export function matches(e: ActivityEvent, f: ActivityFilter): boolean {
  if (f.kinds?.length && !f.kinds.includes(e.kind)) return false
  if (f.statuses?.length && !f.statuses.includes(e.status)) return false
  const q = f.query?.trim().toLowerCase()
  if (q && !`${e.title}\n${e.detail ?? ''}`.toLowerCase().includes(q)) return false
  return true
}

/** The (ts, id) of the oldest event, the cursor for the next older page. */
export function cursorFor(list: ActivityEvent[]): { ts: number; id: string } | undefined {
  if (!list.length) return undefined
  const o = [...list].sort(newestFirst)[list.length - 1]
  return { ts: o.ts, id: o.id }
}

export const isFiltered = (f: ActivityFilter): boolean => !!(f.kinds?.length || f.statuses?.length || f.query?.trim())

/**
 * What the Activity view lists: live entries that match, then older ones from the persisted log.
 * A history copy is hidden whenever ANY live event has its id, even one that no longer matches
 * (a running entry that finished must not reappear as "running" from the stored copy).
 * Rows at or before `clearedAt` (the view's Clear) are hidden.
 */
export function composeRows(events: ActivityEvent[], history: ActivityEvent[], f: ActivityFilter, clearedAt?: number): ActivityEvent[] {
  // After Clear, nothing from before it is shown, even an entry that was updated since (it keeps its ts).
  const after = (e: ActivityEvent) => clearedAt === undefined || e.ts > clearedAt
  const live = [...events].reverse().filter((e) => matches(e, f) && after(e))
  const liveIds = new Set(events.map((e) => e.id))
  return [...live, ...history.filter((e) => !liveIds.has(e.id) && after(e))]
}
