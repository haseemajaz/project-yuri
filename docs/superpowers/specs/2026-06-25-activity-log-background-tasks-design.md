# Yuri Activity Log + Background Task Engine (v1) — Design

**Date:** 2026-06-25
**Status:** Approved (pending spec review)
**Scope:** Two related features. (A) An **Activity Log** modal, opened from the dashboard header, showing a live unified feed of everything Yuri does (tool calls, `think`, background tasks, jobs, errors). (B) A **Background Task Engine** that lets Yuri start/monitor/stop scheduled tasks — recurring reports ("every 5s tell me memory %"), one-shot timers/reminders/alarms ("remind me in 30 min"), and poll-until-done ("tell me when job X finishes") — each running shell/tools and **speaking + logging** its result, surviving daemon restarts.

## Background / Problem

Yuri (Electron UI ⇄ WebSocket daemon ⇄ Gemini Live) already emits some tool events to a sidebar widget (`backend_tool_start`/`backend_tool_end` → `stores/tools.ts` → `ToolInvocationsWidget`), but there is **no unified, full-screen view** of what she's doing, and no `think`/job/error visibility. Separately, Yuri can only act on demand — she cannot run anything on a schedule, remind the user later, or watch for a condition and report back. Both gaps are addressed here, and they reinforce each other: background-task activity is surfaced in the Activity Log.

Confirmed enabling facts: the Gemini Live session exposes `session.sendClientContent({ turns, turnComplete })` (verified in `@google/genai`), which lets the daemon inject a turn so Yuri **proactively speaks** a scheduled result. The daemon already broadcasts state to the UI via `this.send(ws, …)` and pushes snapshots on connect (`memory_sync` pattern in `apps/daemon/src/server.ts`). The SQLite DB (`packages/memory-engine/src/db.ts`, `getDb()`) is the natural home for task persistence.

## Goals

- A dashboard-openable Activity Log modal showing a live, color-coded feed of recent activity (last ~200 events), with kind filters and clear.
- Yuri can schedule three task kinds (interval / one-shot timer / poll-until-condition), each running a shell command, a registered tool, or a plain announcement, and **speaking + logging** results.
- Tasks persist to SQLite and are restored on daemon boot (a reminder set before a restart still fires).
- Yuri can list and stop tasks by voice.

## Non-Goals (explicit follow-ups)

- Persisted, browsable Activity Log history across restarts (v1 is a live in-memory ring buffer).
- Free-form natural-language conditions judged by an LLM each tick — `until` conditions are bounded predicates on the action's output (no per-tick LLM).
- User-editable tasks from the UI (v1 task UI is read-only via the Activity Log; create/stop is via voice).
- Cron-style calendar schedules (e.g. "every weekday at 9am"). v1 covers interval seconds and a single absolute/relative fire time.

---

## Feature A — Activity Log

### A1. Daemon: activity event ring buffer

New `apps/daemon/src/activity-log.ts` — an in-memory ring buffer (singleton `activityLog`), parallel to `persistentMemory`:

```ts
export type ActivityKind = 'tool' | 'think' | 'job' | 'task' | 'mcp' | 'error' | 'system';
export type ActivityStatus = 'running' | 'ok' | 'failed' | 'info';

export interface ActivityEvent {
  id: string;
  ts: number;          // epoch ms
  kind: ActivityKind;
  title: string;       // e.g. "tool · run_shell_command", "task · memory-watch"
  detail?: string;     // short human line (e.g. result preview, spoken text)
  status: ActivityStatus;
  refId?: string;      // correlate start/end (tool call id, task id, job id)
}

class ActivityLog {
  record(e: Omit<ActivityEvent,'id'|'ts'> & { id?: string; ts?: number }): ActivityEvent
  update(refId: string, patch: Partial<ActivityEvent>): void  // flip running→ok/failed in place
  list(): ActivityEvent[]   // newest-last, capped at MAX=200
  onChange?: (e: ActivityEvent) => void  // single-event broadcast hook
}
```

The buffer caps at 200 (drop oldest). `record` fires `onChange(event)`; `update` mutates the matching `refId` entry and fires `onChange` with the updated event.

### A2. Recording call sites (daemon)

- **Tools:** in `server.handleToolCall` ([server.ts](apps/daemon/src/server.ts)), record `running` on start (refId = tool call id) and `update` to `ok`/`failed` on completion, for both backend and browser tools. `think` gets `kind:'think'`; everything else `kind:'tool'`.
- **Jobs:** in `dispatch_subagent`/`check_agent_status` handlers ([tool-agent.ts](apps/daemon/src/agents/tool-agent.ts)) and `job-manager` close → `kind:'job'`.
- **Tasks:** the scheduler (Feature B) records `kind:'task'` on schedule/tick/fire/stop.
- **Errors:** Gemini errors, opencode provider failures, MCP failures → `kind:'error'`, status `failed`.
- **MCP:** server connect/disconnect → `kind:'mcp'`.

### A3. Transport

In `server.ts` `start()`, wire `activityLog.onChange = (event) => send {type:'activity', event}` to the active ws (mirrors `persistentMemory.onChange`). On client connect, send `{type:'activity_snapshot', events: activityLog.list()}` (next to the existing `memory_sync` send).

### A4. UI

- `apps/desktop-ui/src/renderer/stores/activity.ts` — zustand store (mirrors `stores/tools.ts`): `events: ActivityEvent[]` (cap 200), `addEvent`, `upsertEvent` (by id/refId), `setSnapshot`, `clear`.
- `useDaemonSocket.ts` — handle `activity` (upsert) and `activity_snapshot` (setSnapshot), next to the existing cases.
- `apps/desktop-ui/src/renderer/components/modals/ActivityLogModal.tsx` — built on `components/overlays/GenericModal.tsx` (pass `title="ACTIVITY LOG"`, custom children). Renders the feed: per-row leading icon in a kind-tinted square, `title`, muted `detail`, relative time, status pill; newest on top; kind filter chips (All/Tools/Think/Tasks/Jobs/Errors) filtering client-side; a Clear button (`store.clear()`); auto-scroll/cap. Matches the approved mockup (dark panel, cyan mono header, kind colors: tool=cyan, think=purple, task=emerald, job=amber, error=rose, mcp=blue).
- Header entry point: add an "Activity" icon button (pulse icon) in `components/header/HeaderActions.tsx` next to the settings gear, with an `onActivityClick` prop; open-state held where the settings modal state lives (`App.tsx` / ui store), mirroring `onSettingsClick`.

---

## Feature B — Background Task Engine

### B1. Data model

```ts
export type TaskKind = 'interval' | 'timer' | 'until';
export type TaskStatus = 'running' | 'done' | 'stopped' | 'failed';

export interface TaskAction {
  type: 'shell' | 'tool' | 'announce';
  command?: string;                 // shell
  toolName?: string; args?: object; // tool
  text?: string;                    // announce
}

export interface StopWhen {        // 'until' only — bounded predicate on action result text
  contains?: string;
  matches?: string;                 // regex source
  exitZero?: boolean;               // shell exit success
  changed?: boolean;                // result differs from previous tick
}

export interface BackgroundTask {
  id: string; label: string;
  kind: TaskKind;
  everySeconds?: number;            // interval & until
  fireAtMs?: number;                // timer
  action: TaskAction;
  stopWhen?: StopWhen;              // until
  speak: boolean;                   // speak result (default true)
  status: TaskStatus;
  createdAt: number;
}
```

### B2. Scheduler — `apps/daemon/src/tasks/task-scheduler.ts`

Singleton `taskScheduler` holding live `setInterval`/`setTimeout` handles keyed by task id.

- `create(task)` → validate (min interval 3s; max 20 active tasks), persist, arm timer, record an Activity event, return the task.
- `stop(idOrLabel)` → clear timer, mark `stopped`, persist, record. `list()` → active tasks.
- **interval:** every `everySeconds`, `runAction` → `deliver`. Coalesce: skip a tick if the previous run is still pending.
- **timer:** `setTimeout(fireAtMs − now)` → `runAction`/announce → `deliver` → mark `done`.
- **until:** every `everySeconds`, `runAction` → evaluate `stopWhen` against the result; if met, `deliver` a completion line and stop (`done`); else keep polling.
- `restore()` (called at boot): reload `running` tasks from DB, re-arm. Past-due timers fire immediately with a "while you were away" framing; interval/until resume.

`runAction(action)` executes via the existing `ToolAgent`: `shell` → `run_shell_command` (its allow/deny-list applies); `tool` → `toolAgent.handleToolCall(toolName, args)`; `announce` → returns `text`. Returns a short result string (+ exit info for shell).

### B3. Delivery + speak bridge

`deliver(task, resultText)`:
1. `activityLog.record({ kind:'task', title:`task · ${task.label}`, detail: spokenOrResultPreview, status:'ok', refId: task.id })`.
2. If `task.speak`, call a `SpeakBridge.speak(text)` that the **server** registers (the server owns the live session). The server injects:
   `session.sendClientContent({ turns:[{ role:'user', parts:[{ text:`[background task "${label}" update] ${resultText}\nTell the user this briefly in your own voice.` }]}], turnComplete:true })`.
   If no live session is connected, **queue** the message; the server flushes the queue on next `connectLiveSession`. So reminders set while disconnected still get spoken when Yuri reconnects.
3. Speak coalescing/rate-limit: if an injected turn is still being spoken, queue rather than overlap (avoids talking over herself on fast intervals).

### B4. Persistence

New `tasks` table in `packages/memory-engine` (add to `db.ts` migrate + a small `TaskStore` in `src/task-store.ts` exported from the index): columns `id, label, kind, every_seconds, fire_at_ms, action_json, stop_when_json, speak, status, created_at`. `TaskStore`: `save(task)`, `updateStatus(id,status)`, `delete(id)`, `listByStatus('running')`. Defensive load (mirror existing stores).

### B5. Tools for the voice model (`tool-agent.ts`)

- `schedule_task` — params: `label` (string), `kind` ("interval"|"timer"|"until"), `everySeconds` (number, for interval/until), `inSeconds` or `atTime` (for timer — relative seconds or ISO/clock time), `action` (object: `{type, command?|toolName?+args?|text?}`), `speak` (bool, default true), `stopWhen` (object, until only). Calls `taskScheduler.create(...)`. Returns id+label.
- `stop_task` — param `idOrLabel`. Calls `taskScheduler.stop(...)`.
- `list_tasks` — returns active tasks (label, kind, schedule, status).

Update `~/.yuri/policy.md` + `playbook.md`: "every N…" → interval; "remind/wake me in/at…" → timer + announce; "tell me when X is done" → until + stopWhen; stop on user request via `stop_task`.

### B6. Wiring & lifecycle

- Construct `taskScheduler` in `orchestrator.initialize()` with `{ toolAgent, db, activityLog }`; call `taskScheduler.restore()` after tools/MCP are ready; `taskScheduler.stopAll()` (clear timers, leave DB) in `shutdown()`.
- The **server** registers the speak bridge (`taskScheduler.setSpeakBridge(fn)`) when a live session connects, clears it on disconnect, and flushes queued spoken messages on connect.

### B7. Safety

- Min interval 3s; max 20 active tasks; reject otherwise with a clear tool error.
- Shell actions pass through the existing `isDenied`/`isWhitelisted` gate ([tools/shell.ts](apps/daemon/src/tools/shell.ts)).
- Speak coalescing prevents overlapping speech; intervals that overrun are skipped, not queued unbounded.

---

## Components & Interfaces

- `apps/daemon/src/activity-log.ts` — `ActivityLog` + `activityLog` singleton + types. Pure in-memory.
- `apps/daemon/src/tasks/task-scheduler.ts` — `TaskScheduler` + `taskScheduler` singleton. Timers + delivery; depends on `ToolAgent`, `TaskStore`, `activityLog`, `SpeakBridge`.
- `packages/memory-engine/src/db.ts` (+`task-store.ts`, index export) — `tasks` table + `TaskStore`.
- `apps/daemon/src/server.ts` — record tool/think/error/mcp events; broadcast `activity`/`activity_snapshot`; register speak bridge + flush queue.
- `apps/daemon/src/agents/tool-agent.ts` — register `schedule_task`/`stop_task`/`list_tasks`; record job activity.
- `apps/daemon/src/orchestrator.ts` — construct scheduler, `restore()`, shutdown.
- `apps/desktop-ui/src/renderer/` — `stores/activity.ts`; `activity`/`activity_snapshot` handling in `useDaemonSocket.ts`; `components/modals/ActivityLogModal.tsx`; header button in `HeaderActions.tsx` + open-state in `App.tsx`/ui store.
- `~/.yuri/policy.md`, `~/.yuri/playbook.md` — task scheduling guidance.

## Data Flow

1. Any action → daemon `activityLog.record/update` → `onChange` → `{type:'activity'}` → UI store → modal updates live. On connect, snapshot backfills.
2. User: "every 5s tell me memory %." → Yuri calls `schedule_task({kind:'interval', everySeconds:5, action:{type:'shell', command:'memory_pressure'}, speak:true, label:'memory-watch'})` → scheduler persists + arms. Each tick: run shell → `deliver` → record activity + inject a turn → Yuri speaks "Memory is at 73%."
3. User: "stop that." → Yuri calls `stop_task({idOrLabel:'memory-watch'})` → timer cleared, status `stopped`, activity recorded.
4. "Remind me in 30 min to stretch." → `schedule_task({kind:'timer', inSeconds:1800, action:{type:'announce', text:'time to stretch'}})` → fires once → speaks. Survives restart via `restore()`.
5. "Tell me when job_a1b2 finishes." → `schedule_task({kind:'until', everySeconds:10, action:{type:'tool', toolName:'check_agent_status', args:{jobId:'job_a1b2'}}, stopWhen:{contains:'completed'}})` → polls; on match, speaks once and stops.

## Error Handling

- Action throws / shell denied → record `failed` activity; for interval/until keep the task alive (log the error, don't crash); deliver a brief spoken error only if `speak` and it's persistent.
- No live session at delivery → queue spoken message; flush on next connect (activity still recorded immediately).
- DB unreadable → scheduler starts with no restored tasks (logged), in-memory scheduling still works.
- Invalid `schedule_task` args (bad kind, interval < 3s, > max tasks) → tool returns `success:false` with a clear message; nothing armed.
- Ring buffer overflow → oldest dropped silently (by design).

## Testing

**Unit (vitest, fake timers):**
- `ActivityLog`: record caps at 200 (oldest dropped); `update` flips status in place by refId; `onChange` fires per event.
- `TaskScheduler`: interval fires N times across advanced time; timer fires exactly once at `fireAtMs`; until polls and stops when `stopWhen` matches (test `contains`, `matches`, `exitZero`, `changed`); coalescing skips overlapping ticks; min-interval/max-tasks validation rejects.
- `TaskStore`: save/update/delete/listByStatus round-trip; `restore()` re-arms running tasks and fires past-due timers once.
- `stopWhen` predicate evaluation in isolation.
- Speak bridge: when unset, messages queue and flush on set.

**Manual:**
- "report memory every 5s" → hear it + see ticks in Activity Log → "stop that" stops it.
- "remind me in 1 minute to stretch" → fires once, spoken; restart daemon mid-wait → still fires.
- Open Activity Log from the header → live feed of tool calls, `think`, ticks, job status, errors with correct colors/filters.

## Rollout

1. `ActivityLog` + tests, then daemon recording + broadcast, then UI store + modal + header button (Feature A end-to-end and independently useful).
2. `TaskStore` + `db.ts` migration + tests.
3. `TaskScheduler` + tests (fake timers), then tools + speak bridge + orchestrator wiring.
4. `~/.yuri` policy/playbook updates.
5. Manual verification (above). No git commits by the implementer — work stays on `main`; user commits manually.
