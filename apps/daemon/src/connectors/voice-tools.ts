// The two voice tools behind "check my mail" / "what's on my calendar": pure
// handlers over the hub so they test without the tool agent. Approval for writes
// happens inside hub.callTool, never here.

import { formatToolHits } from './endpoint';
import type { ConnectorHub } from './hub';

export type VoiceHub = Pick<ConnectorHub, 'searchTools' | 'callTool'> & {
  views(): Array<{ status: string }>;
};

export type VoiceToolOutcome = { success: true; result: string } | { success: false; error: string };

const UNAVAILABLE = 'Integrations are unavailable right now.';
/** Spoken answers stay short; the hub text is cut to this. */
export const VOICE_RESULT_MAX_CHARS = 4000;

/**
 * A hub tool name (`<connector-id>__<tool>`). Gemini Live sometimes calls one of these
 * directly as a function — it saw the name in find_connected_tools' output — instead of
 * through use_connected_tool; the tool agent routes such calls to the hub.
 */
export function isConnectorToolName(name: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*__[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name);
}

export function findConnectedTools(hub: VoiceHub | null, query: string): VoiceToolOutcome {
  if (!hub) return { success: false, error: UNAVAILABLE };
  if (!hub.views().some((v) => v.status === 'connected')) {
    return { success: true, result: 'No platforms are connected. The user can connect them in Integrations.' };
  }
  return { success: true, result: formatToolHits(hub.searchTools(query, 8)) };
}

export async function useConnectedTool(hub: VoiceHub | null, tool: string, rawArguments: string): Promise<VoiceToolOutcome> {
  if (!hub) return { success: false, error: UNAVAILABLE };
  let parsed: unknown;
  try { parsed = JSON.parse(rawArguments); } catch { parsed = undefined; }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { success: false, error: 'arguments must be a JSON object' };
  }
  const out = await hub.callTool(tool, parsed as Record<string, unknown>, 'Yuri');
  if (!out.ok) return { success: false, error: out.text };
  return { success: true, result: out.text.slice(0, VOICE_RESULT_MAX_CHARS) };
}
