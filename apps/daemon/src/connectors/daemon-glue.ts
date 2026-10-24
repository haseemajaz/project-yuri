// apps/daemon/src/connectors/daemon-glue.ts
//
// The pure decisions server.ts makes when wiring the connector hub in: which inbound
// WebSocket messages are well-formed, how often a connector's failure reaches the
// activity log, which URLs the daemon may hand to `open`, and how a custom manifest
// file is read. Kept out of server.ts so they can be tested.

import type { ToolMode } from '@yuri/connectors';
import type { ConnectorCall } from './hub';
import { isConnectorToolName } from './voice-tools';

export type ConnectorMessage =
  | { type: 'connector_connect'; id: string; fields: Record<string, string> }
  | { type: 'connector_disconnect'; id: string }
  | { type: 'connector_add_custom'; manifest: unknown }
  | { type: 'connector_update_custom'; id: string; manifest: unknown }
  | { type: 'connector_remove_custom'; id: string }
  | { type: 'connector_tool_mode'; id: string; tool: string; mode: ToolMode };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

/** A flat string→string object (sign-in fields); anything else is rejected. */
function flatStrings(v: unknown): Record<string, string> | null {
  if (v === undefined) return {};
  if (!isObject(v)) return null;
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(v)) {
    if (typeof val !== 'string') return null;
    out[k] = val;
  }
  return out;
}

/** The typed command for a connector_* message, or null when it is malformed (ignored). */
export function parseConnectorMessage(payload: unknown): ConnectorMessage | null {
  if (!isObject(payload)) return null;
  switch (payload.type) {
    case 'connector_connect': {
      const fields = flatStrings(payload.fields);
      return isId(payload.id) && fields ? { type: 'connector_connect', id: payload.id, fields } : null;
    }
    case 'connector_disconnect':
      return isId(payload.id) ? { type: 'connector_disconnect', id: payload.id } : null;
    case 'connector_remove_custom':
      return isId(payload.id) ? { type: 'connector_remove_custom', id: payload.id } : null;
    case 'connector_add_custom':
      return payload.manifest === undefined ? null : { type: 'connector_add_custom', manifest: payload.manifest };
    case 'connector_update_custom':
      return isId(payload.id) && payload.manifest !== undefined
        ? { type: 'connector_update_custom', id: payload.id, manifest: payload.manifest }
        : null;
    case 'connector_tool_mode':
      return isId(payload.id) && isId(payload.tool) && (payload.mode === 'free' || payload.mode === 'ask')
        ? { type: 'connector_tool_mode', id: payload.id, tool: payload.tool, mode: payload.mode }
        : null;
    default:
      return null;
  }
}

/** One activity-log entry per key per window — a dead server must not spam the toaster. */
export class ErrorDeduper {
  private readonly last = new Map<string, number>();

  constructor(private readonly windowMs: number, private readonly now: () => number = Date.now) {}

  shouldReport(key: string): boolean {
    const t = this.now();
    const prev = this.last.get(key);
    if (prev !== undefined && t - prev < this.windowMs) return false;
    this.last.set(key, t);
    return true;
  }
}

/** Only real web pages go to `open` — never a file, an app, or a flag-shaped string. */
export function isOpenableUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

/** A custom manifest file's contents. Unparseable text is passed through so the hub reports it. */
export function parseCustomManifest(raw: string | undefined): unknown {
  if (raw === undefined) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

const OUTCOME_TEXT: Record<ConnectorCall['outcome'], string> = {
  ok: 'done',
  failed: 'failed',
  not_approved: 'not approved on screen',
  unavailable: 'platform not connected',
  unknown_tool: 'unknown tool',
};

/**
 * The activity-log entry for one connector tool call (spec §4): connector, tool, consumer
 * and outcome — built only from those, so no argument or result can reach the log.
 */
export function connectorCallActivity(c: ConnectorCall, connectorName?: string): {
  kind: 'tool'; status: 'ok' | 'failed'; title: string; detail: string;
  debug: { facts: Record<string, string> };
} {
  const clip = (v: string) => v.slice(0, 64);
  const connector = clip(connectorName ?? c.connectorId) || 'unknown';
  const tool = clip(c.tool);
  return {
    kind: 'tool',
    status: c.ok ? 'ok' : 'failed',
    title: `${connector} · ${tool}`,
    detail: `${c.who} · ${OUTCOME_TEXT[c.outcome]}`,
    debug: { facts: { connector: clip(c.connectorId), tool, who: c.who, outcome: c.outcome } },
  };
}

/**
 * What the activity log and the UI's tool feed show of a voice tool call's arguments.
 * use_connected_tool's arguments are what she sends to a platform (mail bodies, messages),
 * so only the tool name is kept.
 */
export function loggableToolArgs(name: string, args: Record<string, unknown> | undefined): Record<string, unknown> {
  if (name === 'use_connected_tool') return typeof args?.tool === 'string' ? { tool: args.tool } : {};
  // A connector tool called directly by its hub name: its arguments are platform content
  // (recipients, message bodies) — the name, already in the activity title, is enough.
  if (isConnectorToolName(name)) return {};
  return args ?? {};
}
