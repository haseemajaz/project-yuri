// apps/daemon/src/job-progress.ts
//
// Turns what a background agent emits into readable progress lines, for the
// job's tab in the UI and its log file. Pure — no I/O — so it can be tested
// against recorded events.

/** Keep one line short: a tool input can be a whole file. */
function clip(s: string, n = 160): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

/** The most telling field of a tool input, so `Read` shows its path, `Bash` its command. */
function brief(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const o = input as Record<string, unknown>;
  for (const k of ['command', 'file_path', 'filePath', 'path', 'pattern', 'url', 'query', 'description', 'prompt']) {
    if (typeof o[k] === 'string' && o[k]) return clip(o[k] as string, 120);
  }
  try { return clip(JSON.stringify(o), 120); } catch { return ''; }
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
        const what = st.title || brief(st.input);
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
