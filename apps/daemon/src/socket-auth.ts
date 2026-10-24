// apps/daemon/src/socket-auth.ts
//
// Who may open the daemon's WebSocket (ws://localhost:9600). It listens on loopback, but
// any web page the user visits can open a socket to loopback, and that socket carries
// everything: mcp_add_server spawns a command, permission_reply answers her approval cards,
// connector_tool_mode lifts a write approval. So an upgrade needs BOTH:
//
// - an Origin that is the Electron renderer: `file://` for the packaged app (checked against
//   a real Electron window), the electron-vite dev server on loopback in dev. Browsers always
//   send Origin on a WebSocket upgrade and a page cannot forge it; "null" (sandboxed iframes,
//   data: URLs — any site can make one) is never accepted.
// - the per-launch token, as the `token` query parameter. Electron main generates it and
//   passes it in YURI_DAEMON_TOKEN to the daemon it forks. In dev turbo starts the daemon, so
//   it makes its own; either way it is written to ~/.yuri/daemon-token (0600), which is how a
//   main that did not fork this daemon finds it. A web page can read neither.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export const TOKEN_ENV = 'YURI_DAEMON_TOKEN';
export const ORIGINS_ENV = 'YURI_ALLOWED_ORIGINS';
export const PACKAGED_ORIGIN = 'file://';
/** Shorter than this from the environment is ignored and replaced: it is not a secret. */
const MIN_TOKEN_LENGTH = 32;

export interface SocketAuth {
  token: string;
  /** Exact origins allowed; `null` = the defaults (`file://` and any loopback http(s) origin). */
  origins: readonly string[] | null;
}

export type UpgradeVerdict = { ok: true } | { ok: false; code: 401 | 403; reason: string };

export function tokenFilePath(home = os.homedir()): string {
  return path.join(home, '.yuri', 'daemon-token');
}

/**
 * Read the token and origins from `env`, and delete the token from it so nothing the daemon
 * spawns (opencode, agent CLIs, MCP servers) inherits it. No usable token → a fresh one.
 */
export function takeSocketAuth(env: NodeJS.ProcessEnv): SocketAuth {
  const given = env[TOKEN_ENV]?.trim();
  delete env[TOKEN_ENV];
  const token = given && given.length >= MIN_TOKEN_LENGTH ? given : randomBytes(32).toString('hex');
  const list = (env[ORIGINS_ENV] ?? '').split(',').map((o) => o.trim()).filter(Boolean);
  return { token, origins: list.length ? list : null };
}

function isLoopbackHttp(origin: string): boolean {
  let u: URL;
  try { u = new URL(origin); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  // An Origin is scheme://host[:port] only; anything more is not one a browser sent.
  if (u.username || u.password || origin !== u.origin) return false;
  return u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
}

export function isAllowedOrigin(origin: string | undefined, allowed: readonly string[] | null): boolean {
  if (!origin || origin === 'null') return false;
  if (allowed) return allowed.includes(origin);
  return origin === PACKAGED_ORIGIN || isLoopbackHttp(origin);
}

export function tokenFromUrl(url: string | undefined): string | null {
  try {
    return new URL(url || '/', 'http://localhost').searchParams.get('token');
  } catch {
    return null;
  }
}

export function tokenMatches(presented: string | null, expected: string): boolean {
  if (!presented || !expected) return false;
  const got = Buffer.from(presented);
  const want = Buffer.from(expected);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** The whole upgrade check: origin first (a stranger learns nothing about the token), then token. */
export function verifyUpgrade(req: { origin?: string; url?: string }, auth: SocketAuth): UpgradeVerdict {
  if (!isAllowedOrigin(req.origin, auth.origins)) return { ok: false, code: 403, reason: 'Origin not allowed' };
  if (!tokenMatches(tokenFromUrl(req.url), auth.token)) return { ok: false, code: 401, reason: 'Missing or wrong token' };
  return { ok: true };
}

/** Write the token 0600, replacing whatever an earlier daemon left (atomically, so main never reads half). */
export function writeTokenFile(token: string, file = tokenFilePath()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, token, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Remove the token file on shutdown — only if it is still ours (a newer daemon may have replaced it). */
export function removeTokenFile(token: string, file = tokenFilePath()): void {
  try {
    if (fs.readFileSync(file, 'utf8') === token) fs.unlinkSync(file);
  } catch {
    // Already gone.
  }
}
