import { execFile, execFileSync, spawn } from 'child_process';
import { randomBytes } from 'crypto';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';
import { expandedPath, findExecutable } from '../system-path';

/**
 * One long-lived `opencode serve` shared by every Yuri run — and attachable from
 * the user's terminal. The old design spawned a private server per daemon run and
 * leaked it when the daemon died; this keeps ONE, recorded in a state file, and
 * the next daemon reuses it.
 *
 * All process/network access goes through `SharedServerDeps` so the decision
 * logic is testable without ever touching a real opencode.
 */

export interface SharedServerState {
  pid: number;
  port: number;
  url: string;
  version: string;
  instanceId: string;
  startedAt: number;
  /**
   * The server was started with AGENT_WATCH_SKIP=1 (so the user's notch plugin stays silent
   * inside it). A server that outlives the daemon cannot inherit it later, so one recorded
   * without this is restarted once.
   */
  agentWatchSkip?: boolean;
}

export interface SharedServerDeps {
  /** ~/.yuri lives under it */
  home: string;
  /** `opencode --version`; null when it cannot be determined */
  opencodeVersion(): Promise<string | null>;
  /** detached + unref; returns pid */
  spawnServer(port: number, env: Record<string, string>, logFile: string): number;
  /**
   * foreign: something answered that is not our server (401, wrong password, not OpenCode).
   * timeoutMs: how long to wait for an answer (default 2 s).
   */
  health(url: string, password: string, timeoutMs?: number): Promise<{ ok: boolean; version?: string; foreign?: boolean }>;
  /** env marker via `ps eww`; the output is never logged (it holds the password) */
  isOurs(pid: number, instanceId: string): boolean;
  isListening(pid: number, port: number): boolean;
  /** The pid LISTENING on the port (`lsof -t`), or null — may differ from the spawned pid. */
  listenerPid(port: number): number | null;
  /** POST /global/dispose → SIGTERM → SIGKILL after 3 s */
  stop(url: string, password: string, pid: number): Promise<void>;
  freePort(): Promise<number>;
  now(): number;
}

/** 4096 is the user's own `opencode serve` default, so Yuri stays off it. */
export const SHARED_PORT_DEFAULT = 4196;

const STATE_FILE = 'opencode-server.json';
const PASSWORD_FILE = 'opencode-server.password';

const yuriDir = (home: string) => path.join(home, '.yuri');
const statePath = (home: string) => path.join(yuriDir(home), STATE_FILE);
const passwordPath = (home: string) => path.join(yuriDir(home), PASSWORD_FILE);
const logPath = (home: string) => path.join(yuriDir(home), 'logs', 'opencode-server.log');
const urlFor = (port: number) => `http://127.0.0.1:${port}`;

export function readState(home: string): SharedServerState | null {
  try {
    const s = JSON.parse(fs.readFileSync(statePath(home), 'utf8')) as Partial<SharedServerState>;
    if (
      typeof s.pid === 'number' && typeof s.port === 'number' && typeof s.url === 'string' &&
      typeof s.version === 'string' && typeof s.instanceId === 'string' && typeof s.startedAt === 'number'
    ) {
      const { agentWatchSkip, ...rest } = s as SharedServerState;
      return agentWatchSkip === true ? { ...rest, agentWatchSkip: true } : rest;
    }
  } catch { /* missing or corrupt: no server on record */ }
  return null;
}

/** Temp + rename so a crash mid-write never leaves a half-written file; 0600 throughout. */
function writeSecretFile(file: string, data: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600); // writeFile's mode is masked by umask and ignored for existing files
  fs.renameSync(tmp, file);
}

function readPassword(home: string): string | null {
  try {
    const existing = fs.readFileSync(passwordPath(home), 'utf8').trim();
    if (existing) {
      fs.chmodSync(passwordPath(home), 0o600);
      return existing;
    }
  } catch { /* first run, or deleted */ }
  return null;
}

function createPassword(home: string): string {
  const password = randomBytes(32).toString('hex');
  writeSecretFile(passwordPath(home), `${password}\n`);
  return password;
}

/**
 * The pid of the recorded server if it is PROVABLY ours — carries our instance marker and
 * listens on the recorded port — else null. Checks the listener too: a run recorded before
 * the listener pid was resolved may hold an npm wrapper's pid, which never listens itself.
 */
function provenPid(deps: SharedServerDeps, s: SharedServerState): number | null {
  if (deps.isOurs(s.pid, s.instanceId) && deps.isListening(s.pid, s.port)) return s.pid;
  const listener = deps.listenerPid(s.port);
  if (listener !== null && listener !== s.pid && deps.isOurs(listener, s.instanceId)) return listener;
  return null;
}

export interface EnsureOptions {
  pollMs?: number;
  timeoutMs?: number;
}

export async function ensureSharedServer(
  deps: SharedServerDeps,
  wantPort?: number,
  opts: EnsureOptions = {},
): Promise<{ url: string; password: string; reused: boolean; note?: string }> {
  const pollMs = opts.pollMs ?? 200;
  // Generous: the very first start can do one-time setup (installing the user's opencode
  // plugins) before it listens. Seen live: the first start missed a 15 s cap with an empty
  // log, then every later start was healthy in 2-6 s. Restarts that reuse never wait here.
  const timeoutMs = opts.timeoutMs ?? 45_000;
  const home = deps.home;
  let password = readPassword(home);

  let port = wantPort ?? SHARED_PORT_DEFAULT;
  const existing = readState(home);
  // Health alone proves nothing: opencode without a password answers 200 to any
  // Authorization, so a user's own `opencode serve` on the recorded port would look like
  // ours — and would be handed Yuri's connector endpoint and bearer. Only a server carrying
  // our instance marker AND listening on the recorded port is reused or stopped.
  const ownPid = existing ? provenPid(deps, existing) : null;
  if (existing && ownPid !== null) {
    if (password !== null) {
      let h = await deps.health(existing.url, password);
      // Ours but slow to answer (busy, or waking from sleep): give it one longer look
      // rather than starting a second server beside it.
      if (!h.ok) h = await deps.health(existing.url, password, 8000);
      if (h.ok) {
        const cli = await deps.opencodeVersion();
        // An undeterminable CLI version can't prove a mismatch, so keep the live server.
        if ((cli === null || h.version === cli) && existing.agentWatchSkip === true) {
          return { url: existing.url, password, reused: true };
        }
        if (h.version === cli || cli === null) {
          // Healthy and current, but started before AGENT_WATCH_SKIP: the notch plugin would
          // report Yuri's own jobs as the user's agents. One restart, once.
          console.warn("[YURI:brain] restarting Yuri's opencode server once so it stays silent to the notch plugin (AGENT_WATCH_SKIP)");
        }
      }
    }
    // Ours, but upgraded under us, wedged, or its password file is gone (so we can no
    // longer talk to it). It is proven ours, so stop it and take its port back — never
    // leave it running beside a second server.
    try {
      await deps.stop(existing.url, password ?? '', ownPid);
    } catch { /* it may already be gone; the start below reports a real failure */ }
    port = existing.port;
  }
  // A new password only when there is none, or the server that used it was just stopped
  // above. Regenerating while our server runs would lock us out of it.
  if (password === null) password = createPassword(home);

  let note: string | undefined;
  // Anything answering here now is not a server we can vouch for: either a foreign
  // process, or one we could not (or must not) stop. Never attach to it or kill it.
  const occupied = await deps.health(urlFor(port), password);
  if (occupied.ok || occupied.foreign) {
    const taken = port;
    port = await deps.freePort();
    note = `Port ${taken} is in use by another server, so Yuri's opencode server uses port ${port}.`;
  }

  const instanceId = randomBytes(8).toString('hex');
  const logFile = logPath(home);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const pid = deps.spawnServer(
    port,
    {
      ...(process.env as Record<string, string>),
      OPENCODE_SERVER_PASSWORD: password,
      YURI_OPENCODE_OWNER: 'yuri',
      YURI_OPENCODE_INSTANCE: instanceId,
      // Explicit, not just inherited: this server outlives the daemon, so the notch plugin
      // inside it must be told to stay silent whatever env a later daemon has.
      AGENT_WATCH_SKIP: '1',
    },
    logFile,
  );

  const url = urlFor(port);
  const deadline = deps.now() + timeoutMs;
  let version: string | undefined;
  for (;;) {
    const h = await deps.health(url, password);
    if (h.ok) { version = h.version; break; }
    if (deps.now() >= deadline) {
      // The child is provably ours; don't leave it running unrecorded — nor the real
      // server it may have started, if `opencode` is a wrapper.
      const listener = deps.listenerPid(port);
      for (const p of new Set([pid, ...(listener !== null ? [listener] : [])])) {
        if (deps.isOurs(p, instanceId)) {
          try { await deps.stop(url, password, p); } catch { /* best effort */ }
        }
      }
      throw new Error(`opencode server did not become healthy on ${url} within ${Math.round(timeoutMs / 1000)}s — see ${logFile}`);
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }

  // `opencode` may be an npm wrapper that runs the native binary as its child: then the
  // spawned pid never listens (so it could never be proven ours next time) and stopping it
  // would leave the real server running. Record the listener, once it carries our marker
  // (children inherit the env).
  const listener = deps.listenerPid(port);
  const serverPid = listener !== null && listener !== pid && deps.isOurs(listener, instanceId) ? listener : pid;

  const state: SharedServerState = {
    pid: serverPid, port, url, version: version ?? (await deps.opencodeVersion()) ?? 'unknown', instanceId, startedAt: deps.now(), agentWatchSkip: true,
  };
  writeSecretFile(statePath(home), JSON.stringify(state, null, 2));
  return { url, password, reused: false, ...(note ? { note } : {}) };
}

export function attachCommand(state: SharedServerState, home: string): string {
  const dir = home === os.homedir() ? '~/.yuri' : yuriDir(home);
  // `opencode attach` takes -p's default from this env var, so the password never shows
  // in the attach process's argv (visible to every user via ps).
  return `OPENCODE_SERVER_PASSWORD="$(cat ${dir}/${PASSWORD_FILE})" opencode attach ${state.url} --dir "$PWD"`;
}

// ---------------------------------------------------------------------------
// Real implementation. Exercised by the supervised run, not by unit tests.
// ---------------------------------------------------------------------------

const basic = (password: string) => `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export function realSharedServerDeps(home: string): SharedServerDeps {
  return {
    home,

    opencodeVersion: () =>
      new Promise((resolve) => {
        const bin = findExecutable('opencode');
        if (!bin) return resolve(null);
        // Capped: a wedged CLI must not hold up the daemon's start.
        execFile(bin, ['--version'], { timeout: 5000, env: { ...process.env, PATH: expandedPath() } }, (err, stdout) => {
          resolve(err ? null : stdout.trim().split(/\s+/).pop() || null);
        });
      }),

    spawnServer(port, env, logFile) {
      const bin = findExecutable('opencode');
      if (!bin) throw new Error('opencode is not installed');
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      const fd = fs.openSync(logFile, 'a', 0o600);
      const child = spawn(bin, ['serve', '--hostname', '127.0.0.1', '--port', String(port)], {
        cwd: home,
        env: { ...env, PATH: expandedPath() },
        detached: true,
        stdio: ['ignore', fd, fd],
      });
      fs.closeSync(fd);
      // An exec failure (ENOENT, EACCES) is emitted as 'error' on a later tick; with no
      // listener it would be an uncaught exception and take the daemon down.
      child.on('error', (err) => console.warn(`[YURI:brain] opencode serve failed to start: ${(err as NodeJS.ErrnoException).code ?? err.message}`));
      child.unref();
      if (!child.pid) throw new Error("failed to spawn opencode serve — opencode isn't installed or not on PATH");
      return child.pid;
    },

    async health(url, password, timeoutMs = 2000) {
      try {
        const res = await fetch(`${url}/global/health`, {
          headers: { Authorization: basic(password) },
          signal: AbortSignal.timeout(timeoutMs),
        });
        // Any HTTP answer that is not a healthy OpenCode reply to OUR password means
        // something else holds the port (401 = wrong password, non-JSON = not OpenCode).
        if (!res.ok) return { ok: false, foreign: true };
        const body = (await res.json().catch(() => null)) as { healthy?: boolean; version?: string } | null;
        if (!body || body.healthy !== true) return { ok: false, foreign: true };
        return { ok: true, version: body.version };
      } catch (err) {
        const code = (err as { cause?: { code?: string } }).cause?.code;
        // Refused = nothing there. A timeout or odd reply means something is, and it is not ours.
        if (code === 'ECONNREFUSED') return { ok: false };
        // Only a refused connection proves the port is free; resets, timeouts etc. mean
        // something is there that we cannot vouch for.
        return { ok: false, foreign: true };
      }
    },

    isOurs(pid, instanceId) {
      try {
        // The environment holds the server password: compare in memory, never log it.
        const out = execFileSync('ps', ['eww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8', timeout: 3000 });
        return out.includes(`YURI_OPENCODE_INSTANCE=${instanceId}`);
      } catch {
        return false;
      }
    },

    isListening(pid, port) {
      try {
        const out = execFileSync('lsof', ['-a', '-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-p', String(pid)], { encoding: 'utf8', timeout: 3000 });
        // -a ANDs the selectors (without it lsof ORs them); confirm the PID column anyway.
        return out.split('\n').slice(1).some((line) => line.trim().split(/\s+/)[1] === String(pid) && line.includes('LISTEN'));
      } catch {
        return false; // lsof exits 1 when nothing matches
      }
    },

    listenerPid(port) {
      try {
        const out = execFileSync('lsof', ['-t', '-nP', '-a', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8', timeout: 3000 });
        const pid = Number(out.split('\n').map((l) => l.trim()).find(Boolean));
        return Number.isInteger(pid) && pid > 0 ? pid : null;
      } catch {
        return null; // lsof exits 1 when nothing matches
      }
    },

    async stop(url, password, pid) {
      try {
        await fetch(`${url}/global/dispose`, { method: 'POST', headers: { Authorization: basic(password) }, signal: AbortSignal.timeout(2000) });
      } catch { /* fall through to signals */ }
      if (!pidAlive(pid)) return;
      try { process.kill(pid, 'SIGTERM'); } catch { return; }
      const until = Date.now() + 3000;
      while (Date.now() < until && pidAlive(pid)) await sleep(100);
      if (pidAlive(pid)) {
        try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
      }
    },

    freePort: () =>
      new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
          const { port } = srv.address() as net.AddressInfo;
          srv.close(() => resolve(port));
        });
      }),

    now: () => Date.now(),
  };
}
