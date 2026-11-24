// apps/daemon/src/routines/service.ts
//
// The one front door to routines: validation, CRUD, the dashboard's views, the form preview and
// the delivery decisions (what is spoken, notified, or left for the next greeting). It owns the
// RoutineRunner and reaches speech / notifications / cards only through RoutineBridges, which the
// server sets once a session exists — until then (e.g. interrupted runs failed during start()),
// finished runs are simply held for the next greeting.

import { randomUUID } from 'node:crypto';
import type {
  DeliveredVia, Routine, RoutineDelivery, RoutineRun, RoutineRunStatus, RoutineSchedule, RoutineStore,
} from '@yuri/memory-engine';
import type { ActivityLog } from '../activity-log';
import { composeGreetingNote, composeNowSpeech, planGreetingDelivery, type DeliverableRun, type GreetingStyle } from './delivery';
import type { RoutineGrants } from './grants';
import { RoutineRunner, type RoutineRunnerDeps } from './runner';
import {
  describeDelivery, describeNextRun, describeSchedule, formatLocalDate, formatLocalTime, nextRunAt,
  systemTimeZone, validateSchedule,
} from './schedule';
import { BRAIN_IDS, type BrainId } from '../brain/brain-choice';

export const MAX_ROUTINES = 50;
const NAME_MAX = 60;
const INSTRUCTION_MAX = 4000;
const NOTIFY_MAX = 200;
const DELIVERIES: readonly RoutineDelivery[] = ['next_greeting', 'now', 'quiet'];

export interface RoutineInput { name: string; instruction: string; schedule: unknown; delivery?: string; allowChanges?: boolean; agent?: string; model?: string }

export interface RunView {
  id: string; routineId: string; scheduledFor: number; startedAt: number | null; finishedAt: number | null;
  status: RoutineRunStatus; summary: string | null; detailsMd: string | null; error: string | null; late: boolean;
  deliveredVia: DeliveredVia | null;
}

export interface RoutineView {
  id: string; name: string; instruction: string; schedule: RoutineSchedule; delivery: RoutineDelivery;
  allowChanges: boolean; enabled: boolean; createdAt: number; nextRunAt: number | null;
  scheduleText: string; deliveryText: string; nextRunText: string | null; running: boolean; lastRun: RunView | null;
  agent?: string; model?: string;
}

export interface RoutineCard {
  runId: string; routineId: string; name: string; at: number; status: RoutineRunStatus;
  summary: string | null; detailsMd: string | null; error: string | null;
}

/** A greeting note planned but not yet handed out: commitGreeting marks its runs delivered. */
export interface PendingGreeting { note: string; cards: RoutineCard[]; runIds: string[] }

export type RoutineResult = { ok: true; routine: Routine; nextRunText: string | null } | { ok: false; error: string };

export interface RoutineBridges {
  isVoiceLive(): boolean;
  speak(text: string): void;
  notify(title: string, body: string): void;
  showCards(cards: RoutineCard[]): void;
  changed(): void;
}

export interface RoutineServiceDeps {
  store: RoutineStore;
  startJob: RoutineRunnerDeps['startJob'];
  cancelJob: RoutineRunnerDeps['cancelJob'];
  activityLog: Pick<ActivityLog, 'record'>;
  grants: RoutineGrants;
  now?: () => number;
  tz?: () => string;
}

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });

export class RoutineService {
  private readonly store: RoutineStore;
  private readonly activityLog: Pick<ActivityLog, 'record'>;
  private readonly now: () => number;
  private readonly tz: () => string;
  private readonly runner: RoutineRunner;
  private bridges: RoutineBridges | null = null;

  constructor(deps: RoutineServiceDeps) {
    this.store = deps.store;
    this.activityLog = deps.activityLog;
    this.now = deps.now ?? Date.now;
    this.tz = deps.tz ?? systemTimeZone;
    this.runner = new RoutineRunner({
      store: deps.store, startJob: deps.startJob, cancelJob: deps.cancelJob, grants: deps.grants,
      activityLog: deps.activityLog, now: this.now, tz: this.tz,
      onChanged: () => this.notifyChanged(),
      onRunFinished: (run, routine) => this.handleFinished(run, routine),
    });
  }

  setBridges(b: RoutineBridges | null): void { this.bridges = b; }
  start(): void { this.runner.start(); }
  stop(): void { this.runner.stop(); }

  resolve(idOrName: string): Routine | undefined {
    if (typeof idOrName !== 'string') return undefined;
    const key = idOrName.trim();
    if (!key) return undefined;
    return this.store.get(key) ?? this.store.findByName(key);
  }

  create(input: RoutineInput): RoutineResult {
    if (!input || typeof input !== 'object') return fail('A routine needs a name, an instruction and a schedule.');
    if (this.store.list().length >= MAX_ROUTINES) {
      return fail(`You already have ${MAX_ROUTINES} routines — delete one before adding another.`);
    }
    const name = this.checkName(input.name, null);
    if (typeof name !== 'string') return name;
    const instruction = checkInstruction(input.instruction);
    if (typeof instruction !== 'string') return instruction;
    const delivery = checkDelivery(input.delivery ?? 'next_greeting');
    if (typeof delivery !== 'string') return delivery;
    const v = validateSchedule(input.schedule);
    if (!v.ok) return fail(v.error);

    // Validate agent if provided
    let agent: string | undefined;
    if (input.agent !== undefined) {
      if (input.agent !== null && input.agent !== '' && !BRAIN_IDS.includes(input.agent as BrainId)) {
        return fail(`Unknown agent "${input.agent}". Use one of: ${BRAIN_IDS.join(', ')}.`);
      }
      agent = input.agent || undefined;
    }

    // Validate model if provided (basic non-empty check; brain router will validate at runtime)
    let model: string | undefined;
    if (input.model !== undefined) {
      if (input.model !== null && input.model !== '' && typeof input.model !== 'string') {
        return fail('Model must be a string.');
      }
      model = input.model || undefined;
    }

    const now = this.now();
    const next = this.firstRun(v.schedule, now, now);
    if (typeof next !== 'number') return next;

    const routine: Routine = {
      id: `rt_${randomUUID().split('-')[0]}`, name, instruction, schedule: v.schedule, delivery,
      allowChanges: input.allowChanges === true, enabled: true, createdAt: now, updatedAt: now,
      anchorAt: now, nextRunAt: next, lastRunId: null,
      agent, model,
    };
    this.store.save(routine);
    this.mutated(routine, 'created');
    return { ok: true, routine, nextRunText: describeNextRun(next, now, this.tz()) };
  }

  update(idOrName: string, patch: Partial<RoutineInput>): RoutineResult {
    const r = this.resolve(idOrName);
    if (!r) return notFound(idOrName);
    const p = patch ?? {};
    const next: Routine = { ...r };
    if (p.name !== undefined) {
      const name = this.checkName(p.name, r.id);
      if (typeof name !== 'string') return name;
      next.name = name;
    }
    if (p.instruction !== undefined) {
      const instruction = checkInstruction(p.instruction);
      if (typeof instruction !== 'string') return instruction;
      next.instruction = instruction;
    }
    if (p.delivery !== undefined) {
      const delivery = checkDelivery(p.delivery);
      if (typeof delivery !== 'string') return delivery;
      next.delivery = delivery;
    }
    if (p.allowChanges !== undefined) next.allowChanges = p.allowChanges === true;

    // Handle agent patch (null/empty string clears it)
    if (p.agent !== undefined) {
      if (p.agent !== null && p.agent !== '' && !BRAIN_IDS.includes(p.agent as BrainId)) {
        return fail(`Unknown agent "${p.agent}". Use one of: ${BRAIN_IDS.join(', ')}.`);
      }
      next.agent = p.agent || undefined;
    }

    // Handle model patch (null/empty string clears it)
    if (p.model !== undefined) {
      if (p.model !== null && p.model !== '' && typeof p.model !== 'string') {
        return fail('Model must be a string.');
      }
      next.model = p.model || undefined;
    }

    const now = this.now();
    if (p.schedule !== undefined) {
      const v = validateSchedule(p.schedule);
      if (!v.ok) return fail(v.error);
      // An unchanged schedule keeps its anchor and next slot (re-anchoring would shift an `every` grid).
      if (JSON.stringify(v.schedule) !== JSON.stringify(r.schedule)) {
        const first = this.firstRun(v.schedule, now, now);
        if (typeof first !== 'number') return first;
        next.schedule = v.schedule;
        next.anchorAt = now;
        next.nextRunAt = first;
        // A once that already fired was disabled; giving it a new future time arms it again.
        if (r.schedule.type === 'once' && r.nextRunAt === null && !r.enabled) next.enabled = true;
      }
    }
    next.updatedAt = now;
    this.store.save(next);
    this.mutated(next, 'updated');
    return { ok: true, routine: next, nextRunText: this.nextRunText(next, now) };
  }

  setEnabled(idOrName: string, enabled: boolean): RoutineResult {
    const r = this.resolve(idOrName);
    if (!r) return notFound(idOrName);
    const now = this.now();
    if (r.enabled === enabled) return { ok: true, routine: r, nextRunText: this.nextRunText(r, now) };
    const next: Routine = { ...r, enabled, updatedAt: now };
    if (enabled) {
      // From now: a paused routine never catches up the slots it slept through.
      const first = this.firstRun(r.schedule, now, r.anchorAt);
      if (typeof first !== 'number') return first;
      next.nextRunAt = first;
    }
    // Pausing leaves a run already going to finish.
    this.store.save(next);
    this.mutated(next, enabled ? 'resumed' : 'paused');
    return { ok: true, routine: next, nextRunText: this.nextRunText(next, now) };
  }

  remove(idOrName: string): { ok: true } | Fail {
    const r = this.resolve(idOrName);
    if (!r) return notFound(idOrName);
    this.runner.cancelRoutine(r.id);
    this.store.delete(r.id);
    this.mutated(r, 'deleted');
    return { ok: true };
  }

  runNow(idOrName: string): { ok: true } | Fail {
    const r = this.resolve(idOrName);
    if (!r) return notFound(idOrName);
    return this.runner.runNow(r.id);
  }

  skipToday(idOrName: string): { ok: true } | Fail {
    const r = this.resolve(idOrName);
    if (!r) return notFound(idOrName);
    const res = this.runner.skipToday(r.id);
    return res.ok ? { ok: true } : fail(res.error ?? 'Nothing left to skip today');
  }

  preview(schedule: unknown, delivery?: string):
    { ok: true; nextRunAt: number | null; nextRunText: string | null; scheduleText: string; deliveryText: string } | Fail {
    const d = checkDelivery(delivery ?? 'next_greeting');
    if (typeof d !== 'string') return d;
    const v = validateSchedule(schedule);
    if (!v.ok) return fail(v.error);
    const now = this.now();
    const tz = this.tz();
    // Same rule as create: a time that has passed is reported, not previewed as "never".
    const next = this.firstRun(v.schedule, now, now);
    if (typeof next !== 'number') return next;
    return {
      ok: true, nextRunAt: next, nextRunText: describeNextRun(next, now, tz),
      scheduleText: describeSchedule(v.schedule, tz), deliveryText: describeDelivery(d),
    };
  }

  views(): RoutineView[] {
    const now = this.now();
    const tz = this.tz();
    return this.store.list().map((r) => {
      const last = this.store.listRuns(r.id, 1)[0];
      const nextAt = r.enabled ? r.nextRunAt : null;
      return {
        id: r.id, name: r.name, instruction: r.instruction, schedule: r.schedule, delivery: r.delivery,
        allowChanges: r.allowChanges, enabled: r.enabled, createdAt: r.createdAt, nextRunAt: nextAt,
        scheduleText: describeSchedule(r.schedule, tz), deliveryText: describeDelivery(r.delivery),
        nextRunText: nextAt === null ? null : describeNextRun(nextAt, now, tz),
        running: this.runner.isRunning(r.id), lastRun: last ? runView(last) : null,
        agent: r.agent, model: r.model,
      };
    });
  }

  runs(routineId: string, limit = 20): RunView[] {
    return this.store.listRuns(routineId, limit).map(runView);
  }

  /** True when a finished, undelivered result is waiting for a greeting (cheap; no marks). */
  hasPendingGreeting(): boolean {
    const routines = new Map(this.store.list().map((r) => [r.id, r]));
    return this.store.listUndelivered().some((run) => {
      const r = routines.get(run.routineId);
      return !!r && r.delivery !== 'quiet';
    });
  }

  /**
   * The greeting note for what is waiting, WITHOUT marking it spoken — commitGreeting does that
   * once it really goes out (in continuous mode the speech gate may hold it, or drop it with the
   * session). Superseded and stale runs are marked here: they are never spoken either way.
   */
  planGreetingNote(style: GreetingStyle = 'turn'): PendingGreeting | null {
    const routines = new Map(this.store.list().map((r) => [r.id, r]));
    const candidates: DeliverableRun[] = [];
    for (const run of this.store.listUndelivered()) {
      const routine = routines.get(run.routineId);
      if (routine && routine.delivery !== 'quiet') candidates.push({ run, routine });
    }
    if (candidates.length === 0) return null;
    const now = this.now();
    const tz = this.tz();
    const plan = planGreetingDelivery(candidates, now, tz);
    this.store.markDelivered(plan.superseded, 'superseded', now);
    this.store.markDelivered(plan.stale, 'stale', now);
    if (plan.superseded.length + plan.stale.length > 0) this.notifyChanged();
    const note = composeGreetingNote(plan, tz, style);
    if (!note) return null;
    const handedOut = [...plan.speak, ...plan.more];
    return { note, cards: handedOut.map((d) => card(d.run, d.routine)), runIds: handedOut.map((d) => d.run.id) };
  }

  /** Marks a planned note's runs spoken. False — say nothing — when they all went out another
   *  way since it was planned (e.g. a typed turn took them while the gate held this one). */
  commitGreeting(p: PendingGreeting): boolean {
    const open = new Set(this.store.listUndelivered().map((r) => r.id));
    const ids = p.runIds.filter((id) => open.has(id));
    if (ids.length === 0) return false;
    this.store.markDelivered(ids, 'spoken', this.now());
    this.notifyChanged();
    return true;
  }

  /** The note for the turn that is about to go to the model. Runs are marked delivered here,
   *  at hand-out: the turn is already on its way, and a second greeting must not repeat them. */
  takeGreetingNote(): { note: string; cards: RoutineCard[] } | null {
    const p = this.planGreetingNote('turn');
    if (!p || !this.commitGreeting(p)) return null;
    return { note: p.note, cards: p.cards };
  }

  activeRoutines(): Array<{ name: string; instruction: string }> {
    return this.store.list().filter((r) => r.enabled).map((r) => ({ name: r.name, instruction: r.instruction }));
  }

  // ── internals ──────────────────────────────────────────────────────────────

  /** The runner's onRunFinished. May fire during start() — before any bridges exist. */
  private handleFinished(run: RoutineRun, routine: Routine): void {
    const now = this.now();
    const b = this.bridges;
    if (routine.delivery === 'quiet') {
      this.store.markDelivered([run.id], 'quiet', now);
    } else if (routine.delivery === 'now') {
      const tz = this.tz();
      if (b?.isVoiceLive()) {
        b.speak(composeNowSpeech({ run, routine }, tz));
        this.store.markDelivered([run.id], 'spoken', now);
        b.showCards([card(run, routine)]);
      }
      // Otherwise it stays undelivered and rides the next greeting.
      const body = run.status === 'failed'
        ? `Didn't finish: ${run.error ?? 'unknown error'}`
        : (run.summary ?? 'Finished.');
      b?.notify(`Yuri — ${routine.name}`, clip(body, NOTIFY_MAX));
    }
    // next_greeting: left undelivered, no notification.
    b?.changed();
  }

  private notifyChanged(): void {
    this.bridges?.changed();
  }

  private mutated(r: Routine, what: string): void {
    this.runner.rearm();
    this.activityLog.record({ kind: 'task', status: 'info', title: `routine · ${r.name}`, detail: what, refId: r.id });
    this.notifyChanged();
  }

  /** A trimmed, unique name, or why not. `selfId` lets an update keep its own name. */
  private checkName(raw: unknown, selfId: string | null): string | Fail {
    // Names land in spoken notes and notification titles: one line, no control characters.
    const name = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim() : '';
    if (!name) return fail('A routine needs a name.');
    if (name.length > NAME_MAX) return fail(`A routine name must be at most ${NAME_MAX} characters.`);
    const clash = this.store.findByName(name);
    if (clash && clash.id !== selfId) return fail(`A routine called "${name}" already exists.`);
    return name;
  }

  /** The first run after `now`, or the error to give when there is none (a time already past). */
  private firstRun(s: RoutineSchedule, now: number, anchor: number): number | Fail {
    const tz = this.tz();
    const next = nextRunAt(s, now, { tz, anchor });
    if (next !== null) return next;
    if (s.type === 'once') {
      const when = nextRunAt(s, Number.MIN_SAFE_INTEGER, { tz });
      if (when !== null) return fail(`That time has already passed (${formatLocalDate(when, tz)} at ${formatLocalTime(when, tz)}).`);
    }
    return fail('That time has already passed.');
  }

  private nextRunText(r: Routine, now: number): string | null {
    return r.enabled && r.nextRunAt !== null ? describeNextRun(r.nextRunAt, now, this.tz()) : null;
  }
}

function checkInstruction(raw: unknown): string | Fail {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (!s) return fail('A routine needs an instruction — what should Yuri do?');
  if (s.length > INSTRUCTION_MAX) return fail(`The instruction must be at most ${INSTRUCTION_MAX} characters.`);
  return s;
}

function checkDelivery(raw: unknown): RoutineDelivery | Fail {
  if (typeof raw === 'string' && (DELIVERIES as readonly string[]).includes(raw)) return raw as RoutineDelivery;
  return fail("Delivery must be 'next_greeting', 'now' or 'quiet'.");
}

function notFound(idOrName: string): Fail {
  return fail(`No routine called "${String(idOrName ?? '').trim()}".`);
}

function clip(s: string, max: number): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

function runView(r: RoutineRun): RunView {
  return {
    id: r.id, routineId: r.routineId, scheduledFor: r.scheduledFor, startedAt: r.startedAt, finishedAt: r.finishedAt,
    status: r.status, summary: r.summary, detailsMd: r.detailsMd, error: r.error, late: r.late, deliveredVia: r.deliveredVia,
  };
}

function card(run: RoutineRun, routine: Routine): RoutineCard {
  return {
    runId: run.id, routineId: routine.id, name: routine.name, at: run.finishedAt ?? run.scheduledFor,
    status: run.status, summary: run.summary, detailsMd: run.detailsMd, error: run.error,
  };
}
