// apps/daemon/src/connectors/plugin-routes.ts
//
// The `yuri` opencode plugin's calls into the daemon (`POST /plugin/<method>` on the loopback
// endpoint, its own bearer). Each method answers `{value}` or `{error}`; the plugin shows the
// error text to the model verbatim, so refusals are written for the model to read. No model
// call here (CLAUDE.md §6): memory reads use recall's embedding at most.

import { WORKER_NAMES, isWorker, type Worker } from '../brain/workers';
import type { RoutineGrants } from '../routines/grants';
import { noteAutoApprovedPermission, routineGrantForPermission } from '../routines/auto-approve';
import { callReachTool, type ReachDeps } from './reach-tools';
import type { ActivityLog } from '../activity-log';

export interface PluginRouteDeps {
  brief(sessionID: string): Promise<string>;
  recall(q: string): Promise<string>;
  remember(sessionID: string, i: { content: string; type: string }): Promise<string>;
  person(name: string): Promise<string>;
  notesSearch(q: string): Promise<string>;
  noteRead(p: string): Promise<string>;
  noteUpdate(sessionID: string, p: string, bullets: string[]): Promise<string>;
  notify(sessionID: string, m: string): Promise<string>;
  /** `signal` aborts when the plugin hangs up (its turn was cancelled). */
  ask(sessionID: string, q: string, signal?: AbortSignal): Promise<string>;
  delegate(sessionID: string, worker: Worker, task: string, directory?: string, signal?: AbortSignal): Promise<string>;
  grantCheck(sessionID: string, action: string, resources: string[]): Promise<{ allow: boolean }>;
}

/** What a delegated job's end becomes for the model. A job still running at the wait cap is a normal
 *  value, never an error: an error invites a retry, and a retry starts the same job twice. */
export function delegateOutcome(r: { ok: boolean; running?: boolean; text: string; jobId: string }): string {
  if (r.running) {
    return `The job (${r.jobId}) is still running. Do not start it again; its result will be announced to the user when it finishes. Carry on without it.`;
  }
  if (!r.ok) throw new PluginError(r.text);
  return r.text;
}

/** A refusal or failure meant for the model: its message is returned as `{error}` unchanged. */
export class PluginError extends Error {}

class BadRequest extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export async function handlePluginCall(
  method: string, body: unknown, deps: PluginRouteDeps, signal?: AbortSignal,
): Promise<{ status: number; json: unknown }> {
  const b = isObject(body) ? body : {};
  const opt = (k: string): string => (typeof b[k] === 'string' ? (b[k] as string).trim() : '');
  const need = (k: string): string => {
    const v = opt(k);
    if (!v) throw new BadRequest(`"${k}" is required.`);
    return v;
  };
  const ok = (value: unknown) => ({ status: 200, json: { value } });
  try {
    switch (method) {
      case 'brief': return ok(await deps.brief(need('sessionID')));
      case 'recall': return ok(await deps.recall(need('query')));
      case 'remember': return ok(await deps.remember(need('sessionID'), { content: need('content'), type: need('type') }));
      case 'person': return ok(await deps.person(need('name')));
      case 'notes.search': return ok(await deps.notesSearch(need('query')));
      case 'note.read': return ok(await deps.noteRead(need('path')));
      case 'note.update': {
        const bullets = Array.isArray(b.bullets) ? b.bullets.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [];
        if (!bullets.length) throw new BadRequest('"bullets" needs at least one line.');
        return ok(await deps.noteUpdate(need('sessionID'), need('path'), bullets));
      }
      case 'notify': return ok(await deps.notify(need('sessionID'), need('message')));
      case 'ask': return ok(await deps.ask(need('sessionID'), need('question'), signal));
      case 'delegate': {
        const worker = need('worker');
        if (!isWorker(worker)) throw new BadRequest('"worker" must be claude or antigravity.');
        const directory = opt('directory');
        return ok(await deps.delegate(need('sessionID'), worker, need('task'), directory || undefined, signal));
      }
      case 'grant.check': {
        const resources = Array.isArray(b.resources) ? b.resources.filter((x): x is string => typeof x === 'string') : [];
        return ok(await deps.grantCheck(need('sessionID'), need('action'), resources));
      }
      default:
        return { status: 404, json: { error: `Unknown Yuri method "${method}".` } };
    }
  } catch (err) {
    if (err instanceof BadRequest) return { status: 400, json: { error: err.message } };
    if (err instanceof PluginError) return { status: 422, json: { error: err.message } };
    const detail = err instanceof Error ? err.message : String(err);
    return { status: 500, json: { error: `Yuri could not do that: ${detail}`.slice(0, 300) } };
  }
}

/** A note source's answer: the text, or a refusal for the model (never a magic text prefix: a note may start with "Error: "). */
export type NoteResult = string | { error: string };

/** What createPluginDeps builds the methods from; the daemon passes its stores and services. */
export interface PluginSources {
  /** recall.ts gatherContext: preferences, relevant memories and past messages for a query. */
  context(query: string): Promise<string>;
  /** The session's directory and title, or null when unknown. */
  sessionInfo(sessionID: string): Promise<{ directory?: string; title?: string } | null>;
  /** ProjectHooks.briefFor: the project memory of the folder (the active project when undefined). */
  projectBrief(dir: string | undefined, task: string): Promise<string | undefined>;
  userName(): string | undefined;
  /** agents/save-memory.ts saveMemoryFor (schedule guard + embedding). */
  saveMemory(content: string, key: string, type: string): Promise<{ ok: true; memory: unknown } | { ok: false; error: string }>;
  person(name: string): string;
  searchNotes(query: string): Promise<NoteResult>;
  readNote(path: string): NoteResult;
  updateNote(path: string, bullets: string[]): NoteResult;
  /** The reach path (ask queue, notify, ReachLimiter) the user's own agents use. */
  reach: ReachDeps;
  sessionWorkers(sessionID: string): Promise<Worker[]>;
  /** The session's metadata.yuri.kind ('think', 'job', 'summary', …), or undefined when not hers / unknown. */
  sessionKind(sessionID: string): Promise<string | undefined>;
  /** Runs an allowed delegation and resolves with the worker's result. */
  runDelegate(sessionID: string, worker: Worker, task: string, directory?: string, signal?: AbortSignal): Promise<string>;
  grants: Pick<RoutineGrants, 'forSession'>;
  record: ActivityLog['record'];
}

/** The consumer the plugin's reach calls count against (one ReachLimiter bucket for Yuri's opencode). */
const CONSUMER = 'opencode';
/** The context hook asks before every model step; a short cache keeps that to one recall per minute. */
const BRIEF_TTL_MS = 60_000;
const BRIEF_CACHE_MAX = 50;
const MAX_CONTENT = 2000;
/** opencode may evaluate one ask more than once; the same action+target for the same run within this window is one approval. */
const GRANT_DEDUPE_MS = 5_000;
/** A note source's `{error}` is a refusal (422 {error}); text is the value, whatever it starts with. */
function refusal(r: NoteResult): string {
  if (typeof r !== 'string') throw new PluginError(r.error);
  return r;
}

/** What a summary session is told when it reaches for anything but its one answer. */
const SUMMARY_REFUSAL = 'This is a summary session: it only writes the summary of the text it was given. Answer with the summary.';

/** Named workers are only allowed by the session tag; without this line opencode does the work itself. */
function workersLine(workers: Worker[]): string {
  if (!workers.length) return '';
  const names = workers.map((w) => WORKER_NAMES[w]).join(' or ');
  return `If the user asked you to use ${names} for part of this task, hand that part to it with the yuri_delegate tool instead of doing it yourself.`;
}

export function createPluginDeps(src: PluginSources, now: () => number = Date.now): PluginRouteDeps {
  const briefs = new Map<string, { at: number; text: string }>();
  // `<runId>\0<action>` → when it was last recorded.
  const recentGrants = new Map<string, number>();

  const reach = async (tool: 'yuri_notify' | 'yuri_ask_user', args: Record<string, unknown>, signal?: AbortSignal): Promise<string> => {
    const r = await callReachTool(tool, args, CONSUMER, src.reach, signal);
    if (r.isError) throw new PluginError(r.text);
    return r.text;
  };
  // A roll-up session must never write, ask, notify or delegate, even if v2's rule order let a
  // tool through its deny-only permissions. Her summary sessions are always in the brain's
  // in-memory set, so a failed lookup is not one of them.
  const isSummary = async (sessionID: string) => (await src.sessionKind(sessionID).catch(() => undefined)) === 'summary';
  const refuseSummary = async (sessionID: string) => {
    if (await isSummary(sessionID)) throw new PluginError(SUMMARY_REFUSAL);
  };

  return {
    async brief(sessionID) {
      const hit = briefs.get(sessionID);
      if (hit && now() - hit.at < BRIEF_TTL_MS) return hit.text;
      // A roll-up summarises only the day summaries in its prompt: no memories, no project notes.
      if (await isSummary(sessionID)) return '';
      const info = await src.sessionInfo(sessionID).catch(() => null);
      const task = (info?.title ?? '').replace(/^Yuri · /, '');
      const [context, project, workers] = await Promise.all([
        task ? src.context(task).catch(() => '') : Promise.resolve(''),
        src.projectBrief(info?.directory, task).catch(() => undefined),
        src.sessionWorkers(sessionID).catch(() => [] as Worker[]),
      ]);
      const text = [
        `You work for Yuri on behalf of ${src.userName() || 'the user'}. Report results plainly so she can say them.`,
        workersLine(workers), context, project ?? '',
      ].filter((s) => s.trim()).join('\n\n');
      if (briefs.size >= BRIEF_CACHE_MAX) briefs.delete(briefs.keys().next().value as string);
      briefs.set(sessionID, { at: now(), text });
      return text;
    },
    async recall(q) {
      return (await src.context(q)) || 'Nothing relevant remembered.';
    },
    async remember(sessionID, { content, type }) {
      await refuseSummary(sessionID);
      const c = content.slice(0, MAX_CONTENT);
      if (type !== 'fact' && type !== 'preference' && type !== 'task') throw new PluginError('"type" must be fact, preference or task.');
      // Provenance travels with the note, as yuri_remember's does: it is replayed to Yuri later.
      const r = await src.saveMemory(`${c} (via ${CONSUMER})`, `${CONSUMER}: ${c.slice(0, 50)}`, type);
      if (!r.ok) throw new PluginError(r.error);
      return 'Saved.';
    },
    async person(name) { return src.person(name); },
    async notesSearch(q) { return refusal(await src.searchNotes(q)); },
    async noteRead(p) { return refusal(src.readNote(p)); },
    async noteUpdate(sessionID, p, bullets) {
      await refuseSummary(sessionID);
      return refusal(src.updateNote(p, bullets));
    },
    async notify(sessionID, m) {
      await refuseSummary(sessionID);
      await reach('yuri_notify', { message: m });
      return 'Shown to the user.';
    },
    async ask(sessionID, q, signal) {
      await refuseSummary(sessionID);
      return reach('yuri_ask_user', { question: q }, signal);
    },
    async delegate(sessionID, worker, task, directory, signal) {
      await refuseSummary(sessionID);
      // Only a worker the user named for this task (tagged on the session when it was made).
      const allowed = await src.sessionWorkers(sessionID).catch(() => [] as Worker[]);
      if (!allowed.includes(worker)) throw new PluginError(`The user didn't ask for ${WORKER_NAMES[worker]} on this task.`);
      return src.runDelegate(sessionID, worker, task, directory, signal);
    },
    async grantCheck(sessionID, action, resources) {
      // Every other permission of the grant's own session is lifted (as v1 auto-approved them), but
      // not these two. A subagent waits for an approval nobody will give. A shell command inherits
      // her server's env, which holds its password and the endpoint tokens, so an unattended one
      // could answer her cards itself: shell always asks on screen. (Denies cannot be lifted here
      // anyway: the plugin only raises `ask`.)
      if (action === 'subagent' || action === 'shell') return { allow: false };
      if (await isSummary(sessionID)) return { allow: false };
      // Only the session the run's grant was bound to; a subagent child is a separate, unbound session.
      const grant = routineGrantForPermission(src.grants, sessionID);
      if (!grant) return { allow: false };
      const target = resources.filter((r) => r && r !== '*').join(', ');
      const what = `${action}${target ? `: ${target}` : ''}`;
      const key = `${grant.runId}\0${what}`;
      const t = now();
      for (const [k, at] of recentGrants) if (t - at >= GRANT_DEDUPE_MS) recentGrants.delete(k);
      if (!recentGrants.has(key)) {
        noteAutoApprovedPermission(grant, what, src.record);
        recentGrants.set(key, t);
      }
      return { allow: true };
    },
  };
}
