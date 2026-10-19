// apps/daemon/src/routines/delivery.ts
//
// Pure delivery planning: which finished routine runs are spoken at the next greeting, which are
// superseded or stale, and the strings Yuri is handed. No I/O — the caller marks runs delivered.

import type { Routine, RoutineRun } from '@yuri/memory-engine';
import { formatLocalTime, isStaleResult, systemTimeZone } from './schedule';

export const MAX_SPOKEN_RESULTS = 3;
const ERROR_MAX = 120;

export interface DeliverableRun { run: RoutineRun; routine: Routine }
export interface DeliveryPlan {
  /** Newest first, at most MAX_SPOKEN_RESULTS. */
  speak: DeliverableRun[];
  /** Beyond the cap: "and N more on their dashboard". */
  more: DeliverableRun[];
  /** Older undelivered runs of a routine that has a newer one. */
  superseded: string[];
  /** Daily/weekly results whose routine's next slot has already passed. */
  stale: string[];
}

const finished = (r: RoutineRun) => r.finishedAt ?? r.scheduledFor;

export function planGreetingDelivery(candidates: DeliverableRun[], now: number, tz: string = systemTimeZone()): DeliveryPlan {
  const plan: DeliveryPlan = { speak: [], more: [], superseded: [], stale: [] };
  // A quiet routine is never spoken; filtering is the caller's job, but be safe if one slips in.
  const byRoutine = new Map<string, DeliverableRun[]>();
  for (const c of candidates) {
    if (c.routine.delivery === 'quiet') continue;
    const list = byRoutine.get(c.routine.id) ?? [];
    list.push(c);
    byRoutine.set(c.routine.id, list);
  }
  const live: DeliverableRun[] = [];
  for (const list of byRoutine.values()) {
    list.sort((a, b) => finished(b.run) - finished(a.run));
    const [newest, ...older] = list;
    for (const o of older) plan.superseded.push(o.run.id);
    if (isStaleResult(newest.routine.schedule, newest.run.scheduledFor, now, { tz })) plan.stale.push(newest.run.id);
    else live.push(newest);
  }
  live.sort((a, b) => finished(b.run) - finished(a.run));
  plan.speak = live.slice(0, MAX_SPOKEN_RESULTS);
  plan.more = live.slice(MAX_SPOKEN_RESULTS);
  return plan;
}

export function runLine(d: DeliverableRun, tz: string = systemTimeZone()): string {
  const { run, routine } = d;
  let line = run.status === 'failed'
    ? `${routine.name} didn't finish: ${(run.error ?? 'unknown error').slice(0, ERROR_MAX)}`
    : `${routine.name}: ${run.summary ?? ''}`;
  // The compose step adds its own full stop; a summary's would double it.
  line = line.trimEnd().replace(/[.。]+$/, '');
  if (run.late && routine.schedule.type === 'once') line += ` (this was due at ${formatLocalTime(run.scheduledFor, tz)})`;
  return line;
}

/**
 * `turn`: a note put in front of the user's turn (gated modes, typed text) — she gives it, then
 * answers them. `proactive`: injected on its own through the speech gate once she has finished
 * (continuous mode, where nothing can be slipped in front of a turn Gemini takes by itself).
 */
export type GreetingStyle = 'turn' | 'proactive';

export function composeGreetingNote(plan: DeliveryPlan, tz: string = systemTimeZone(), style: GreetingStyle = 'turn'): string | null {
  if (plan.speak.length === 0) return null;
  if (style === 'proactive') {
    const lines = plan.speak.map((d) => runLine(d, tz)).join('; ');
    const more = plan.more.length > 0 ? ` — and ${plan.more.length} more on their dashboard` : '';
    const what = plan.speak.length === 1 && plan.more.length === 0 ? 'this routine result' : 'these routine results, newest first';
    return `[System] Routine results are ready. Tell the user ${what} now, in one or two short sentences in your own voice: ${lines}${more}. Full details are on their dashboard. Do not repeat it later.`;
  }
  const tail = ' If their message is a command, give this in one line first, then do the command. Do not repeat it later.';
  if (plan.speak.length === 1 && plan.more.length === 0) {
    return `[System] Before replying, tell the user this routine result in one or two sentences, then answer them: ${runLine(plan.speak[0], tz)}. Full details are on their dashboard.${tail}`;
  }
  const lines = plan.speak.map((d) => runLine(d, tz)).join('; ');
  const more = plan.more.length > 0 ? ` — and ${plan.more.length} more on their dashboard` : '';
  return `[System] Before replying, tell the user these routine results in one or two short sentences, newest first, then answer them: ${lines}${more}. Full details are on their dashboard.${tail}`;
}

export function composeNowSpeech(d: DeliverableRun, tz: string = systemTimeZone()): string {
  return `[routine "${d.routine.name}" result] ${runLine(d, tz)}\nTell the user this briefly in your own voice; full details are on their dashboard.`;
}
