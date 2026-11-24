// apps/daemon/src/brain/codex/stream.ts
//
// Parses Codex JSONL stream events. Mirrors agy/stream.ts.

export type CodexEvent =
  | { type: 'thread.started'; threadId: string }
  | { type: 'item.completed'; item: CodexItem }
  | { type: 'turn.started' }
  | { type: 'turn.completed' }
  | { type: 'turn.failed'; error: { message: string } }
  | { type: 'error'; message: string }
  | { type: 'unknown'; raw: unknown };

export interface CodexItem {
  id: string;
  type: 'tool_call' | 'tool_output' | 'message' | 'error' | 'reasoning' | 'unknown';
  name?: string;
  arguments?: unknown;
  output?: unknown;
  content?: string;
  role?: 'assistant' | 'user' | 'system';
  status?: 'completed' | 'failed';
  error?: { message: string };
  usage?: CodexUsage;
}

export interface CodexUsage {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cost_usd?: number;
}

export interface CodexResultEvent {
  type: 'result';
  status: 'SUCCESS' | 'FAILED' | 'ERROR';
  error?: string;
  response?: string;
  usage?: CodexUsage;
  conversationId?: string;
}

export interface CodexRunResult {
  kind: 'done' | 'timeout' | 'stalled' | 'spawn_error' | 'aborted';
  result: CodexResultEvent | null;
  exitCode: number | null;
  stderr: string;
  conversationId?: string;
}

/** Extracts a text delta from an item if it's a message. */
export function textDelta(item: CodexItem): string | null {
  if (item.type === 'message' && item.content) {
    return item.content;
  }
  return null;
}

/** Extracts tool name and args from a tool_call item. */
export function toolCall(item: CodexItem): { name: string; args: unknown } | null {
  if (item.type === 'tool_call' && item.name) {
    return { name: item.name, args: item.arguments ?? {} };
  }
  return null;
}

/** Extracts tool output from a tool_output item. */
export function toolOutput(item: CodexItem): { name: string; output: unknown; error?: string } | null {
  if (item.type === 'tool_output' && item.name) {
    return { name: item.name, output: item.output, error: item.error?.message };
  }
  return null;
}

/** Checks if a result event indicates interruption. */
export function isInterrupted(result: CodexResultEvent | null): boolean {
  if (!result) return false;
  return result.status === 'FAILED' && result.error?.includes('interrupt') === true;
}

/** Classifies a failure for the Brain contract. */
export function classifyCodexFailure(
  result: CodexResultEvent | null,
  exitCode: number | null,
  stderr: string
): 'unavailable' | 'model_unavailable' | 'timeout' | 'other' {
  if (!result) {
    const err = stderr.toLowerCase();
    if (err.includes('enoent') || err.includes('not found')) return 'unavailable';
    if (err.includes('model') && (err.includes('not found') || err.includes('not supported') || err.includes('unavailable'))) {
      return 'model_unavailable';
    }
    return 'other';
  }
  if (result.status === 'FAILED') {
    const msg = (result.error ?? '').toLowerCase();
    if (msg.includes('model') && (msg.includes('not found') || msg.includes('not supported') || msg.includes('unavailable') || msg.includes('limit'))) {
      return 'model_unavailable';
    }
    if (msg.includes('quota') || msg.includes('limit') || msg.includes('rate limit')) {
      return 'unavailable';
    }
    if (msg.includes('timeout') || msg.includes('timed out')) {
      return 'timeout';
    }
    if (msg.includes('auth') || msg.includes('login') || msg.includes('unauthorized')) {
      return 'unavailable';
    }
  }
  return 'other';
}

/** Parses a single JSONL line into a CodexEvent. */
export function parseCodexLine(line: string): CodexEvent | null {
  const trimmed = line.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed.type === 'thread.started' && parsed.thread_id) {
      return { type: 'thread.started', threadId: parsed.thread_id };
    }
    if (parsed.type === 'item.completed' && parsed.item) {
      return { type: 'item.completed', item: parsed.item as CodexItem };
    }
    if (parsed.type === 'turn.started') {
      return { type: 'turn.started' };
    }
    if (parsed.type === 'turn.completed') {
      return { type: 'turn.completed' };
    }
    if (parsed.type === 'turn.failed' && parsed.error) {
      return { type: 'turn.failed', error: parsed.error };
    }
    if (parsed.type === 'error' && parsed.message) {
      return { type: 'error', message: parsed.message };
    }
    return { type: 'unknown', raw: parsed };
  } catch {
    return { type: 'unknown', raw: trimmed };
  }
}