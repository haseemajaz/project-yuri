// Child processes for `local-http` connectors (e.g. the Google workspace-mcp server):
// spawn, wait until it listens, and learn when it dies.

import { spawn } from 'node:child_process';
import { connect, createServer } from 'node:net';

export interface SpawnedProcess {
  kill(): void;
  /** Called once when the process exits or fails to start (code null if it never ran). */
  onExit(cb: (code: number | null) => void): void;
}

/**
 * Output is discarded: these servers can echo request headers (bearer tokens) in debug
 * logs, and nothing of theirs may reach our logs.
 */
export function spawnLocalProcess(cmd: string, args: string[], env: Record<string, string | undefined>, cwd?: string): SpawnedProcess {
  const child = spawn(cmd, args, { env: env as NodeJS.ProcessEnv, stdio: 'ignore', ...(cwd ? { cwd } : {}) });
  let exited = false;
  const cbs: Array<(code: number | null) => void> = [];
  const fire = (code: number | null) => {
    if (exited) return;
    exited = true;
    for (const cb of cbs) cb(code);
  };
  child.on('exit', (code) => fire(code));
  child.on('error', () => fire(null));
  return {
    kill: () => { if (!exited) child.kill('SIGTERM'); },
    onExit: (cb) => { cbs.push(cb); },
  };
}

/**
 * A first `uvx`/`npx` run downloads its packages before the server starts. On a slow link
 * that took over 3 minutes for workspace-mcp, and giving up kills the download so the next
 * try starts from zero. A launcher that dies ends the wait at once (the hub races its exit).
 */
export const PORT_WAIT_MS = 15 * 60_000;
export const PORT_POLL_MS = 250;

function tryConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = connect({ port, host: '127.0.0.1' });
    const done = (ok: boolean) => { sock.removeAllListeners(); sock.destroy(); resolve(ok); };
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    sock.setTimeout(PORT_POLL_MS, () => done(false));
  });
}

/**
 * Whether 127.0.0.1:<port> can be bound right now. A port already taken (often a copy of
 * the same server left over from an earlier run) would make waitForPort succeed against
 * the wrong process, so the hub checks this before spawning.
 */
export function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const srv = createServer();
    srv.once('error', () => resolve(false));
    srv.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
      srv.close(() => resolve(true));
    });
  });
}

/** Polls a TCP connect to 127.0.0.1:<port> every 250 ms; rejects after PORT_WAIT_MS (15 min). */
export async function waitForPort(port: number, timeoutMs = PORT_WAIT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await tryConnect(port)) return;
    if (Date.now() >= deadline) throw new Error(`the local server did not start listening on port ${port}`);
    await new Promise((r) => setTimeout(r, PORT_POLL_MS));
  }
}
