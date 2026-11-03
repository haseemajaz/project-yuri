import type { ToolContext, ToolEditor } from '@opencode/plugin/promise/tool';
import type { DaemonClient, PluginMethod } from './client.js';

export const NAMESPACE = 'yuri';

type JsonSchema = {
  type: 'object';
  properties: Record<string, Record<string, unknown>>;
  required: string[];
};

interface YuriTool {
  name: string;
  description: string;
  // No `additionalProperties: false`: a model may add stray fields (an old stamp included), and
  // `body` picks only what the daemon needs.
  input: JsonSchema;
  method: PluginMethod;
  /** Picks the fields to send, so stray arguments (the stamp, model extras) never reach the daemon. */
  body(input: Record<string, unknown>, ctx: ToolContext): object;
}

const str = (description: string) => ({ type: 'string', description });
const s = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v));

export const TOOLS: YuriTool[] = [
  {
    name: 'recall',
    description: "Search Yuri's memory of the user (facts, preferences, past conversations) for a topic.",
    input: { type: 'object', properties: { query: str('What to look up.') }, required: ['query'] },
    method: 'recall',
    body: (i) => ({ query: s(i.query) }),
  },
  {
    name: 'what_happened',
    description:
      "What the user was doing around a time, from Yuri's local awareness timeline (apps and documents in focus, their agent sessions, screen notes). Local data only. Give `at` for a moment, or `from`/`to` for a range (ISO 8601, local time); neither = the last 90 minutes. `query` filters by app, document or text.",
    input: {
      type: 'object',
      properties: {
        at: str('A moment, e.g. 2026-11-02T15:00.'),
        from: str('Range start, ISO 8601.'),
        to: str('Range end, ISO 8601 (default now).'),
        query: str('Only rows mentioning this app, document or text.'),
      },
      required: [],
    },
    method: 'what_happened',
    body: (i, ctx) => ({ sessionID: ctx.sessionID, at: s(i.at), from: s(i.from), to: s(i.to), query: s(i.query) }),
  },
  {
    name: 'remember',
    description:
      "Save one durable thing about the user to Yuri's memory. Not for reminders or scheduled requests (use a routine).",
    input: {
      type: 'object',
      properties: {
        content: str('The fact, preference or task, in one sentence.'),
        type: { type: 'string', enum: ['fact', 'preference', 'task'], description: 'What kind of memory it is.' },
      },
      required: ['content', 'type'],
    },
    method: 'remember',
    body: (i, ctx) => ({ sessionID: ctx.sessionID, content: s(i.content), type: s(i.type) }),
  },
  {
    name: 'learn',
    description:
      "Record one lesson for yourself: a corrected way of doing something the user wants (\"Deploy with pnpm, not npm.\"). One imperative sentence. It joins your What I've learned notes; the user can see and delete it.",
    input: { type: 'object', properties: { text: str('The lesson, one imperative sentence.') }, required: ['text'] },
    method: 'learn',
    body: (i, ctx) => ({ sessionID: ctx.sessionID, text: s(i.text) }),
  },
  {
    name: 'self_edit',
    description:
      "Edit your own playbook (playbook.md), one '## section' at a time. A new section is added at once (the user can undo it); rewriting an existing section asks the user on screen first. Only the playbook — never identity, policy, people or the vault.",
    input: {
      type: 'object',
      properties: {
        file: { type: 'string', enum: ['playbook'], description: 'Always "playbook".' },
        section: str('The section heading, without ##.'),
        content: str('The whole body of that section (no # or ## headings).'),
      },
      required: ['file', 'section', 'content'],
    },
    method: 'self_edit',
    body: (i, ctx) => ({ sessionID: ctx.sessionID, file: s(i.file), section: s(i.section), content: s(i.content) }),
  },
  {
    name: 'person',
    description: 'Look up what Yuri knows about a person by name.',
    input: { type: 'object', properties: { name: str("The person's name.") }, required: ['name'] },
    method: 'person',
    body: (i) => ({ name: s(i.name) }),
  },
  {
    name: 'notes_search',
    description: "Search the user's notes (Yuri's memory vault and project notes).",
    input: { type: 'object', properties: { query: str('What to search for.') }, required: ['query'] },
    method: 'notes.search',
    body: (i) => ({ query: s(i.query) }),
  },
  {
    name: 'note_read',
    description: 'Read one note by the path notes_search returned.',
    input: { type: 'object', properties: { path: str('The note path from notes_search.') }, required: ['path'] },
    method: 'note.read',
    body: (i) => ({ path: s(i.path) }),
  },
  {
    name: 'note_update',
    description: 'Append bullet points to a note.',
    input: {
      type: 'object',
      properties: {
        path: str('The note path from notes_search.'),
        bullets: { type: 'array', items: { type: 'string' }, description: 'Bullets to add, one line each.' },
      },
      required: ['path', 'bullets'],
    },
    method: 'note.update',
    body: (i, ctx) => ({ sessionID: ctx.sessionID, path: s(i.path), bullets: Array.isArray(i.bullets) ? i.bullets.map(s) : [] }),
  },
  {
    name: 'notify',
    description: 'Show the user a short notification from this task. Use sparingly.',
    input: { type: 'object', properties: { message: str('One or two sentences.') }, required: ['message'] },
    method: 'notify',
    body: (i, ctx) => ({ sessionID: ctx.sessionID, message: s(i.message) }),
  },
  {
    name: 'ask_user',
    description:
      'Ask the user one question and wait for the answer (up to 5 minutes). Only when you cannot go on without it.',
    input: { type: 'object', properties: { question: str('One short question.') }, required: ['question'] },
    method: 'ask',
    body: (i, ctx) => ({ sessionID: ctx.sessionID, question: s(i.question) }),
  },
  {
    name: 'delegate',
    description:
      'Hand a task to Claude Code or Antigravity and wait for its result, or hand it to a named specialist and return while that specialist works. Only use a raw worker when the user named it for this task.',
    input: {
      type: 'object',
      properties: {
        worker: { type: 'string', enum: ['claude', 'antigravity'], description: 'The worker the user named.' },
        task: str('What the worker should do, self-contained.'),
        directory: str('Absolute directory to work in (defaults to this session\'s).'),
        specialist: str('The named specialist from Yuri’s roster.'),
      },
      required: ['task'],
    },
    method: 'delegate',
    body: (i, ctx) => ({
      sessionID: ctx.sessionID,
      ...(typeof i.worker === 'string' && i.worker ? { worker: s(i.worker) } : {}),
      task: s(i.task),
      ...(typeof i.directory === 'string' && i.directory ? { directory: i.directory } : {}),
      ...(typeof i.specialist === 'string' && i.specialist ? { specialist: s(i.specialist) } : {}),
    }),
  },
];

// No value is no text: JSON.stringify('') would show the model a literal "".
const asText = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));

/** Registers the `yuri` namespace and its tools; opencode exposes them as `yuri_<name>`. */
export function addTools(editor: ToolEditor, client: DaemonClient): void {
  editor.namespace({ name: NAMESPACE, description: "Yuri's memory, notes, the user's attention, and her workers." });
  for (const t of TOOLS) {
    editor.add({
      name: t.name,
      description: t.description,
      input: t.input,
      options: { namespace: NAMESPACE },
      execute: async (input: unknown, ctx: ToolContext) => {
        const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
        const r = await client.call<unknown>(t.method, t.body(args, ctx), ctx.signal);
        return { content: r.ok ? asText(r.value) : r.error };
      },
    });
  }
}
