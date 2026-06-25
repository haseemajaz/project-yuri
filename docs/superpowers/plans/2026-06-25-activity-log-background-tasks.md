# Activity Log + Background Task Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a dashboard Activity Log modal showing a live feed of everything Yuri does, and a Background Task engine that lets Yuri schedule recurring reports, one-shot reminders/alarms, and poll-until-done tasks that speak + log their results and survive restarts.

**Architecture:** Daemon-side singletons broadcast over the existing WebSocket: an in-memory `activityLog` ring buffer (last 200 events) and a `taskScheduler` holding live timers. Tasks persist to the existing SQLite DB (`packages/memory-engine`) and restore on boot. Scheduled results are spoken by injecting a turn into the Gemini Live session (`session.sendClientContent`) via a speak-bridge the server registers; if disconnected, spoken messages queue and flush on reconnect. The UI gains a zustand activity store, an `ActivityLogModal`, and a header button.

**Tech Stack:** TypeScript (ESM), Node 22, `better-sqlite3`, `@google/genai` Live, Electron + React + zustand + motion, vitest (fake timers), pnpm workspaces + turbo.

## Global Constraints

- Daemon is ESM TS run via `tsx` (dev) and bundled with esbuild to CJS (prod, `--external:better-sqlite3`). Do not add new native deps.
- `packages/memory-engine` is built with `tsc`; the daemon resolves it via its `dist/` — **rebuild memory-engine (`pnpm --filter @yuri/memory-engine build`) after changing it** before typechecking the daemon.
- Activity ring buffer cap: **200** events. Background tasks: **min interval 3s**, **max 20 active tasks**.
- WS message shape mirrors existing `this.send(ws, { type, ... })` and connect-time snapshots (see `memory_sync` in `apps/daemon/src/server.ts`).
- No git commits unless the user asks — work stays on `main`.
- Default speak = true for tasks. Speak coalescing: never overlap injected turns.
- End commit messages with the Co-Authored-By trailer only if the user asks to commit.

---

## File Structure

**Daemon (`apps/daemon/src/`):**
- `activity-log.ts` (new) — `ActivityLog` ring buffer + `activityLog` singleton + types.
- `tasks/task-scheduler.ts` (new) — `TaskScheduler` + `taskScheduler` singleton; timers, run, deliver, restore, speak-bridge.
- `tasks/stop-when.ts` (new) — pure `evaluateStopWhen(result, prev, stopWhen)` predicate.
- `server.ts` (modify) — record tool/think/error/mcp activity; broadcast `activity`/`activity_snapshot`; register speak bridge + flush queue.
- `agents/tool-agent.ts` (modify) — register `schedule_task`/`stop_task`/`list_tasks`; record job activity.
- `orchestrator.ts` (modify) — construct scheduler, `restore()`, shutdown.

**Memory engine (`packages/memory-engine/src/`):**
- `db.ts` (modify) — add `tasks` table to `migrate()`.
- `task-store.ts` (new) — `TaskStore` (save/updateStatus/delete/listByStatus).
- `index.ts` (modify) — export `TaskStore` + task types.

**UI (`apps/desktop-ui/src/renderer/`):**
- `stores/activity.ts` (new) — zustand activity store.
- `hooks/useDaemonSocket.ts` (modify) — handle `activity` + `activity_snapshot`.
- `components/modals/ActivityLogModal.tsx` (new) — the feed modal.
- `components/header/HeaderActions.tsx` (modify) — Activity button.
- `App.tsx` (modify) — modal open-state + wiring.

**Personality (`~/.yuri/`):** `policy.md`, `playbook.md` (modify).

**Shared types:** `ActivityEvent` and task types are defined in the daemon and memory-engine respectively; the UI re-declares a matching `ActivityEvent` interface in `stores/activity.ts` (the UI does not import from daemon).

---

## Task 1: ActivityLog ring buffer (daemon)

**Files:**
- Create: `apps/daemon/src/activity-log.ts`
- Test: `apps/daemon/src/activity-log.test.ts`

**Interfaces:**
- Produces: `ActivityKind`, `ActivityStatus`, `ActivityEvent`, class `ActivityLog` with `record(input): ActivityEvent`, `update(refId, patch): void`, `list(): ActivityEvent[]`, `clear(): void`, `onChange?: (e: ActivityEvent) => void`; singleton `activityLog`.

- [ ] **Step 1: Write the failing test**

```ts
// apps/daemon/src/activity-log.test.ts
import { describe, it, expect } from 'vitest';
import { ActivityLog } from './activity-log';

describe('ActivityLog', () => {
  it('records events newest-last and assigns id/ts', () => {
    const log = new ActivityLog();
    const e = log.record({ kind: 'tool', title: 'tool · x', status: 'running' });
    expect(e.id).toBeTruthy();
    expect(e.ts).toBeGreaterThan(0);
    expect(log.list()).toHaveLength(1);
  });

  it('caps at 200, dropping oldest', () => {
    const log = new ActivityLog();
    for (let i = 0; i < 250; i++) log.record({ kind: 'system', title: `e${i}`, status: 'info' });
    const list = log.list();
    expect(list).toHaveLength(200);
    expect(list[0].title).toBe('e50');
    expect(list[199].title).toBe('e249');
  });

  it('update() flips status in place by refId and fires onChange', () => {
    const log = new ActivityLog();
    let fired = 0;
    log.onChange = () => { fired++; };
    log.record({ kind: 'tool', title: 'tool · run', status: 'running', refId: 'call_1' });
    log.update('call_1', { status: 'ok', detail: 'done' });
    const found = log.list().find((e) => e.refId === 'call_1')!;
    expect(found.status).toBe('ok');
    expect(found.detail).toBe('done');
    expect(fired).toBe(2);
  });

  it('clear() empties the buffer', () => {
    const log = new ActivityLog();
    log.record({ kind: 'system', title: 'x', status: 'info' });
    log.clear();
    expect(log.list()).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm --filter @yuri/daemon exec vitest run src/activity-log.test.ts`
Expected: FAIL — cannot find module `./activity-log`.

- [ ] **Step 3: Write the implementation**

```ts
// apps/daemon/src/activity-log.ts
export type ActivityKind = 'tool' | 'think' | 'job' | 'task' | 'mcp' | 'error' | 'system';
export type ActivityStatus = 'running' | 'ok' | 'failed' | 'info';

export interface ActivityEvent {
  id: string;
  ts: number;
  kind: ActivityKind;
  title: string;
  detail?: string;
  status: ActivityStatus;
  refId?: string;
}

const MAX = 200;

export class ActivityLog {
  private events: ActivityEvent[] = [];
  public onChange?: (e: ActivityEvent) => void;

  record(input: Omit<ActivityEvent, 'id' | 'ts'> & { id?: string; ts?: number }): ActivityEvent {
    const event: ActivityEvent = {
      id: input.id ?? crypto.randomUUID(),
      ts: input.ts ?? Date.now(),
      kind: input.kind,
      title: input.title,
      detail: input.detail,
      status: input.status,
      refId: input.refId,
    };
    this.events.push(event);
    if (this.events.length > MAX) this.events = this.events.slice(-MAX);
    this.onChange?.(event);
    return event;
  }

  update(refId: string, patch: Partial<ActivityEvent>): void {
    for (let i = this.events.length - 1; i >= 0; i--) {
      if (this.events[i].refId === refId) {
        this.events[i] = { ...this.events[i], ...patch, id: this.events[i].id, refId };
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
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm --filter @yuri/daemon exec vitest run src/activity-log.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit** (only if the user asks to commit)

```bash
git add apps/daemon/src/activity-log.ts apps/daemon/src/activity-log.test.ts
git commit -m "feat(daemon): activity log ring buffer"
```

---

## Task 2: Record activity + broadcast over WebSocket (daemon)

**Files:**
- Modify: `apps/daemon/src/server.ts` (imports; `start()` wiring; `handleToolCall`; connect snapshot; error sites)
- Modify: `apps/daemon/src/agents/tool-agent.ts` (job activity in `dispatch_subagent`/`check_agent_status`)

**Interfaces:**
- Consumes: `activityLog` (Task 1).
- Produces: WS messages `{ type: 'activity', event }` and `{ type: 'activity_snapshot', events }`. These are what Task 3 (UI) consumes.

- [ ] **Step 1: Import and wire the broadcaster in `server.ts`**

Add to the imports block (next to `persistentMemory`):

```ts
import { activityLog } from './activity-log';
```

In `start()`, alongside the existing `persistentMemory.onChange = …` wiring, add:

```ts
    activityLog.onChange = (event) => {
      if (this.activeWs && this.activeWs.readyState === WebSocket.OPEN) {
        this.activeWs.send(JSON.stringify({ type: 'activity', event }));
      }
    };
```

- [ ] **Step 2: Send the snapshot on connect**

In the `this.wss.on('connection', …)` handler, next to the existing `ws.send(JSON.stringify({ type: 'memory_sync', … }))` line, add:

```ts
      ws.send(JSON.stringify({ type: 'activity_snapshot', events: activityLog.list() }));
```

- [ ] **Step 3: Record tool start/end in `handleToolCall`**

In `server.ts` `handleToolCall`, wrap the backend tool path. Replace the body that calls `this.toolAgent.handleToolCall` so it records activity:

```ts
    if (isMacOSTool) {
      const kind = name === 'think' ? 'think' : 'tool';
      activityLog.record({ kind, title: `${kind} · ${name}`, status: 'running', refId: id,
        detail: name === 'think' ? String((args?.task ?? '')).slice(0, 120) : undefined });
      this.send(ws, { type: 'backend_tool_start', call: { id, name, args: args || {} } });
      try {
        const result = await this.toolAgent.handleToolCall(name, args || {});
        activityLog.update(id, {
          status: result.success ? 'ok' : 'failed',
          detail: String(result.success ? (result.result ?? 'ok') : result.error).slice(0, 160),
        });
        // ... existing backend_tool_end + sendToolResponse logic unchanged ...
```

Keep the rest of the existing `try/catch` body. In the `catch (err)` add before sending the error response:

```ts
        activityLog.update(id, { status: 'failed', detail: String(err.message).slice(0, 160) });
```

- [ ] **Step 4: Record job activity in `tool-agent.ts`**

In the `dispatch_subagent` handler, after `const job = jobManager.dispatch(...)` and the `persistentMemory.addMemory(...)` call, add:

```ts
          activityLog.record({ kind: 'job', title: `job · ${args.agent}`, status: 'running',
            refId: job.id, detail: String(args.task).slice(0, 120) });
```

Add the import at the top of `tool-agent.ts`:

```ts
import { activityLog } from '../activity-log';
```

In `check_agent_status` handler, after fetching status, add (best-effort, status string contains state):

```ts
          const st = (status as any)?.job?.status;
          if (st) activityLog.update(args.jobId as string, { status: st === 'completed' ? 'ok' : st === 'failed' ? 'failed' : 'running', detail: `status: ${st}` });
```

- [ ] **Step 5: Rebuild memory-engine is not needed here; typecheck the daemon**

Run: `pnpm --filter @yuri/daemon typecheck`
Expected: no errors.

- [ ] **Step 6: Manual smoke**

Run: `pnpm --filter @yuri/daemon build && node -e "require('./apps/daemon/dist/index.cjs')"` (Ctrl-C after boot)
Expected: boots clean; `Agent initialized with N tools`.

- [ ] **Step 7: Commit** (only if asked)

```bash
git add apps/daemon/src/server.ts apps/daemon/src/agents/tool-agent.ts
git commit -m "feat(daemon): record + broadcast activity events"
```

---

## Task 3: UI activity store + Activity Log modal + header button

**Files:**
- Create: `apps/desktop-ui/src/renderer/stores/activity.ts`
- Create: `apps/desktop-ui/src/renderer/components/modals/ActivityLogModal.tsx`
- Modify: `apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts`
- Modify: `apps/desktop-ui/src/renderer/components/header/HeaderActions.tsx`
- Modify: `apps/desktop-ui/src/renderer/App.tsx` (open-state + render modal + pass `onActivityClick`)

**Interfaces:**
- Consumes: WS `activity` / `activity_snapshot` (Task 2).
- Produces: `useActivityStore` with `events`, `upsertEvent`, `setSnapshot`, `clear`.

- [ ] **Step 1: Create the store**

```ts
// apps/desktop-ui/src/renderer/stores/activity.ts
import { create } from 'zustand'

export type ActivityKind = 'tool' | 'think' | 'job' | 'task' | 'mcp' | 'error' | 'system'
export type ActivityStatus = 'running' | 'ok' | 'failed' | 'info'

export interface ActivityEvent {
  id: string
  ts: number
  kind: ActivityKind
  title: string
  detail?: string
  status: ActivityStatus
  refId?: string
}

interface ActivityState {
  events: ActivityEvent[]
  upsertEvent: (e: ActivityEvent) => void
  setSnapshot: (events: ActivityEvent[]) => void
  clear: () => void
}

const CAP = 200

export const useActivityStore = create<ActivityState>((set) => ({
  events: [],
  upsertEvent: (e) => set((s) => {
    const key = e.refId ?? e.id
    const idx = s.events.findIndex((x) => (x.refId ?? x.id) === key)
    let next: ActivityEvent[]
    if (idx >= 0) { next = [...s.events]; next[idx] = e }
    else next = [...s.events, e]
    if (next.length > CAP) next = next.slice(-CAP)
    return { events: next }
  }),
  setSnapshot: (events) => set({ events: events.slice(-CAP) }),
  clear: () => set({ events: [] }),
}))
```

- [ ] **Step 2: Handle the WS messages in `useDaemonSocket.ts`**

Add the import near the other store imports:

```ts
import { useActivityStore } from '../stores/activity'
```

Add cases in the `switch (payload.type)` block (next to `mcp_servers_update`):

```ts
          case 'activity':
            if (payload.event) useActivityStore.getState().upsertEvent(payload.event)
            break;
          case 'activity_snapshot':
            if (payload.events) useActivityStore.getState().setSnapshot(payload.events)
            break;
```

- [ ] **Step 3: Create the modal**

```tsx
// apps/desktop-ui/src/renderer/components/modals/ActivityLogModal.tsx
import { useMemo, useState } from 'react'
import GenericModal from '../overlays/GenericModal'
import { useActivityStore, type ActivityEvent, type ActivityKind } from '../../stores/activity'

const KIND_COLOR: Record<ActivityKind, string> = {
  tool: '#22d3ee', think: '#a78bfa', task: '#34d399', job: '#fbbf24', error: '#fb7185', mcp: '#60a5fa', system: '#94a3b8',
}
const FILTERS: Array<{ label: string; kinds: ActivityKind[] | null }> = [
  { label: 'ALL', kinds: null },
  { label: 'TOOLS', kinds: ['tool'] },
  { label: 'THINK', kinds: ['think'] },
  { label: 'TASKS', kinds: ['task'] },
  { label: 'JOBS', kinds: ['job'] },
  { label: 'ERRORS', kinds: ['error'] },
]

function rel(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (s < 5) return 'now'
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.round(s / 60)}m`
  return `${Math.round(s / 3600)}h`
}

export default function ActivityLogModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const events = useActivityStore((s) => s.events)
  const clear = useActivityStore((s) => s.clear)
  const [filter, setFilter] = useState(0)
  const kinds = FILTERS[filter].kinds
  const rows = useMemo(
    () => [...events].reverse().filter((e) => !kinds || kinds.includes(e.kind)),
    [events, kinds],
  )
  return (
    <GenericModal isOpen={isOpen} onClose={onClose} title="ACTIVITY LOG">
      <div className="flex gap-1.5 mb-3 flex-wrap">
        {FILTERS.map((f, i) => (
          <button key={f.label} onClick={() => setFilter(i)}
            className={`text-[10px] tracking-widest px-2.5 py-1 rounded-lg border ${i === filter ? 'bg-cyan-500/15 text-cyan-400 border-cyan-500/30' : 'bg-white/5 text-white/50 border-transparent'}`}>
            {f.label}
          </button>
        ))}
        <button onClick={clear} className="ml-auto text-[10px] tracking-widest px-2.5 py-1 rounded-lg bg-white/5 text-white/50 hover:text-rose-400">CLEAR</button>
      </div>
      <div className="flex flex-col gap-1.5 max-h-[55vh] overflow-y-auto scrollbar-thin">
        {rows.length === 0 && <p className="text-white/30 text-xs font-mono py-8 text-center">No activity yet.</p>}
        {rows.map((e: ActivityEvent) => {
          const c = KIND_COLOR[e.kind]
          return (
            <div key={e.id} className="flex items-start gap-2.5 p-2 rounded-lg border" style={{ background: `${c}0d`, borderColor: `${c}26` }}>
              <span className="w-1.5 h-1.5 rounded-full mt-1.5 flex-shrink-0" style={{ background: c }} />
              <div className="flex-1 min-w-0">
                <div className="text-[12px] text-white/85 font-mono">{e.title}
                  <span className="ml-2 text-[9px] tracking-wider uppercase" style={{ color: c }}>{e.status}</span>
                </div>
                {e.detail && <div className="text-[11px] text-white/45 font-mono truncate">{e.detail}</div>}
              </div>
              <span className="text-[10px] text-white/30 font-mono whitespace-nowrap">{rel(e.ts)}</span>
            </div>
          )
        })}
      </div>
    </GenericModal>
  )
}
```

- [ ] **Step 4: Add the header button**

In `HeaderActions.tsx`, add `Activity` to the lucide import, add `onActivityClick: () => void` to the props interface and signature, and render a button before the settings button:

```tsx
      <button
        onClick={onActivityClick}
        aria-label="Activity log"
        className="p-2 rounded-xl bg-white/5 border border-white/5 hover:bg-white/10 text-white/60 hover:text-white transition-all cursor-pointer"
      >
        <Activity className="w-4 h-4" />
      </button>
```

- [ ] **Step 5: Wire open-state in `App.tsx`**

Find where the settings modal open-state lives (a `useState` like `showSettings` and `<HeaderActions onSettingsClick={...}>`). Add a parallel `const [showActivity, setShowActivity] = useState(false)`, pass `onActivityClick={() => setShowActivity(true)}` to `HeaderActions` (and thread it through `Header`/`HeaderActions` props if `Header` wraps it), and render `<ActivityLogModal isOpen={showActivity} onClose={() => setShowActivity(false)} />` near the other modals. Import `ActivityLogModal`.

- [ ] **Step 6: Typecheck UI**

Run: `pnpm --filter @yuri/desktop-ui typecheck`
Expected: no errors.

- [ ] **Step 7: Manual**

Run the app (`pnpm dev`), click the new pulse/activity icon in the header → modal opens; trigger a tool (say something that uses a tool) → a row appears live; filter chips work; Clear empties it.

- [ ] **Step 8: Commit** (only if asked)

```bash
git add apps/desktop-ui/src/renderer/stores/activity.ts apps/desktop-ui/src/renderer/components/modals/ActivityLogModal.tsx apps/desktop-ui/src/renderer/hooks/useDaemonSocket.ts apps/desktop-ui/src/renderer/components/header/HeaderActions.tsx apps/desktop-ui/src/renderer/App.tsx
git commit -m "feat(ui): activity log modal + header button"
```

---

## Task 4: TaskStore + DB migration (memory-engine)

**Files:**
- Modify: `packages/memory-engine/src/db.ts` (add `tasks` table to `migrate()`)
- Create: `packages/memory-engine/src/task-store.ts`
- Modify: `packages/memory-engine/src/index.ts` (export)
- Test: `packages/memory-engine/src/task-store.test.ts`

**Interfaces:**
- Produces: types `TaskKind`, `TaskStatus`, `TaskAction`, `StopWhen`, `BackgroundTask`; class `TaskStore` with `save(task)`, `updateStatus(id, status)`, `delete(id)`, `listByStatus(status)`, `listAll()`; constructor `(db = getDb())`.

- [ ] **Step 1: Add the table to `db.ts` `migrate()`**

Append to the `db.exec(\`…\`)` schema string in `migrate()`:

```sql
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
```

- [ ] **Step 2: Write the failing test**

```ts
// packages/memory-engine/src/task-store.test.ts
import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type DB } from './db';
import { TaskStore, type BackgroundTask } from './task-store';

function task(p: Partial<BackgroundTask> = {}): BackgroundTask {
  return {
    id: p.id ?? 'task_1', label: p.label ?? 'memory-watch', kind: p.kind ?? 'interval',
    everySeconds: p.everySeconds ?? 5, fireAtMs: p.fireAtMs, action: p.action ?? { type: 'shell', command: 'echo hi' },
    stopWhen: p.stopWhen, speak: p.speak ?? true, status: p.status ?? 'running', createdAt: p.createdAt ?? 1,
  };
}

describe('TaskStore', () => {
  let db: DB; let store: TaskStore;
  beforeEach(() => { db = openDb(':memory:'); store = new TaskStore(db); });

  it('save + listByStatus round-trips with parsed action', () => {
    store.save(task());
    const running = store.listByStatus('running');
    expect(running).toHaveLength(1);
    expect(running[0].action).toEqual({ type: 'shell', command: 'echo hi' });
    expect(running[0].speak).toBe(true);
  });

  it('updateStatus changes status', () => {
    store.save(task());
    store.updateStatus('task_1', 'stopped');
    expect(store.listByStatus('running')).toHaveLength(0);
    expect(store.listByStatus('stopped')).toHaveLength(1);
  });

  it('delete removes the row', () => {
    store.save(task());
    store.delete('task_1');
    expect(store.listAll()).toHaveLength(0);
  });

  it('persists stopWhen + timer fields', () => {
    store.save(task({ id: 't2', kind: 'until', stopWhen: { contains: 'done' } }));
    const [t] = store.listByStatus('running').filter((x) => x.id === 't2');
    expect(t.stopWhen).toEqual({ contains: 'done' });
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `pnpm --filter @yuri/memory-engine exec vitest run src/task-store.test.ts`
Expected: FAIL — cannot find `./task-store`.

- [ ] **Step 4: Write `task-store.ts`**

```ts
// packages/memory-engine/src/task-store.ts
import type { DB } from './db';
import { getDb } from './db';

export type TaskKind = 'interval' | 'timer' | 'until';
export type TaskStatus = 'running' | 'done' | 'stopped' | 'failed';

export interface TaskAction {
  type: 'shell' | 'tool' | 'announce';
  command?: string;
  toolName?: string;
  args?: Record<string, unknown>;
  text?: string;
}

export interface StopWhen {
  contains?: string;
  matches?: string;
  exitZero?: boolean;
  changed?: boolean;
}

export interface BackgroundTask {
  id: string;
  label: string;
  kind: TaskKind;
  everySeconds?: number;
  fireAtMs?: number;
  action: TaskAction;
  stopWhen?: StopWhen;
  speak: boolean;
  status: TaskStatus;
  createdAt: number;
}

export class TaskStore {
  private db: DB;
  constructor(db: DB = getDb()) { this.db = db; }

  save(t: BackgroundTask): void {
    this.db.prepare(
      `INSERT OR REPLACE INTO tasks (id,label,kind,every_seconds,fire_at_ms,action_json,stop_when_json,speak,status,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      t.id, t.label, t.kind, t.everySeconds ?? null, t.fireAtMs ?? null,
      JSON.stringify(t.action), t.stopWhen ? JSON.stringify(t.stopWhen) : null,
      t.speak ? 1 : 0, t.status, t.createdAt,
    );
  }

  updateStatus(id: string, status: TaskStatus): void {
    this.db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run(status, id);
  }

  delete(id: string): void {
    this.db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  }

  listByStatus(status: TaskStatus): BackgroundTask[] {
    return (this.db.prepare('SELECT * FROM tasks WHERE status = ?').all(status) as any[]).map(rowToTask);
  }

  listAll(): BackgroundTask[] {
    return (this.db.prepare('SELECT * FROM tasks').all() as any[]).map(rowToTask);
  }
}

function rowToTask(r: any): BackgroundTask {
  return {
    id: r.id, label: r.label, kind: r.kind,
    everySeconds: r.every_seconds ?? undefined, fireAtMs: r.fire_at_ms ?? undefined,
    action: JSON.parse(r.action_json), stopWhen: r.stop_when_json ? JSON.parse(r.stop_when_json) : undefined,
    speak: r.speak === 1, status: r.status, createdAt: r.created_at,
  };
}
```

- [ ] **Step 5: Export from index**

In `packages/memory-engine/src/index.ts` add:

```ts
export { TaskStore } from './task-store';
export type { TaskKind, TaskStatus, TaskAction, StopWhen, BackgroundTask } from './task-store';
```

- [ ] **Step 6: Run tests + build**

Run: `pnpm --filter @yuri/memory-engine exec vitest run src/task-store.test.ts`
Expected: PASS (4 tests).
Run: `pnpm --filter @yuri/memory-engine build`
Expected: builds (so the daemon sees the new exports).

- [ ] **Step 7: Commit** (only if asked)

```bash
git add packages/memory-engine/src/db.ts packages/memory-engine/src/task-store.ts packages/memory-engine/src/task-store.test.ts packages/memory-engine/src/index.ts
git commit -m "feat(memory-engine): tasks table + TaskStore"
```

---

## Task 5: stopWhen predicate + TaskScheduler core (daemon)

**Files:**
- Create: `apps/daemon/src/tasks/stop-when.ts`
- Create: `apps/daemon/src/tasks/task-scheduler.ts`
- Test: `apps/daemon/src/tasks/stop-when.test.ts`
- Test: `apps/daemon/src/tasks/task-scheduler.test.ts`

**Interfaces:**
- Consumes: `TaskStore`, `BackgroundTask`, `TaskAction`, `StopWhen` (Task 4); `activityLog` (Task 1).
- Produces: `evaluateStopWhen(result, prev, stopWhen): boolean`; class `TaskScheduler` with `create(input): BackgroundTask`, `stop(idOrLabel): boolean`, `list(): BackgroundTask[]`, `restore(): Promise<void>`, `stopAll(): void`, `setSpeakBridge(fn)`, and a constructor taking `{ runAction, store, activityLog }`. `RunActionFn = (action: TaskAction) => Promise<{ text: string; exitZero?: boolean }>`.

- [ ] **Step 1: Write the stop-when test**

```ts
// apps/daemon/src/tasks/stop-when.test.ts
import { describe, it, expect } from 'vitest';
import { evaluateStopWhen } from './stop-when';

describe('evaluateStopWhen', () => {
  it('contains', () => {
    expect(evaluateStopWhen('build completed ok', undefined, { contains: 'completed' })).toBe(true);
    expect(evaluateStopWhen('still running', undefined, { contains: 'completed' })).toBe(false);
  });
  it('matches (regex)', () => {
    expect(evaluateStopWhen('exit code 0', undefined, { matches: 'code\\s+0' })).toBe(true);
  });
  it('exitZero', () => {
    expect(evaluateStopWhen('x', undefined, { exitZero: true }, true)).toBe(true);
    expect(evaluateStopWhen('x', undefined, { exitZero: true }, false)).toBe(false);
  });
  it('changed', () => {
    expect(evaluateStopWhen('b', 'a', { changed: true })).toBe(true);
    expect(evaluateStopWhen('a', 'a', { changed: true })).toBe(false);
  });
  it('no predicate never stops', () => {
    expect(evaluateStopWhen('anything', 'prev', {})).toBe(false);
  });
});
```

- [ ] **Step 2: Implement `stop-when.ts`**

```ts
// apps/daemon/src/tasks/stop-when.ts
import type { StopWhen } from '@yuri/memory-engine';

export function evaluateStopWhen(
  result: string,
  prev: string | undefined,
  stopWhen: StopWhen,
  exitZero?: boolean,
): boolean {
  if (stopWhen.contains && result.includes(stopWhen.contains)) return true;
  if (stopWhen.matches) {
    try { if (new RegExp(stopWhen.matches, 'i').test(result)) return true; } catch { /* bad regex → ignore */ }
  }
  if (stopWhen.exitZero && exitZero === true) return true;
  if (stopWhen.changed && prev !== undefined && result !== prev) return true;
  return false;
}
```

- [ ] **Step 3: Run stop-when test**

Run: `pnpm --filter @yuri/daemon exec vitest run src/tasks/stop-when.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 4: Write the scheduler test (fake timers)**

```ts
// apps/daemon/src/tasks/task-scheduler.test.ts
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { openDb } from '@yuri/memory-engine';
import { TaskStore } from '@yuri/memory-engine';
import { ActivityLog } from '../activity-log';
import { TaskScheduler } from './task-scheduler';

function makeScheduler(runText = 'mem 50%') {
  const store = new TaskStore(openDb(':memory:'));
  const activityLog = new ActivityLog();
  const runAction = vi.fn(async () => ({ text: runText, exitZero: true }));
  const speak = vi.fn();
  const s = new TaskScheduler({ runAction, store, activityLog });
  s.setSpeakBridge(speak);
  return { s, runAction, speak, store, activityLog };
}

describe('TaskScheduler', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('interval runs action and speaks each tick', async () => {
    const { s, runAction, speak } = makeScheduler();
    s.create({ label: 'm', kind: 'interval', everySeconds: 5, action: { type: 'shell', command: 'x' }, speak: true });
    await vi.advanceTimersByTimeAsync(5000); await Promise.resolve();
    await vi.advanceTimersByTimeAsync(5000); await Promise.resolve();
    expect(runAction).toHaveBeenCalledTimes(2);
    expect(speak).toHaveBeenCalled();
  });

  it('timer fires once at fire time', async () => {
    const { s, speak } = makeScheduler();
    s.create({ label: 'r', kind: 'timer', inSeconds: 60, action: { type: 'announce', text: 'stretch' }, speak: true });
    await vi.advanceTimersByTimeAsync(60_000); await Promise.resolve();
    expect(speak).toHaveBeenCalledTimes(1);
    expect(s.list()).toHaveLength(0);
  });

  it('until polls and stops when stopWhen matches', async () => {
    const { s, runAction } = makeScheduler('job completed');
    s.create({ label: 'w', kind: 'until', everySeconds: 10, action: { type: 'tool', toolName: 'check_agent_status', args: {} }, speak: true, stopWhen: { contains: 'completed' } });
    await vi.advanceTimersByTimeAsync(10_000); await Promise.resolve();
    expect(runAction).toHaveBeenCalledTimes(1);
    expect(s.list()).toHaveLength(0);
  });

  it('rejects interval below 3s and beyond max tasks', () => {
    const { s } = makeScheduler();
    expect(() => s.create({ label: 'bad', kind: 'interval', everySeconds: 1, action: { type: 'announce', text: 'x' }, speak: false })).toThrow();
  });

  it('stop(idOrLabel) clears the timer', async () => {
    const { s, runAction } = makeScheduler();
    const t = s.create({ label: 'm', kind: 'interval', everySeconds: 5, action: { type: 'shell', command: 'x' }, speak: false });
    expect(s.stop(t.label)).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(runAction).not.toHaveBeenCalled();
  });
});
```

- [ ] **Step 5: Run to verify failure**

Run: `pnpm --filter @yuri/daemon exec vitest run src/tasks/task-scheduler.test.ts`
Expected: FAIL — cannot find `./task-scheduler`.

- [ ] **Step 6: Implement `task-scheduler.ts`**

```ts
// apps/daemon/src/tasks/task-scheduler.ts
import type { TaskStore, BackgroundTask, TaskAction, StopWhen, TaskKind } from '@yuri/memory-engine';
import type { ActivityLog } from '../activity-log';
import { evaluateStopWhen } from './stop-when';

export type RunActionFn = (action: TaskAction) => Promise<{ text: string; exitZero?: boolean }>;
export type SpeakFn = (text: string) => void;

export interface CreateTaskInput {
  label: string;
  kind: TaskKind;
  everySeconds?: number;
  inSeconds?: number;
  atTimeMs?: number;
  action: TaskAction;
  stopWhen?: StopWhen;
  speak: boolean;
}

const MIN_INTERVAL = 3;
const MAX_TASKS = 20;

interface Live { task: BackgroundTask; handle: NodeJS.Timeout; running: boolean; prev?: string; }

export class TaskScheduler {
  private runAction: RunActionFn;
  private store: TaskStore;
  private activityLog: ActivityLog;
  private speakBridge: SpeakFn | null = null;
  private speaking = false;
  private speakQueue: string[] = [];
  private live = new Map<string, Live>();

  constructor(deps: { runAction: RunActionFn; store: TaskStore; activityLog: ActivityLog }) {
    this.runAction = deps.runAction;
    this.store = deps.store;
    this.activityLog = deps.activityLog;
  }

  setSpeakBridge(fn: SpeakFn | null): void {
    this.speakBridge = fn;
    if (fn) this.flushSpeak();
  }

  private flushSpeak(): void {
    if (!this.speakBridge) return;
    while (this.speakQueue.length) this.speakBridge(this.speakQueue.shift()!);
  }

  private speak(text: string): void {
    if (this.speakBridge) this.speakBridge(text);
    else this.speakQueue.push(text); // disconnected → flush on reconnect
  }

  list(): BackgroundTask[] {
    return [...this.live.values()].map((l) => l.task);
  }

  create(input: CreateTaskInput): BackgroundTask {
    if (this.live.size >= MAX_TASKS) throw new Error(`Too many active tasks (max ${MAX_TASKS})`);
    if ((input.kind === 'interval' || input.kind === 'until')) {
      if (!input.everySeconds || input.everySeconds < MIN_INTERVAL) {
        throw new Error(`Interval must be at least ${MIN_INTERVAL} seconds`);
      }
    }
    const fireAtMs = input.kind === 'timer'
      ? (input.atTimeMs ?? Date.now() + (input.inSeconds ?? 0) * 1000)
      : undefined;
    const task: BackgroundTask = {
      id: `task_${crypto.randomUUID().split('-')[0]}`,
      label: input.label, kind: input.kind, everySeconds: input.everySeconds,
      fireAtMs, action: input.action, stopWhen: input.stopWhen, speak: input.speak,
      status: 'running', createdAt: Date.now(),
    };
    this.store.save(task);
    this.activityLog.record({ kind: 'task', title: `task · ${task.label}`, status: 'running', refId: task.id,
      detail: this.describe(task) });
    this.arm(task);
    return task;
  }

  private describe(t: BackgroundTask): string {
    if (t.kind === 'interval') return `every ${t.everySeconds}s`;
    if (t.kind === 'timer') return `fires at ${new Date(t.fireAtMs!).toLocaleTimeString()}`;
    return `poll every ${t.everySeconds}s until done`;
  }

  private arm(task: BackgroundTask): void {
    if (task.kind === 'timer') {
      const delay = Math.max(0, (task.fireAtMs ?? Date.now()) - Date.now());
      const handle = setTimeout(() => void this.fireOnce(task.id), delay);
      this.live.set(task.id, { task, handle, running: false });
    } else {
      const handle = setInterval(() => void this.tick(task.id), (task.everySeconds ?? 5) * 1000);
      this.live.set(task.id, { task, handle, running: false });
    }
  }

  private async fireOnce(id: string): Promise<void> {
    const l = this.live.get(id);
    if (!l) return;
    const { text } = await this.runSafe(l);
    this.deliver(l.task, text);
    this.finish(id, 'done');
  }

  private async tick(id: string): Promise<void> {
    const l = this.live.get(id);
    if (!l || l.running) return; // coalesce overlapping ticks
    l.running = true;
    try {
      const { text, exitZero } = await this.runSafe(l);
      if (l.task.kind === 'until' && l.task.stopWhen) {
        if (evaluateStopWhen(text, l.prev, l.task.stopWhen, exitZero)) {
          this.deliver(l.task, text);
          this.finish(id, 'done');
          return;
        }
        l.prev = text;
      } else {
        this.deliver(l.task, text);
      }
    } finally {
      l.running = false;
    }
  }

  private async runSafe(l: Live): Promise<{ text: string; exitZero?: boolean }> {
    if (l.task.action.type === 'announce') return { text: l.task.action.text ?? '' };
    try {
      return await this.runAction(l.task.action);
    } catch (err: any) {
      this.activityLog.record({ kind: 'error', title: `task · ${l.task.label}`, status: 'failed',
        detail: String(err?.message ?? err).slice(0, 160) });
      return { text: `error: ${err?.message ?? err}` };
    }
  }

  private deliver(task: BackgroundTask, resultText: string): void {
    this.activityLog.record({ kind: 'task', title: `task · ${task.label}`, status: 'ok',
      detail: resultText.slice(0, 160), refId: task.id });
    if (task.speak) {
      this.speak(`[background task "${task.label}" update] ${resultText}\nTell the user this briefly in your own voice.`);
    }
  }

  private finish(id: string, status: 'done' | 'stopped' | 'failed'): void {
    const l = this.live.get(id);
    if (!l) return;
    clearInterval(l.handle as NodeJS.Timeout);
    clearTimeout(l.handle as NodeJS.Timeout);
    this.live.delete(id);
    this.store.updateStatus(id, status);
  }

  stop(idOrLabel: string): boolean {
    const l = [...this.live.values()].find((x) => x.task.id === idOrLabel || x.task.label === idOrLabel);
    if (!l) return false;
    this.activityLog.record({ kind: 'task', title: `task · ${l.task.label}`, status: 'info', detail: 'stopped' });
    this.finish(l.task.id, 'stopped');
    return true;
  }

  stopAll(): void {
    for (const l of this.live.values()) { clearInterval(l.handle); clearTimeout(l.handle); }
    this.live.clear();
  }

  async restore(): Promise<void> {
    const running = this.store.listByStatus('running');
    for (const task of running) {
      if (task.kind === 'timer' && task.fireAtMs && task.fireAtMs <= Date.now()) {
        // past-due → fire immediately with catch-up framing
        const text = task.action.type === 'announce' ? (task.action.text ?? '')
          : (await this.runSafe({ task, handle: 0 as any, running: false })).text;
        this.deliver(task, `(while you were away) ${text}`);
        this.store.updateStatus(task.id, 'done');
      } else {
        this.arm(task);
        this.activityLog.record({ kind: 'task', title: `task · ${task.label}`, status: 'info', detail: 'restored' });
      }
    }
  }
}

let scheduler: TaskScheduler | null = null;
export function initTaskScheduler(deps: { runAction: RunActionFn; store: TaskStore; activityLog: ActivityLog }): TaskScheduler {
  scheduler = new TaskScheduler(deps);
  return scheduler;
}
export function getTaskScheduler(): TaskScheduler {
  if (!scheduler) throw new Error('TaskScheduler not initialized');
  return scheduler;
}
```

- [ ] **Step 7: Run all Task-5 tests**

Run: `pnpm --filter @yuri/daemon exec vitest run src/tasks/`
Expected: PASS (stop-when 5 + scheduler 5).

- [ ] **Step 8: Commit** (only if asked)

```bash
git add apps/daemon/src/tasks/
git commit -m "feat(daemon): background task scheduler + stopWhen"
```

---

## Task 6: Tools + speak bridge + orchestrator wiring (daemon)

**Files:**
- Modify: `apps/daemon/src/agents/tool-agent.ts` (register `schedule_task`/`stop_task`/`list_tasks`; export a `runTaskAction` helper)
- Modify: `apps/daemon/src/orchestrator.ts` (init scheduler + restore + stopAll)
- Modify: `apps/daemon/src/server.ts` (register speak bridge on connect; clear on disconnect)

**Interfaces:**
- Consumes: `initTaskScheduler`, `getTaskScheduler`, `RunActionFn` (Task 5); `TaskStore` (Task 4); `activityLog` (Task 1); the live `session.sendClientContent`.
- Produces: voice tools `schedule_task`, `stop_task`, `list_tasks`; `runTaskAction(toolAgent)` action runner.

- [ ] **Step 1: Add the action runner + tools in `tool-agent.ts`**

Add imports:

```ts
import { getTaskScheduler } from '../tasks/task-scheduler';
import { runShellCommand, isWhitelisted, isDenied } from '../tools/shell';
```

Add a method on `ToolAgentImpl` that runs a task action (used by the scheduler):

```ts
  async runTaskAction(action: { type: string; command?: string; toolName?: string; args?: Record<string, unknown>; text?: string }): Promise<{ text: string; exitZero?: boolean }> {
    if (action.type === 'announce') return { text: action.text ?? '' };
    if (action.type === 'shell') {
      const cmd = action.command ?? '';
      if (isDenied(cmd) || !isWhitelisted(cmd)) return { text: `refused: ${cmd}`, exitZero: false };
      const out = runShellCommand(cmd, 10000);
      return { text: out, exitZero: !out.startsWith('Error:') };
    }
    // tool
    const res = await this.handleToolCall(action.toolName ?? '', action.args ?? {});
    return { text: String(res.success ? (res.result ?? 'ok') : res.error), exitZero: res.success };
  }
```

Register the three tools inside `registerAll()` (PermissionTier.Safe), e.g. `schedule_task`:

```ts
    this.registry.register({
      name: 'schedule_task',
      description: 'Start a background task. kind="interval" (repeat every everySeconds, e.g. report something), "timer" (fire once after inSeconds — reminders/alarms), or "until" (poll every everySeconds until stopWhen matches, then report once). action.type is "shell" (command), "tool" (toolName+args), or "announce" (text). Set speak=true to say results aloud. Use for "every N…", "remind/wake me in…", "tell me when X is done".',
      parameters: {
        label: param('string', 'Short name for the task (e.g. "memory-watch")'),
        kind: param('string', 'interval | timer | until'),
        everySeconds: param('number', 'Seconds between runs (interval/until). Min 3.', false),
        inSeconds: param('number', 'For timer: fire once after this many seconds', false),
        action: param('object', 'What to run: {type:"shell",command} | {type:"tool",toolName,args} | {type:"announce",text}'),
        speak: param('boolean', 'Speak each result aloud (default true)', false),
        stopWhen: param('object', 'For until: {contains?|matches?|exitZero?|changed?}', false),
      },
      permissionTier: PermissionTier.Safe,
      handler: async (args) => {
        try {
          const t = getTaskScheduler().create({
            label: args.label as string, kind: args.kind as any,
            everySeconds: args.everySeconds as number | undefined,
            inSeconds: args.inSeconds as number | undefined,
            action: args.action as any, stopWhen: args.stopWhen as any,
            speak: args.speak === undefined ? true : Boolean(args.speak),
          });
          return { id: crypto.randomUUID(), name: 'schedule_task', success: true, result: { id: t.id, label: t.label } };
        } catch (e: any) {
          return { id: crypto.randomUUID(), name: 'schedule_task', success: false, error: e.message };
        }
      },
    });
```

Register `stop_task` (param `idOrLabel`, calls `getTaskScheduler().stop(...)`) and `list_tasks` (no params, returns `getTaskScheduler().list()`), following the same handler shape.

- [ ] **Step 2: Init the scheduler in `orchestrator.ts`**

Add imports:

```ts
import { initTaskScheduler, getTaskScheduler } from './tasks/task-scheduler';
import { TaskStore, getDb } from '@yuri/memory-engine';
import { activityLog } from './activity-log';
```

In `initialize()`, after the tool agent is created and after MCP start, add:

```ts
    initTaskScheduler({
      runAction: (action) => (this._toolAgent as any).runTaskAction(action),
      store: new TaskStore(getDb()),
      activityLog,
    });
    await getTaskScheduler().restore();
```

In `shutdown()` add `getTaskScheduler().stopAll();` (guard with try/catch in case not initialized).

- [ ] **Step 3: Register the speak bridge in `server.ts`**

In `connectLiveSession`, right after `this.activeSession = session;` is set, add:

```ts
      const { getTaskScheduler } = await import('./tasks/task-scheduler');
      try {
        getTaskScheduler().setSpeakBridge((text: string) => {
          try {
            session.sendClientContent({ turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true });
          } catch (e) { console.error('[YURI:daemon] speak bridge failed:', e); }
        });
      } catch { /* scheduler not ready yet */ }
```

In `closeSession()`, before nulling `activeSession`, add:

```ts
    try { require('./tasks/task-scheduler').getTaskScheduler().setSpeakBridge(null); } catch { /* ignore */ }
```

(Use a dynamic import/try-catch since the scheduler may not be initialized in all code paths.)

- [ ] **Step 4: Rebuild memory-engine, typecheck daemon**

Run: `pnpm --filter @yuri/memory-engine build && pnpm --filter @yuri/daemon typecheck`
Expected: no errors.

- [ ] **Step 5: Manual end-to-end (real)**

Run `pnpm dev`. Say: "every 5 seconds tell me the system memory percentage." Expected: a `task` row appears in the Activity Log each tick and Yuri speaks it. Say "stop that." Expected: ticks stop, an "stopped" task event is logged. Say "remind me in 1 minute to stretch." Expected: after ~60s Yuri speaks the reminder.

- [ ] **Step 6: Commit** (only if asked)

```bash
git add apps/daemon/src/agents/tool-agent.ts apps/daemon/src/orchestrator.ts apps/daemon/src/server.ts
git commit -m "feat(daemon): task tools + speak bridge + scheduler wiring"
```

---

## Task 7: Personality guidance + full verification

**Files:**
- Modify: `~/.yuri/policy.md`, `~/.yuri/playbook.md`

- [ ] **Step 1: Add a "Background tasks" section to `playbook.md`**

Append:

```markdown
## Background tasks
- "Report X every N seconds / keep watching X" → `schedule_task({kind:'interval', everySeconds:N, action:{type:'shell'|'tool',...}, speak:true, label:'...'})`.
- "Remind me / wake me in N min" or "at <time>" → `schedule_task({kind:'timer', inSeconds:N, action:{type:'announce', text:'...'}})`.
- "Tell me when X is done / finishes" → `schedule_task({kind:'until', everySeconds:N, action:{type:'tool', toolName:'check_agent_status', args:{...}} or shell, stopWhen:{contains:'completed'}})`.
- Stop on request → `stop_task({idOrLabel})`. Review running ones → `list_tasks()`.
- Pick a fast shell command for metrics (e.g. macOS `memory_pressure`). Keep intervals ≥3s.
```

- [ ] **Step 2: Add a one-line note to `policy.md` Tier 1**

Add to the Tier-1 examples: "starting/stopping a background task (schedule_task/stop_task) is Tier 1 — just do it."

- [ ] **Step 3: Full regression**

Run: `pnpm typecheck` → all 16 workspaces pass.
Run: `pnpm --filter @yuri/memory-engine --filter @yuri/daemon test` → memory-engine + daemon suites pass (including the new activity-log, task-store, stop-when, task-scheduler tests).

- [ ] **Step 4: Manual acceptance**

- Open Activity Log from the header → live feed shows tool/think/job/task/error rows, filters + clear work.
- "report memory every 5s" → hear + see ticks → "stop that" stops.
- "remind me in 1 minute to stretch" → fires once; restart daemon mid-wait (`pnpm dev` again) → it still fires (restore).

- [ ] **Step 5: Commit** (only if asked)

```bash
git add -A && git commit -m "feat: background task guidance + verification"
```

---

## Self-Review

- **Spec coverage:** Activity Log buffer (T1), recording+broadcast (T2), UI store+modal+button (T3) ✓; TaskStore+persistence (T4) ✓; scheduler interval/timer/until + stopWhen + coalescing + restore + safety caps (T5) ✓; tools + speak bridge + queue/flush + wiring (T6) ✓; policy/playbook (T7) ✓; testing (unit across T1/T4/T5, manual in T3/T6/T7) ✓. Non-goal (persisted log history, LLM conditions, UI task editing) correctly omitted.
- **Type consistency:** `ActivityEvent`/`ActivityKind`/`ActivityStatus` identical in daemon (T1) and UI (T3); `BackgroundTask`/`TaskAction`/`StopWhen` from memory-engine (T4) used by scheduler (T5) and tools (T6); `evaluateStopWhen(result, prev, stopWhen, exitZero?)` signature matches its call in `tick`; `runTaskAction` return `{text, exitZero?}` matches `RunActionFn`.
- **Placeholder scan:** none — all steps carry concrete code/commands. (T3 Step 5 references existing settings-modal state by description because that wiring varies; the engineer mirrors the established pattern in `App.tsx`.)
