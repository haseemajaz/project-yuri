// apps/daemon/src/job-progress.ts
//
// Turns what a background agent emits into readable progress lines, for the
// job's tab in the UI and its log file. Pure — no I/O — so it can be tested
// against recorded events.

import { ROUTINE_GRANT_ARG, ROUTINE_GRANT_PREFIX } from './routines/grants';

/** Keep one line short: a tool input can be a whole file. */
function clip(s: string, n = 160): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

const GRANT_TOKEN_RE = new RegExp(`${ROUTINE_GRANT_PREFIX}[0-9a-f]{8,}`, 'gi');

/** A routine run's write grant is a live credential while the run lasts: the job tab and its
 *  log file show `[redacted]` instead, whether it sits under `yuri_grant` or anywhere in text. */
function redactGrants(s: string): string {
  return s.replace(GRANT_TOKEN_RE, '[redacted]');
}

/** The most telling field of a tool input, so `Read` shows its path, `Bash` its command. */
function brief(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const o = input as Record<string, unknown>;
  for (const k of ['command', 'file_path', 'filePath', 'path', 'pattern', 'url', 'query', 'description', 'prompt']) {
    if (typeof o[k] === 'string' && o[k]) return clip(redactGrants(o[k] as string), 120);
  }
  try {
    const json = JSON.stringify(o, (k, v) => (k === ROUTINE_GRANT_ARG ? '[redacted]' : v));
    return clip(redactGrants(json), 120);
  } catch { return ''; }
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((c: any) => (typeof c?.text === 'string' ? c.text : '')).join(' ');
  }
  return '';
}

/**
 * One `claude --output-format stream-json` event as readable lines, or null for
 * events with nothing to show. Unknown shapes are ignored rather than dumped:
 * the CLI adds event types over time and raw JSON in the tab is noise.
 */
export function formatClaudeEvent(evt: any): string | null {
  if (!evt || typeof evt !== 'object') return null;
  if (evt.type === 'system' && evt.subtype === 'init') {
    return `▸ started${evt.model ? ` · ${evt.model}` : ''}${evt.cwd ? ` · ${evt.cwd}` : ''}`;
  }
  if (evt.type === 'assistant' && Array.isArray(evt.message?.content)) {
    const lines: string[] = [];
    for (const c of evt.message.content) {
      if (c?.type === 'text' && c.text?.trim()) lines.push(c.text.trim());
      else if (c?.type === 'tool_use') lines.push(`→ ${c.name}${brief(c.input) ? `  ${brief(c.input)}` : ''}`);
    }
    return lines.length ? lines.join('\n') : null;
  }
  if (evt.type === 'user' && Array.isArray(evt.message?.content)) {
    const lines: string[] = [];
    for (const c of evt.message.content) {
      if (c?.type !== 'tool_result') continue;
      const text = clip(resultText(c.content), 200);
      lines.push(`${c.is_error ? '✗' : '←'} ${text || (c.is_error ? 'error' : 'done')}`);
    }
    return lines.length ? lines.join('\n') : null;
  }
  if (evt.type === 'result') {
    const secs = typeof evt.duration_ms === 'number' ? ` in ${(evt.duration_ms / 1000).toFixed(1)}s` : '';
    const head = evt.is_error || (evt.subtype && evt.subtype !== 'success')
      ? `■ failed${secs}${evt.subtype && evt.subtype !== 'success' ? ` (${evt.subtype})` : ''}`
      : `■ finished${secs}`;
    return typeof evt.result === 'string' && evt.result.trim() ? `${head}\n\n${evt.result.trim()}` : head;
  }
  return null;
}

/**
 * `gemini --output-format stream-json` events as readable lines.
 *
 * Stateful where formatClaudeEvent is not: Gemini CLI streams the assistant's
 * text as DELTAS (`message` with `delta: true`), a few words each, so printing
 * every event would shred sentences across lines. Text is held until something
 * else happens (a tool call, an error, the end) and then emitted as one block.
 * Event shapes are from gemini-cli 0.63's StreamJsonFormatter: init, message,
 * tool_use, tool_result, error, result.
 */
export class GeminiEventFormatter {
  private text = '';
  /** The session id from `init` — what `gemini --resume <id>` continues. */
  sessionId: string | undefined;

  push(evt: any): string[] {
    if (!evt || typeof evt !== 'object') return [];
    if (evt.type === 'message') {
      // The user's own prompt is the task, already shown above the transcript.
      if (evt.role === 'assistant' && typeof evt.content === 'string') this.text += evt.content;
      return [];
    }
    const out = this.flush();
    switch (evt.type) {
      case 'init':
        if (typeof evt.session_id === 'string') this.sessionId = evt.session_id;
        out.push(`▸ started${evt.model ? ` · ${evt.model}` : ''}`);
        break;
      case 'tool_use':
        out.push(`→ ${evt.tool_name ?? 'tool'}${brief(evt.parameters) ? `  ${brief(evt.parameters)}` : ''}`);
        break;
      case 'tool_result': {
        const failed = evt.status === 'error';
        const text = clip(failed ? String(evt.error?.message ?? evt.output ?? '') : String(evt.output ?? ''), 200);
        out.push(`${failed ? '✗' : '←'} ${text || (failed ? 'error' : 'done')}`);
        break;
      }
      case 'error':
        // Warnings (a loop detector, a quota nudge) are worth seeing, not alarming.
        out.push(`${evt.severity === 'warning' ? '!' : '✗'} ${clip(String(evt.message ?? 'error'), 200)}`);
        break;
      case 'result': {
        const ms = evt.stats?.duration_ms;
        const secs = typeof ms === 'number' ? ` in ${(ms / 1000).toFixed(1)}s` : '';
        out.push(evt.status === 'success' ? `■ finished${secs}` : `■ failed${secs}`);
        break;
      }
    }
    return out;
  }

  /** Whatever text is still held — call once the stream ends. */
  flush(): string[] {
    const t = this.text.trim();
    this.text = '';
    return t ? [t] : [];
  }
}

/**
 * Splits a stream of stdout chunks into whole lines. stream-json is one event
 * per line, but a chunk can end mid-line, so the remainder is carried over.
 */
export class LineSplitter {
  private rest = '';
  push(chunk: string): string[] {
    const text = this.rest + chunk;
    const lines = text.split('\n');
    this.rest = lines.pop() ?? '';
    return lines.filter((l) => l.trim());
  }
  /** Whatever is left once the stream closes. */
  flush(): string[] {
    const last = this.rest.trim();
    this.rest = '';
    return last ? [last] : [];
  }
}

/**
 * An opencode session's messages (the `session.messages` response) as a
 * readable transcript: the agent's text, and each tool step with its status.
 * The user's own prompt is skipped — it is the task, already shown above.
 */
export function formatOpencodeMessages(messages: any[]): string {
  const out: string[] = [];
  for (const m of messages ?? []) {
    if (m?.info?.role !== 'assistant') continue;
    for (const p of m.parts ?? []) {
      if (p?.type === 'text' && p.text?.trim()) out.push(p.text.trim());
      else if (p?.type === 'tool') {
        const st = p.state ?? {};
        const mark = st.status === 'completed' ? '←' : st.status === 'error' ? '✗' : '→';
        const what = redactGrants(st.title || brief(st.input));
        out.push(`${mark} ${p.tool}${what ? `  ${clip(what, 120)}` : ''}${st.status === 'error' && st.error ? ` — ${clip(String(st.error), 160)}` : ''}`);
      }
    }
    if (m.info?.error) {
      const e = m.info.error;
      out.push(`✗ ${e?.data?.message || e?.name || 'error'}`);
    }
  }
  return out.join('\n');
}

/**
 * Whether an opencode job started with `promptAsync` has finished.
 *
 * `promptAsync` returns before the session turns busy, so "idle" right after
 * starting means NOT YET STARTED, not done. It is done once the session is no
 * longer busy AND there is evidence it ran: it was seen busy, its last reply is
 * marked completed, or long enough has passed that a run too quick to catch
 * must already be over.
 */
export function jobSettled(s: {
  status: 'idle' | 'busy' | 'retry' | undefined;
  sawBusy: boolean;
  lastAssistantCompleted: boolean;
  elapsedMs: number;
}): boolean {
  if (s.status === 'busy' || s.status === 'retry') return false;
  return s.sawBusy || s.lastAssistantCompleted || s.elapsedMs > 15_000;
}

/**
 * The opencode web UI's address for a session: `/<dir>/session/<id>`, where
 * `<dir>` is the directory as URL-safe base64 without padding — mirroring the
 * web app's own encoder (its `cn()`), so "Open in opencode" lands on the job.
 * No directory → the UI's home.
 */
export function opencodeWebPath(directory?: string, sessionId?: string): string {
  if (!directory) return '/';
  const dir = Buffer.from(directory, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return sessionId ? `/${dir}/session/${encodeURIComponent(sessionId)}` : `/${dir}`;
}

const partsText = (parts: any[] | undefined): string =>
  (parts ?? []).filter((p) => p?.type === 'text' && typeof p.text === 'string').map((p) => p.text.trim()).filter(Boolean).join('\n');

/**
 * What a finished opencode session amounts to, for Yuri's memory. The outcome
 * is opencode's own COMPACTED summary when it made one (an assistant message
 * flagged `summary: true` — written to carry a long session forward, so it is
 * exactly the "where we left off" for that work), otherwise its final answer.
 */
export function sessionDigest(messages: any[], diffs: any[] = []): { outcome: string; files: string[]; compacted: boolean } {
  const assistants = (messages ?? []).filter((m) => m?.info?.role === 'assistant');
  const compactions = assistants.filter((m) => m.info?.summary === true && partsText(m.parts));
  const latestCompaction = compactions[compactions.length - 1];
  const lastWithText = [...assistants].reverse().find((m) => partsText(m.parts));
  const files = [...new Set((diffs ?? []).map((d) => d?.file).filter((f): f is string => typeof f === 'string' && f.length > 0))];
  if (latestCompaction) {
    // Work done AFTER the last compaction is not in it — append the final word.
    const tail = lastWithText && lastWithText !== latestCompaction ? `\n\nThen: ${partsText(lastWithText.parts)}` : '';
    return { outcome: partsText(latestCompaction.parts) + tail, files, compacted: true };
  }
  return { outcome: lastWithText ? partsText(lastWithText.parts) : '', files, compacted: false };
}

/**
 * What Yuri is told when a background job ends, so her spoken update says what a
 * tech lead would want: what changed, whether the tests passed, and what next.
 * `changed` is from git (null when the folder is not a repository).
 */
export function jobAnnouncement(
  job: { agent: string; task: string; cwd?: string },
  verb: string,
  outputTail: string,
  changed: string[] | null,
): string {
  const files = changed === null
    ? ''
    : changed.length === 0
      ? '\nFiles changed: none (git shows no new changes).'
      : `\nFiles changed (${changed.length}): ${changed.slice(0, 12).join(', ')}${changed.length > 12 ? ', …' : ''}`;
  return [
    `[background job ${job.agent} ${verb}] Task: ${job.task}${job.cwd ? `\nFolder: ${job.cwd}` : ''}${files}`,
    `Latest output:\n${outputTail}`,
    '',
    'Give the user a brief spoken update in your own voice: whether it worked, which files changed (name the main ones, do not list them all), ' +
      'and whether tests passed — only if the output shows a test run; never claim they passed otherwise. ' +
      (changed && changed.length
        ? 'Then offer to go through the changes (git_diff) or run the tests (run_project_tests).'
        : 'If it failed, say why in plain words and offer to retry or continue the job.'),
  ].join('\n');
}

/**
 * A plain-language error when an agent's stderr shows its OWN quota ran out (its
 * account's, not Yuri's keys) — retrying will not help, so say so. Null otherwise.
 */
export function quotaError(agent: string, stderr: string): string | null {
  if (!/TerminalQuotaError|exhausted your daily quota|exceeded your current quota|RESOURCE_EXHAUSTED|\b429\b/i.test(stderr)) return null;
  const retry = stderr.match(/retry in ([0-9hms.]+?)(?:\d{3,})?s?\b/i)?.[1];
  return `The ${agent} CLI is out of quota on its own account${retry ? ` (it says to retry in ${retry.replace(/\.\d+$/, '')})` : ''} — retrying now will not help.`;
}
