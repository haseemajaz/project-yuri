// apps/daemon/src/brain/permissions.ts
//
// opencode stops a session and waits when a tool needs approval (by default:
// touching files outside the session's own folder). Nothing answered those, so a
// job that read the user's project from ~/.yuri/workspace just stalled until it
// timed out. These are the pure parts of surfacing them as toasts in Yuri.

/** A pending approval, as Yuri shows it. */
export interface PermissionRequest {
  id: string;
  sessionId: string;
  directory: string;
  /** opencode's permission kind: external_directory, edit, bash, webfetch, … */
  kind: string;
  /** What it wants to touch, as opencode reports it. */
  patterns: string[];
  /** What "Always" would allow from now on. */
  always: string[];
  /** The single most telling detail — a file path, a command, a URL. */
  target?: string;
  /** One plain-language line: "wants to read a file outside its folder". */
  action: string;
  askedAt: number;
}

export type PermissionReply = 'once' | 'always' | 'reject';

const ACTIONS: Record<string, string> = {
  external_directory: 'wants to access files outside its folder',
  edit: 'wants to edit a file',
  write: 'wants to write a file',
  bash: 'wants to run a command',
  webfetch: 'wants to fetch a web page',
  websearch: 'wants to search the web',
  read: 'wants to read a file',
  doom_loop: 'is repeating the same step — continue anyway?',
};

const asStrings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : typeof v === 'string' ? [v] : [];

/**
 * Normalise opencode's permission event. Handles both shapes it has used:
 * `permission.asked` (current: `permission`, `patterns`, `always`) and the older
 * `permission.updated` (`type`, `pattern`, `title`). Returns null when the event
 * is not a request this can answer (no id or session).
 */
export function toPermissionRequest(evt: any, directory: string, now = Date.now()): PermissionRequest | null {
  const type = evt?.type;
  if (type !== 'permission.asked' && type !== 'permission.updated') return null;
  const p = evt.properties ?? {};
  if (typeof p.id !== 'string' || typeof p.sessionID !== 'string') return null;
  const kind = String(p.permission ?? p.type ?? 'permission');
  const patterns = asStrings(p.patterns ?? p.pattern);
  const md = p.metadata ?? {};
  const target = [md.filepath, md.filePath, md.command, md.url, md.parentDir, patterns[0]]
    .find((x): x is string => typeof x === 'string' && x.length > 0);
  return {
    id: p.id,
    sessionId: p.sessionID,
    directory: typeof directory === 'string' ? directory : '',
    kind,
    patterns,
    always: asStrings(p.always),
    target,
    action: ACTIONS[kind] ?? (typeof p.title === 'string' && p.title ? p.title : `asks for "${kind}" permission`),
    askedAt: typeof p.time?.created === 'number' ? p.time.created : now,
  };
}

/** The id of the request a `permission.replied` event closes, and the reply. */
export function toPermissionReplied(evt: any): { id: string; reply: string } | null {
  if (evt?.type !== 'permission.replied') return null;
  const p = evt.properties ?? {};
  const id = p.requestID ?? p.permissionID ?? p.id;
  return typeof id === 'string' ? { id, reply: String(p.reply ?? p.response ?? '') } : null;
}

export function isPermissionReply(v: unknown): v is PermissionReply {
  return v === 'once' || v === 'always' || v === 'reject';
}
