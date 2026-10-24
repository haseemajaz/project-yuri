// apps/daemon/src/activity-log.ts
import type { StoredActivity } from '@yuri/memory-engine';
export type ActivityKind = 'tool' | 'think' | 'job' | 'task' | 'mcp' | 'error' | 'system';
export type ActivityStatus = 'running' | 'ok' | 'failed' | 'info';

/**
 * What to look at when an entry needs debugging — shown when it is expanded in
 * the Activity view. `detail` stays the one-line human summary; this holds the
 * evidence: the real error, what the thing printed, the facts around it
 * (exit code, model, duration, ids) and where the full log lives.
 */
export interface ActivityDebug {
  /** The underlying error, as text (see describeError). */
  error?: string;
  /** The tail of what it printed — a job's log, a tool's output. */
  output?: string;
  /** Short key/value facts: exit code, model, duration, ids, cwd. */
  facts?: Record<string, string | number | boolean>;
  /** Step-by-step record of what was tried, e.g. each thinker model attempt. */
  trace?: string[];
  /** Absolute path of the full log on disk, when there is one. */
  logFile?: string;
}

export interface ActivityEvent {
  id: string;
  ts: number;
  kind: ActivityKind;
  title: string;
  detail?: string;
  status: ActivityStatus;
  refId?: string;
  debug?: ActivityDebug;
}

const MAX = 200;
/** Caps per field: enough to diagnose, small enough that 200 entries stay cheap to
 *  snapshot to every window on connect. */
const CAP = { error: 2000, output: 4000, fact: 300, trace: 40, traceLine: 400 } as const;

const tail = (s: string, n: number) => (s.length > n ? `…${s.slice(-n)}` : s);
const head = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** Clamp a debug block to its caps. Exported for tests. */
export function capDebug(d: ActivityDebug | undefined): ActivityDebug | undefined {
  if (!d) return undefined;
  const out: ActivityDebug = {};
  if (d.error) out.error = head(d.error, CAP.error);
  // The END of output is what explains a failure; keep that end.
  if (d.output) out.output = tail(d.output, CAP.output);
  if (d.facts) {
    out.facts = Object.fromEntries(
      Object.entries(d.facts)
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => [k, typeof v === 'string' ? head(v, CAP.fact) : v]),
    );
  }
  if (d.trace?.length) out.trace = d.trace.slice(-CAP.trace).map((l) => head(l, CAP.traceLine));
  if (d.logFile) out.logFile = d.logFile;
  return Object.keys(out).length ? out : undefined;
}

/**
 * Any thrown value as readable text: name, code, HTTP status, message, cause and
 * the top of the stack. `String(err)` alone loses the code (ENOENT, ECONNREFUSED)
 * and the cause, which are usually the actual answer.
 */
export function describeError(err: unknown): string {
  if (err === null || err === undefined) return String(err);
  if (typeof err !== 'object') return String(err);
  const e = err as any;
  const lines: string[] = [];
  const label = [e.name, e.code, e.status ?? e.statusCode].filter(Boolean).join(' · ');
  lines.push(label ? `${label}: ${e.message ?? ''}`.trim() : String(e.message ?? safeJson(e)));
  if (e.cause) lines.push(`cause: ${describeError(e.cause).split('\n')[0]}`);
  if (typeof e.stack === 'string') {
    const frames = e.stack.split('\n').slice(1, 7).map((l: string) => l.trim()).filter(Boolean);
    if (frames.length) lines.push(...frames);
  }
  return lines.join('\n');
}

function safeJson(v: unknown): string {
  try { return JSON.stringify(v); } catch { return String(v); }
}

/** How long persisted entries are kept. */
export const ACTIVITY_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
/** What an entry that was still running when the daemon went away now says. */
export const INTERRUPTED_DETAIL = 'Yuri restarted before this finished';
/** A failing disk must not spam the console on every entry. */
const STORE_ERROR_EVERY_MS = 60_000;

/** The durable copy. Structurally what memory-engine's ActivityStore offers. */
export interface ActivityPersistence {
  upsert(e: ActivityEvent): void;
  newest(n: number): ActivityEvent[];
  pruneOlderThan(ts: number): number;
  failRunning(detail: string): ActivityEvent[];
}

/** Narrow the store's plain-string kind/status to the log's unions — only the log ever writes them. */
export function activityStoreAdapter(store: {
  upsert(e: StoredActivity): void;
  newest(n: number): StoredActivity[];
  pruneOlderThan(ts: number): number;
  failRunning(detail: string): StoredActivity[];
}): ActivityPersistence {
  return {
    upsert: (e) => store.upsert(e),
    newest: (n) => store.newest(n) as ActivityEvent[],
    pruneOlderThan: (ts) => store.pruneOlderThan(ts),
    failRunning: (d) => store.failRunning(d) as ActivityEvent[],
  };
}

export class ActivityLog {
  private events: ActivityEvent[] = [];
  public onChange?: (e: ActivityEvent) => void;
  private store?: ActivityPersistence;
  private now: () => number = Date.now;
  private lastStoreErrorAt = -Infinity;

  /**
   * Keep entries across restarts. The ring stays the source for live updates;
   * the store is best-effort. Prunes, fails what was left running, then loads
   * the newest entries into the ring — without onChange: nobody is listening yet.
   */
  attachStore(store: ActivityPersistence, now: () => number = Date.now): void {
    this.store = store;
    this.now = now;
    try {
      store.pruneOlderThan(now() - ACTIVITY_KEEP_MS);
      store.failRunning(INTERRUPTED_DETAIL);
      // Entries recorded before the store existed (early startup failures) would
      // otherwise be wiped by the load below.
      for (const e of this.events) this.persist(e);
      this.events = store.newest(MAX);
    } catch (err) {
      this.noteStoreError(err);
    }
  }

  /** Drop what is past the retention window (an hourly timer calls this). */
  prune(): void {
    if (!this.store) return;
    try { this.store.pruneOlderThan(this.now() - ACTIVITY_KEEP_MS); } catch (err) { this.noteStoreError(err); }
  }

  private persist(e: ActivityEvent): void {
    if (!this.store) return;
    try { this.store.upsert(e); } catch (err) { this.noteStoreError(err); }
  }

  // console only: an activity entry about a failing store would itself be written to it.
  private noteStoreError(err: unknown): void {
    const t = this.now();
    if (t - this.lastStoreErrorAt < STORE_ERROR_EVERY_MS) return;
    this.lastStoreErrorAt = t;
    console.error('[YURI:daemon] Activity history not saved:', err);
  }

  record(input: Omit<ActivityEvent, 'id' | 'ts'> & { id?: string; ts?: number }): ActivityEvent {
    const event: ActivityEvent = {
      id: input.id ?? crypto.randomUUID(),
      ts: input.ts ?? Date.now(),
      kind: input.kind,
      title: input.title,
      detail: input.detail,
      status: input.status,
      refId: input.refId,
      debug: capDebug(input.debug),
    };
    this.events.push(event);
    if (this.events.length > MAX) this.events = this.events.slice(-MAX);
    this.persist(event);
    this.onChange?.(event);
    return event;
  }

  update(refId: string, patch: Partial<ActivityEvent>): void {
    for (let i = this.events.length - 1; i >= 0; i--) {
      if (this.events[i].refId === refId) {
        const prev = this.events[i].debug;
        // Facts MERGE: a start records {tool, args}, a finish adds {duration} —
        // a shallow spread would let the finish erase what it was called with.
        const debug = patch.debug
          ? capDebug({ ...prev, ...patch.debug, facts: { ...prev?.facts, ...patch.debug.facts } })
          : prev;
        this.events[i] = { ...this.events[i], ...patch, debug, id: this.events[i].id, refId };
        this.persist(this.events[i]);
        this.onChange?.(this.events[i]);
        return;
      }
    }
  }

  list(): ActivityEvent[] {
    return [...this.events];
  }

  clear(): void {
    this.events = [];
  }
}

export const activityLog = new ActivityLog();
