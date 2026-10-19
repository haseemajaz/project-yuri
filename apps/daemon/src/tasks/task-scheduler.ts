// apps/daemon/src/tasks/task-scheduler.ts
import type { TaskStore, BackgroundTask, TaskAction, StopWhen, TaskKind } from '@yuri/memory-engine';
import type { ActivityLog } from '../activity-log';
import { describeError } from '../activity-log';
import { evaluateStopWhen } from './stop-when';

export type RunActionFn = (action: TaskAction) => Promise<{ text: string; exitZero?: boolean }>;
export type SpeakFn = (text: string) => void;
export type NotifyFn = (title: string, body: string) => void;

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
  private notifyBridge: NotifyFn | null = null;
  private changeListener: (() => void) | null = null;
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

  /** Desktop notification when a watch fires — the user may be nowhere near the voice. */
  setNotifyBridge(fn: NotifyFn | null): void {
    this.notifyBridge = fn;
  }

  /** Told whenever the set of live tasks changes (create, finish, stop, restore) — the
   *  Routines page's "Running tasks" list is pushed from here. */
  setChangeListener(fn: (() => void) | null): void {
    this.changeListener = fn;
  }

  private changed(): void {
    try { this.changeListener?.(); } catch (e) { console.error('[YURI:tasks] change listener failed:', e); }
  }

  private flushSpeak(): void {
    if (!this.speakBridge) return;
    while (this.speakQueue.length) this.speakBridge(this.speakQueue.shift()!);
  }

  private speak(text: string): void {
    if (this.speakBridge) this.speakBridge(text);
    else this.speakQueue.push(text); // disconnected → flush on reconnect
  }

  /** Public: speak now if a session is live, else queue and deliver when the user re-streams. */
  announce(text: string): void {
    this.speak(text);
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
    // A watch on a URL or CI run means "until it succeeds" unless told otherwise.
    const typedProbe = input.action?.type === 'http' || input.action?.type === 'ci';
    const stopWhen = input.stopWhen ?? (input.kind === 'until' && typedProbe ? { exitZero: true } : undefined);
    const fireAtMs = input.kind === 'timer'
      ? (input.atTimeMs ?? Date.now() + (input.inSeconds ?? 0) * 1000)
      : undefined;
    const task: BackgroundTask = {
      id: `task_${crypto.randomUUID().split('-')[0]}`,
      label: input.label, kind: input.kind, everySeconds: input.everySeconds,
      fireAtMs, action: input.action, stopWhen, speak: input.speak,
      status: 'running', createdAt: Date.now(),
    };
    this.store.save(task);
    this.activityLog.record({ kind: 'task', title: `task · ${task.label}`, status: 'running', refId: task.id,
      detail: this.describe(task) });
    this.arm(task);
    this.changed();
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
    this.notify(l.task, text);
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
          this.notify(l.task, text);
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
        detail: String(err?.message ?? err).slice(0, 160),
        debug: {
          error: describeError(err),
          facts: { task: l.task.label, id: String((l.task as any).id ?? ''), action: JSON.stringify(l.task.action) },
        } });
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

  private notify(task: BackgroundTask, text: string): void {
    try { this.notifyBridge?.(`Yuri — ${task.label}`, text.slice(0, 200)); } catch { /* best effort */ }
  }

  private finish(id: string, status: 'done' | 'stopped' | 'failed'): void {
    const l = this.live.get(id);
    if (!l) return;
    clearInterval(l.handle as NodeJS.Timeout);
    clearTimeout(l.handle as NodeJS.Timeout);
    this.live.delete(id);
    this.store.updateStatus(id, status);
    this.changed();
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
    if (running.length) this.changed();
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
