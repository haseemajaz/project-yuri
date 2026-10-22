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
 * `agy --output-format stream-json` events as readable lines.
 *
 * Shapes are from real agy 1.4.3 output: every line is `{event, <event>: {...}}` —
 * `init`, `step_update` (tools carry `tool_name`/`tool_info`; an `agent_response` step may
 * carry `text_delta`) and `result` (`status`, `response`, `denied_actions`). Like Gemini
 * CLI's, text can arrive as deltas, so it is held and emitted as one block. Unknown events
 * and fields are ignored: this must never throw on a CLI upgrade.
 */
export class AgyEventFormatter {
  private text = '';
  private streamed = false;
  private denied = new Set<string>();
  /** The conversation id — what `agy --conversation <id>` continues. */
  sessionId: string | null = null;
  /** A plain reason when the run failed (result status other than SUCCESS). */
  failure: string | null = null;
  /** Whether the run's `result` event arrived — exit 0 without one proves nothing. */
  sawResult = false;
  /** The result carried nothing to show: no streamed text and an empty / "no output" response. */
  noOutput = false;
  /** Tools agy was denied, in the order learnt. */
  get deniedTools(): string[] { return [...this.denied]; }

  push(evt: unknown): string[] {
    if (!evt || typeof evt !== 'object') return [];
    const e = evt as Record<string, any>;
    const body = e[e.event] && typeof e[e.event] === 'object' ? e[e.event] : e;
    const cid = body.conversation_id ?? e.conversation_id;
    if (typeof cid === 'string' && cid) this.sessionId = cid;

    switch (e.event) {
      case 'init': {
        const model = typeof body.model === 'string' ? body.model : '';
        return [...this.flush(), `▸ started${model ? ` · ${model}` : ''}`];
      }
      case 'step_update': {
        if (body.step_type === 'agent_response' && typeof body.text_delta === 'string') {
          this.text += body.text_delta;
          this.streamed = true;
          return [];
        }
        // ACTIVE only: the same step comes round again as DONE/ERROR.
        if (body.step_type === 'tool' && body.state === 'ACTIVE') {
          const params = body.tool_info?.parameters;
          const lower = params && typeof params === 'object'
            ? Object.fromEntries(Object.entries(params).map(([k, v]) => [k.toLowerCase(), v]))
            : null;
          const detail = lower ? brief(lower) : '';
          return [...this.flush(), `→ ${body.tool_name ?? 'tool'}${detail ? `  ${detail}` : ''}`];
        }
        return [];
      }
      case 'result': {
        this.sawResult = true;
        const out = this.flush();
        const ok = body.status === 'SUCCESS';
        const response = typeof body.response === 'string' ? body.response.trim() : '';
        this.noOutput = !this.streamed && (!response || (response.length < 1000 && /^(?:agent|jetski)?:?\s*no output produced\b/i.test(response)));
        if (ok && response && !this.streamed) out.push(response);
        if (Array.isArray(body.denied_actions)) {
          for (const d of body.denied_actions) {
            if (typeof d?.action === 'string') out.push(...this.noteDenied(d.action));
          }
        }
        if (!ok) {
          const err = typeof body.error === 'string' ? body.error : body.error?.message;
          this.failure = clip(String(err || `agy ended with status ${body.status ?? 'unknown'}`), 200);
        }
        const secs = typeof body.duration_seconds === 'number' ? ` in ${body.duration_seconds.toFixed(1)}s` : '';
        out.push(ok ? `■ finished${secs}` : `■ failed${secs}`);
        return out;
      }
    }
    return [];
  }

  /** A tool agy soft-denied (headless mode cannot prompt): said once, however it was learnt
   *  (the result's `denied_actions` or a stderr line). Not a failure — the run goes on. */
  noteDenied(tool: string): string[] {
    if (this.denied.has(tool)) return [];
    this.denied.add(tool);
    return [`agy wasn't allowed to: ${tool}`];
  }

  /** Whatever text is still held — call once the stream ends. */
  flush(): string[] {
    const t = this.text.trim();
    this.text = '';
    return t ? [t] : [];
  }
}

/** The env that ties an agy run to Yuri's approval bridge. None without an endpoint, so the bridge no-ops. */
export function agyEnv(jobId: string, endpoint: { baseUrl: string; token: string } | null | undefined): Record<string, string> {
  if (!endpoint) return {};
  return { YURI_AGY_JOB: jobId, YURI_AGY_URL: endpoint.baseUrl, YURI_AGY_TOKEN: endpoint.token };
}

/** Why a run that ended after a denied shell command failed. */
export function agyBlockedMessage(installed: boolean, userDenied = false): string {
  if (installed) {
    return userDenied
      ? "Antigravity needed to run a shell command and you denied (or didn't answer) its shell command."
      : "Antigravity was blocked from running a command and Yuri couldn't ask you (no window open / approvals unavailable).";
  }
  return "Antigravity needed to run a shell command and wasn't allowed. Turn on 'Ask me before Antigravity runs commands' in Settings → Agents, or ask me to use Claude Code or opencode instead.";
}

/** A shell command was denied and the run produced nothing (no result, or an empty one). */
export function agyEndedBlocked(o: { denied: string[]; sawResult: boolean; noOutput: boolean }): boolean {
  return o.denied.includes('command') && (!o.sawResult || o.noOutput);
}

/** The tool names agy's stderr says it auto-denied: `a tool required the "mcp" permission…`. */
export function agyDeniedTools(stderr: string): string[] {
  return [...stderr.matchAll(/required the "([^"]+)" permission/g)].map((m) => m[1]);
}

/**
 * The plain reason for a finished agy run's failure, whichever channel agy used: stderr, a plain
 * stdout line, or a JSON `result` error. A `failure` that names sign-in / an unknown model is
 * classified even when the process exited 0; otherwise the combined text is judged with the
 * real exit code. Null = nothing recognised (caller falls back to the raw failure or exit code).
 */
export function agyCloseMessage(o: { stderr: string; stdoutTail: string; failure: string | null; code: number | null }): string | null {
  if (o.failure) {
    const fromResult = agyFailureMessage(o.failure, 1);
    if (fromResult && !/ENOENT/.test(o.failure)) return fromResult;
  }
  return agyFailureMessage(`${o.stderr}\n${o.stdoutTail}\n${o.failure ?? ''}`, o.code);
}

/**
 * The argv for a headless agy run. `--mode accept-edits` is deliberate: plain mode
 * auto-denies file writes, accept-edits allows them in the workspace and still soft-denies
 * shell and MCP. Never `--mode auto` or `--dangerously-skip-permissions`: nobody is there
 * to approve, and an unattended agent must not get shell.
 */
export function agyArgs(prompt: string, opts: { model?: string; resume?: string; addDirs?: string[] }): string[] {
  return [
    '-p', prompt, '--output-format', 'stream-json', '--mode', 'accept-edits',
    ...(opts.model ? ['--model', opts.model] : []),
    ...(opts.resume ? ['--conversation', opts.resume] : []),
    ...(opts.addDirs ?? []).flatMap((d) => ['--add-dir', d]),
  ];
}

/**
 * Whether an exited agy run failed. Exit 0 is not enough: agy can exit 0 with a
 * non-SUCCESS result, or say "authentication required" and exit 0 with no result
 * event at all — reporting either as completed would announce work that never ran.
 */
export function agyRunFailed(o: { code: number | null; failure: string | null; sawResult: boolean; signInError: boolean }): boolean {
  if (o.code !== 0 || o.failure) return true;
  return !o.sawResult && o.signInError;
}

/** A plain reason for a failed agy run, or null when stderr says nothing we recognise. */
export function agyFailureMessage(stderr: string, exitCode: number | null): string | null {
  if (/authentication required/i.test(stderr)) return "agy isn't signed in — run `agy` once in Terminal to log in.";
  if (exitCode === 1 && /unknown model/i.test(stderr)) return "agy doesn't know that model — pick one from `agy models` in Settings → Agents.";
  if (/ENOENT/.test(stderr)) return "agy isn't installed (or not on PATH).";
  return null;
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
  /** 'unknown': the status poll itself failed — that says nothing about the job. */
  status: 'idle' | 'busy' | 'retry' | 'unknown' | undefined;
  sawBusy: boolean;
  lastAssistantCompleted: boolean;
  elapsedMs: number;
}): boolean {
  if (s.status === 'busy' || s.status === 'retry' || s.status === 'unknown') return false;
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
