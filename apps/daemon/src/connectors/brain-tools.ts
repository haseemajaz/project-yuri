// apps/daemon/src/connectors/brain-tools.ts
//
// Yuri's own tools (the `yuri` opencode plugin's set) served as MCP tools to her CLI-brain runs
// (Claude Code, agy) on the loopback endpoint. Each call goes through the SAME handler table as
// /plugin/* (plugin-routes.ts): same argument checks, same refusals, same summary guard. The
// caller is the run behind the bearer; a model-supplied `sessionID` (or any other identity-shaped
// argument) is overwritten, never trusted.

import { handlePluginCall, type PluginHandlers } from './plugin-routes';
import type { BrainRun } from '../brain/runs';

export interface McpTool {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  annotations?: { readOnlyHint?: boolean };
}
export interface McpResult { text: string; isError: boolean }

const str = (description: string) => ({ type: 'string', description });

interface BrainToolDef extends McpTool {
  method: string;
  /** Picks the fields the method reads, so stray arguments never reach it. */
  body(args: Record<string, unknown>): Record<string, unknown>;
}

const DEFS: BrainToolDef[] = [
  {
    name: 'yuri_recall',
    description: "Search Yuri's memory of the user (facts, preferences, past conversations) for a topic.",
    inputSchema: { type: 'object', properties: { query: str('What to look up.') }, required: ['query'] },
    annotations: { readOnlyHint: true },
    method: 'recall',
    body: (a) => ({ query: a.query }),
  },
  {
    name: 'yuri_remember',
    description: "Save one durable thing about the user to Yuri's memory. Not for reminders or scheduled requests (use a routine).",
    inputSchema: {
      type: 'object',
      properties: {
        content: str('The fact, preference or task, in one sentence.'),
        type: { type: 'string', enum: ['fact', 'preference', 'task'], description: 'What kind of memory it is.' },
      },
      required: ['content', 'type'],
    },
    annotations: { readOnlyHint: false },
    method: 'remember',
    body: (a) => ({ content: a.content, type: a.type }),
  },
  {
    name: 'yuri_person',
    description: 'Look up what Yuri knows about a person by name.',
    inputSchema: { type: 'object', properties: { name: str("The person's name.") }, required: ['name'] },
    annotations: { readOnlyHint: true },
    method: 'person',
    body: (a) => ({ name: a.name }),
  },
  {
    name: 'yuri_notes_search',
    description: "Search the user's notes (Yuri's memory vault and project notes).",
    inputSchema: { type: 'object', properties: { query: str('What to search for.') }, required: ['query'] },
    annotations: { readOnlyHint: true },
    method: 'notes.search',
    body: (a) => ({ query: a.query }),
  },
  {
    name: 'yuri_note_read',
    description: 'Read one note by the path yuri_notes_search returned.',
    inputSchema: { type: 'object', properties: { path: str('The note path from yuri_notes_search.') }, required: ['path'] },
    annotations: { readOnlyHint: true },
    method: 'note.read',
    body: (a) => ({ path: a.path }),
  },
  {
    name: 'yuri_note_update',
    description: 'Append bullet points to a note.',
    inputSchema: {
      type: 'object',
      properties: {
        path: str('The note path from yuri_notes_search.'),
        bullets: { type: 'array', items: { type: 'string' }, description: 'Bullets to add, one line each.' },
      },
      required: ['path', 'bullets'],
    },
    annotations: { readOnlyHint: false },
    method: 'note.update',
    body: (a) => ({ path: a.path, bullets: a.bullets }),
  },
  {
    name: 'yuri_notify',
    description: 'Show the user a short notification from this task. Use sparingly.',
    inputSchema: { type: 'object', properties: { message: str('One or two sentences.') }, required: ['message'] },
    annotations: { readOnlyHint: false },
    method: 'notify',
    body: (a) => ({ message: a.message }),
  },
  {
    name: 'yuri_ask_user',
    description: 'Ask the user one question and wait for the answer (up to 5 minutes). Only when you cannot go on without it.',
    inputSchema: {
      type: 'object',
      properties: {
        question: str('One short question.'),
        options: { type: 'array', items: { type: 'string' }, description: 'Optional choices to offer.' },
      },
      required: ['question'],
    },
    annotations: { readOnlyHint: false },
    method: 'ask',
    body: (a) => ({ question: a.question, ...(Array.isArray(a.options) ? { options: a.options } : {}) }),
  },
  {
    name: 'yuri_delegate',
    description: 'Hand a task to Claude Code or Antigravity and wait for its result. Only when the user named that worker for this task; otherwise it is refused.',
    inputSchema: {
      type: 'object',
      properties: {
        worker: { type: 'string', enum: ['claude', 'antigravity'], description: 'The worker the user named.' },
        task: str('What the worker should do, self-contained.'),
        directory: str("Absolute directory to work in (defaults to this task's)."),
      },
      required: ['worker', 'task'],
    },
    annotations: { readOnlyHint: false },
    method: 'delegate',
    body: (a) => ({ worker: a.worker, task: a.task, ...(typeof a.directory === 'string' && a.directory ? { directory: a.directory } : {}) }),
  },
];

const BY_NAME = new Map(DEFS.map((d) => [d.name, d]));

export const BRAIN_TOOLS: McpTool[] = DEFS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations }));
export const isBrainTool = (name: string): boolean => BY_NAME.has(name);

// No value is no text: JSON.stringify('') would show the model a literal "".
const asText = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));

export async function callBrainTool(
  name: string, args: Record<string, unknown>, run: BrainRun, h: PluginHandlers, signal?: AbortSignal,
): Promise<McpResult> {
  const def = BY_NAME.get(name);
  if (!def) return { text: `Unknown tool "${name}".`, isError: true };
  // The methods require a session; a run's handlers ignore it and answer from the run itself.
  const body = { ...def.body(args), sessionID: run.sessionId || `brain_${run.id}` };
  const out = await handlePluginCall(def.method, body, h.forRun(run), signal);
  const json = out.json as { value?: unknown; error?: string };
  return out.status === 200 ? { text: asText(json.value), isError: false } : { text: json.error ?? 'Yuri could not do that.', isError: true };
}
