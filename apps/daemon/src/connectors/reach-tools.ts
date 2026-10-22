// The "reach Yuri" MCP tools for the user's OWN agents (Claude Code / OpenCode "(yours)" tokens):
// notify, ask by voice, remember. Listed and callable only for those consumers (endpoint.ts gates it).
// All effects are injected; no model call (CLAUDE.md §6).
import type { Consumer } from './hub';

export interface ReachDeps {
  /** Resolves with the user's answer or null (timeout). See AgentAskQueue. */
  ask(agent: string, question: string, signal?: AbortSignal): Promise<string | null>;
  /** The shared save_memory path (guard + embedding). */
  remember(content: string, key: string, type: string): Promise<{ ok: true; memory: unknown } | { ok: false; error: string }>;
  /** The existing notify path (sendToPrimary), no new WS type. */
  notify(title: string, body: string): void;
  /** An activity-log record of the notification. */
  record(agent: string, message: string): void;
  /** Per-agent caps; none = unlimited (tests). The daemon always passes one. */
  limits?: ReachLimiter;
}

const WINDOW_MS = 10 * 60_000;
export const NOTIFY_PER_WINDOW = 10;
export const ASKS_PER_WINDOW = 5;

/**
 * Per-agent caps so one looping agent cannot flood the user: at most one open yuri_ask_user (each holds
 * a 5-minute timer and an open HTTP request) and 5 asks / 10 notifications per 10 minutes.
 */
export class ReachLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly openAsks = new Set<string>();
  constructor(private readonly now: () => number = Date.now) {}

  /** Counts one use when under `max` in the window; false (nothing counted) when over. */
  private take(key: string, max: number): boolean {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((at) => t - at < WINDOW_MS);
    if (recent.length >= max) { this.hits.set(key, recent); return false; }
    recent.push(t);
    this.hits.set(key, recent);
    return true;
  }

  notify(agent: string): boolean {
    return this.take(`notify:${agent}`, NOTIFY_PER_WINDOW);
  }

  /** 'ok' opens the agent's one ask slot (close it with endAsk). */
  beginAsk(agent: string): 'ok' | 'open' | 'rate' {
    if (this.openAsks.has(agent)) return 'open';
    if (!this.take(`ask:${agent}`, ASKS_PER_WINDOW)) return 'rate';
    this.openAsks.add(agent);
    return 'ok';
  }

  endAsk(agent: string): void {
    this.openAsks.delete(agent);
  }
}

export const REACH_TOOLS = [
  {
    name: 'yuri_notify',
    description: "Show the user a short notification through Yuri (e.g. 'build finished'). Fire and forget.",
    inputSchema: { type: 'object', properties: { message: { type: 'string', description: 'One short line' } }, required: ['message'] },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'yuri_ask_user',
    description: 'Ask the user a question out loud through Yuri and wait for their answer (up to 5 minutes). Returns {answer} or {answer:null, reason:"no answer"}. Use sparingly.',
    inputSchema: { type: 'object', properties: { question: { type: 'string', description: 'One short question' } }, required: ['question'] },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'yuri_remember',
    description: 'Save a durable note about the user to Yuri\'s memory. Not for schedules or reminders.',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string' },
        type: { type: 'string', enum: ['fact', 'preference', 'task'] },
      },
      required: ['content', 'type'],
    },
    annotations: { readOnlyHint: false },
  },
] as const;

const NAMES = new Set<string>(REACH_TOOLS.map((t) => t.name));
export const isReachTool = (name: string): boolean => NAMES.has(name);

/** "Claude Code (yours)" → "Claude Code" (what the user sees and hears). */
export const agentLabel = (who: Consumer | string): string => String(who).replace(/ \(yours\)$/, '');

const MAX_MESSAGE = 500;
const MAX_CONTENT = 2000;
const text = (t: string, isError = false) => ({ text: t, isError });
const json = (v: unknown) => text(JSON.stringify(v));
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export async function callReachTool(
  name: string,
  args: Record<string, unknown>,
  who: Consumer | string,
  deps: ReachDeps,
  signal?: AbortSignal,
): Promise<{ text: string; isError: boolean }> {
  const agent = agentLabel(who);
  switch (name) {
    case 'yuri_notify': {
      const message = str(args.message).slice(0, MAX_MESSAGE);
      if (!message) return text('yuri_notify needs a "message".', true);
      if (deps.limits && !deps.limits.notify(agent)) {
        return text('Too many notifications in the last 10 minutes — this one was not shown. Try again later.', true);
      }
      deps.notify(agent, message);
      deps.record(agent, message);
      return json({ ok: true });
    }
    case 'yuri_ask_user': {
      const question = str(args.question);
      if (!question) return text('yuri_ask_user needs a "question".', true);
      const slot = deps.limits ? deps.limits.beginAsk(agent) : 'ok';
      if (slot === 'open') return text('Another question of yours is already waiting for the user — wait for its answer first.', true);
      if (slot === 'rate') return text("You've asked the user several questions in the last 10 minutes — carry on without asking, or try again later.", true);
      try {
        const answer = await deps.ask(agent, question, signal);
        return json(answer === null ? { answer: null, reason: 'no answer' } : { answer });
      } finally {
        deps.limits?.endAsk(agent);
      }
    }
    case 'yuri_remember': {
      const content = str(args.content).slice(0, MAX_CONTENT);
      const type = str(args.type);
      if (!content) return text('yuri_remember needs "content".', true);
      if (type !== 'fact' && type !== 'preference' && type !== 'task') return text('"type" must be fact, preference or task.', true);
      // Provenance travels with the note: it is replayed to Yuri later.
      const r = await deps.remember(`${content} (via ${agent})`, `${agent}: ${content.slice(0, 50)}`, type);
      return r.ok ? json({ ok: true }) : text(r.error, true);
    }
    default:
      return text(`Unknown tool "${name}".`, true);
  }
}
