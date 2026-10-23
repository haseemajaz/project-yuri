import type { PermissionEvaluation } from '@opencode/plugin/promise/permission';
import type { SessionContext } from '@opencode/plugin/promise/session';
import type { DaemonClient } from './client.js';

/**
 * Adds Yuri's brief to every request. Asked fresh each time (the brief follows the session's
 * directory and memory as they change); a failure adds nothing rather than failing the turn.
 */
export async function onContext(client: DaemonClient, e: Pick<SessionContext, 'sessionID' | 'system'>): Promise<void> {
  const r = await client.call<unknown>('brief', { sessionID: e.sessionID });
  if (r.ok && typeof r.value === 'string' && r.value.trim()) e.system.push({ type: 'text', text: r.value });
}

/**
 * Routine grants. Only an `ask` is ever raised, and only to `allow` on an explicit
 * `{allow:true}` — a deny is never lifted, and any failure leaves the ask (fail closed).
 */
export async function onEvaluate(
  client: DaemonClient,
  e: Pick<PermissionEvaluation, 'sessionID' | 'action' | 'resources' | 'effect'>,
): Promise<void> {
  if (e.effect !== 'ask') return;
  const r = await client.call<{ allow?: unknown }>('grant.check', {
    sessionID: e.sessionID,
    action: e.action,
    resources: [...e.resources],
  });
  if (r.ok && r.value && r.value.allow === true) e.effect = 'allow';
}

/**
 * The `yuri` MCP tools that take the stamp. Only the two meta tools: the hub's direct tools have
 * the platform's own (often strict) schemas, which would reject an extra `yuri_session`, and
 * opencode's `_meta` already carries the session for every MCP call. The plugin's own tools read
 * the session from their ToolContext, so they need no stamp either.
 */
const STAMPED = new Set(['yuri_use_connected_tool', 'yuri_find_connected_tools']);

/**
 * Stamps the real session on the `yuri` MCP meta tools, overwriting whatever the model put there.
 * An MCP call fires this twice (`execute`, then `yuri_<tool>`); only the second is a yuri call.
 * The endpoint prefers opencode's own `_meta` session, so this is the fallback.
 */
export function onExecuteBefore(e: { tool: string; sessionID: string; input: unknown }): void {
  if (!STAMPED.has(e.tool)) return;
  if (!e.input || typeof e.input !== 'object' || Array.isArray(e.input)) return;
  (e.input as Record<string, unknown>).yuri_session = e.sessionID;
}
