// apps/daemon/src/brain/opencode-server.test.ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  attachCommand,
  ensureSharedServer,
  readState,
  SHARED_PORT_DEFAULT,
  type SharedServerDeps,
} from './opencode-server';

// Fake deps only — these tests must never spawn or kill a real opencode.
interface FakeServer { pid: number; port: number; version: string; instanceId: string; password: string }

function makeDeps(home: string, opts: { cliVersion?: string | null } = {}) {
  const servers: FakeServer[] = [];
  const foreignPorts = new Set<number>();
  const calls = {
    spawn: [] as { port: number; env: Record<string, string>; logFile: string }[],
    stop: [] as number[],
    health: [] as { url: string; timeoutMs?: number }[],
  };
  let nextPid = 1000;
  const cliVersion = opts.cliVersion === undefined ? '1.18.34' : opts.cliVersion;
  const deps: SharedServerDeps = {
    home,
    opencodeVersion: async () => cliVersion,
    spawnServer: (port, env, logFile) => {
      const pid = nextPid++;
      calls.spawn.push({ port, env, logFile });
      servers.push({ pid, port, version: cliVersion ?? '0', instanceId: env.YURI_OPENCODE_INSTANCE, password: env.OPENCODE_SERVER_PASSWORD });
      return pid;
    },
    health: async (url, password, timeoutMs) => {
      calls.health.push({ url, timeoutMs });
      const port = Number(new URL(url).port);
      const s = servers.find((x) => x.port === port);
      if (s) return s.password === password ? { ok: true, version: s.version } : { ok: false, foreign: true };
      if (foreignPorts.has(port)) return { ok: false, foreign: true };
      return { ok: false };
    },
    isOurs: (pid, instanceId) => servers.some((s) => s.pid === pid && s.instanceId === instanceId),
    isListening: (pid, port) => servers.some((s) => s.pid === pid && s.port === port),
    stop: async (_url, _pw, pid) => {
      calls.stop.push(pid);
      const i = servers.findIndex((s) => s.pid === pid);
      if (i >= 0) servers.splice(i, 1);
    },
    listenerPid: (port) => servers.find((s) => s.port === port)?.pid ?? null,
    freePort: async () => 50123,
    now: () => Date.now(),
  };
  return { deps, servers, foreignPorts, calls };
}

const FAST = { pollMs: 1, timeoutMs: 40 };

describe('ensureSharedServer', () => {
  let home: string;
  beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-ocs-')); });
  afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

  it('first run spawns, then writes state and password at 0600', async () => {
    const { deps, calls } = makeDeps(home);
    const r = await ensureSharedServer(deps, undefined, FAST);
    expect(r.reused).toBe(false);
    expect(calls.spawn).toHaveLength(1);
    expect(calls.spawn[0].port).toBe(SHARED_PORT_DEFAULT);
    expect(calls.spawn[0].env.YURI_OPENCODE_OWNER).toBe('yuri');
    expect(calls.spawn[0].env.OPENCODE_SERVER_PASSWORD).toBe(r.password);
    expect(calls.spawn[0].logFile).toBe(path.join(home, '.yuri', 'logs', 'opencode-server.log'));
    expect(r.password).toMatch(/^[0-9a-f]{64}$/);

    const statePath = path.join(home, '.yuri', 'opencode-server.json');
    const pwPath = path.join(home, '.yuri', 'opencode-server.password');
    expect(fs.statSync(statePath).mode & 0o777).toBe(0o600);
    expect(fs.statSync(pwPath).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(pwPath, 'utf8').trim()).toBe(r.password);
    const st = readState(home)!;
    expect(st.port).toBe(SHARED_PORT_DEFAULT);
    expect(st.url).toBe(`http://127.0.0.1:${SHARED_PORT_DEFAULT}`);
    expect(st.version).toBe('1.18.34');
    expect(st.instanceId).toBe(calls.spawn[0].env.YURI_OPENCODE_INSTANCE);
    expect(fs.readdirSync(path.join(home, '.yuri')).filter((f) => f.includes('.tmp'))).toEqual([]);
  });

  it('passes AGENT_WATCH_SKIP explicitly and records agentWatchSkip in the state file', async () => {
    const saved = process.env.AGENT_WATCH_SKIP;
    delete process.env.AGENT_WATCH_SKIP; // not inherited: it must be explicit
    try {
      const { deps, calls } = makeDeps(home);
      await ensureSharedServer(deps, undefined, FAST);
      expect(calls.spawn[0].env.AGENT_WATCH_SKIP).toBe('1');
      expect(readState(home)!.agentWatchSkip).toBe(true);
    } finally {
      if (saved !== undefined) process.env.AGENT_WATCH_SKIP = saved;
    }
  });

  it('restarts a healthy, current server recorded without agentWatchSkip, once, on the same port', async () => {
    const { deps, calls } = makeDeps(home);
    await ensureSharedServer(deps, undefined, FAST);
    const statePath = path.join(home, '.yuri', 'opencode-server.json');
    const old = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    delete old.agentWatchSkip; // what a pre-Phase-2 daemon wrote
    fs.writeFileSync(statePath, JSON.stringify(old));

    const r = await ensureSharedServer(deps, undefined, FAST);
    expect(r.reused).toBe(false);
    expect(calls.stop).toEqual([old.pid]);
    expect(calls.spawn).toHaveLength(2);
    expect(calls.spawn[1].port).toBe(old.port);
    expect(readState(home)!.agentWatchSkip).toBe(true);

    const third = await ensureSharedServer(deps, undefined, FAST); // now recorded: reused
    expect(third.reused).toBe(true);
    expect(calls.spawn).toHaveLength(2);
  });

  it('reuses a healthy server with a matching version without spawning', async () => {
    const { deps, calls } = makeDeps(home);
    const first = await ensureSharedServer(deps, undefined, FAST);
    const second = await ensureSharedServer(deps, undefined, FAST);
    expect(second.reused).toBe(true);
    expect(second.url).toBe(first.url);
    expect(second.password).toBe(first.password);
    expect(calls.spawn).toHaveLength(1);
    expect(calls.stop).toHaveLength(0);
  });

  it('stops our own server on a version mismatch, then respawns', async () => {
    const a = makeDeps(home, { cliVersion: '1.18.34' });
    await ensureSharedServer(a.deps, undefined, FAST);
    const oldPid = readState(home)!.pid;

    // Same fake world, but the CLI was upgraded.
    const upgraded: SharedServerDeps = { ...a.deps, opencodeVersion: async () => '1.19.0' };
    const r = await ensureSharedServer(upgraded, undefined, FAST);
    expect(a.calls.stop).toEqual([oldPid]);
    expect(a.calls.spawn).toHaveLength(2);
    expect(r.reused).toBe(false);
    expect(readState(home)!.pid).not.toBe(oldPid);
  });

  it('never stops a server it cannot prove is its own; uses a free port and notes it', async () => {
    const a = makeDeps(home, { cliVersion: '1.18.34' });
    await ensureSharedServer(a.deps, undefined, FAST);
    const oldPid = readState(home)!.pid;

    const upgraded: SharedServerDeps = {
      ...a.deps,
      opencodeVersion: async () => '1.19.0',
      isOurs: () => false,
    };
    const r = await ensureSharedServer(upgraded, undefined, FAST);
    expect(a.calls.stop).toHaveLength(0);
    expect(a.servers.some((s) => s.pid === oldPid)).toBe(true);
    expect(a.calls.spawn).toHaveLength(2);
    expect(a.calls.spawn[1].port).toBe(50123);
    expect(r.note).toMatch(/50123/);
    expect(readState(home)!.port).toBe(50123);
  });

  it('falls back to a free port with a note when a foreign listener holds the port', async () => {
    const { deps, foreignPorts, calls } = makeDeps(home);
    foreignPorts.add(SHARED_PORT_DEFAULT);
    const r = await ensureSharedServer(deps, undefined, FAST);
    expect(calls.spawn).toHaveLength(1);
    expect(calls.spawn[0].port).toBe(50123);
    expect(r.url).toBe('http://127.0.0.1:50123');
    expect(r.note).toContain(String(SHARED_PORT_DEFAULT));
    expect(calls.stop).toHaveLength(0);
  });

  it('honours a configured port', async () => {
    const { deps, calls } = makeDeps(home);
    await ensureSharedServer(deps, 4300, FAST);
    expect(calls.spawn[0].port).toBe(4300);
  });

  it('rejects naming the log file when the server never becomes healthy', async () => {
    const { deps } = makeDeps(home);
    deps.health = async () => ({ ok: false });
    await expect(ensureSharedServer(deps, undefined, FAST)).rejects.toThrow(
      path.join(home, '.yuri', 'logs', 'opencode-server.log'),
    );
    expect(readState(home)).toBeNull();
  });

  it('stops the server it just spawned when it never becomes healthy', async () => {
    const { deps, calls } = makeDeps(home);
    deps.health = async () => ({ ok: false });
    await expect(ensureSharedServer(deps, undefined, FAST)).rejects.toThrow(/opencode-server\.log/);
    expect(calls.stop).toEqual([calls.spawn.length ? 1000 : -1]);
  });

  it('treats a non-OpenCode responder on the port as foreign', async () => {
    const { deps, calls } = makeDeps(home);
    const real = deps.health;
    deps.health = async (url, pw) =>
      Number(new URL(url).port) === SHARED_PORT_DEFAULT ? { ok: false, foreign: true } : real(url, pw);
    const r = await ensureSharedServer(deps, undefined, FAST);
    expect(calls.spawn[0].port).toBe(50123);
    expect(r.note).toBeTruthy();
  });
});

describe('ensureSharedServer — only a server proven ours is reused or stopped', () => {
  let home: string;
  beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-ocs-')); });
  afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); });

  it('never reuses a healthy, matching server on the recorded port that is not provably ours (Focus 1)', async () => {
    const a = makeDeps(home);
    await ensureSharedServer(a.deps, undefined, FAST);
    // Yuri's server died and the user's unauthenticated `opencode serve --port 4196` took the
    // port: it answers 200 with the same version, but carries none of our markers.
    const r = await ensureSharedServer({ ...a.deps, isOurs: () => false }, undefined, FAST);
    expect(r.reused).toBe(false);
    expect(a.calls.stop).toHaveLength(0);
    expect(a.calls.spawn).toHaveLength(2);
    expect(a.calls.spawn[1].port).toBe(50123);
    expect(r.url).toBe('http://127.0.0.1:50123');
    expect(r.note).toMatch(/50123/);
  });

  it('(A) our server answering slowly is retried with a longer timeout and reused', async () => {
    const a = makeDeps(home);
    await ensureSharedServer(a.deps, undefined, FAST);
    const real = a.deps.health;
    let first = true;
    const slow: SharedServerDeps = {
      ...a.deps,
      health: async (url, pw, t) => {
        a.calls.health.push({ url, timeoutMs: t });
        if (first) { first = false; return { ok: false, foreign: true }; } // the 2 s probe timed out
        return real(url, pw, t);
      },
    };
    a.calls.health.length = 0;
    const r = await ensureSharedServer(slow, undefined, FAST);
    expect(r.reused).toBe(true);
    expect(a.calls.spawn).toHaveLength(1);
    expect(a.calls.stop).toHaveLength(0);
    expect(a.calls.health.some((h) => (h.timeoutMs ?? 0) >= 8000)).toBe(true);
  });

  it('(A) our server that stays unhealthy is stopped and replaced on the SAME port — never a second server', async () => {
    const a = makeDeps(home);
    await ensureSharedServer(a.deps, undefined, FAST);
    const oldPid = readState(home)!.pid;
    const real = a.deps.health;
    const wedged: SharedServerDeps = {
      ...a.deps,
      health: async (url, pw, t) =>
        a.servers.some((s) => s.pid === oldPid) ? { ok: false, foreign: true } : real(url, pw, t),
    };
    const r = await ensureSharedServer(wedged, undefined, FAST);
    expect(a.calls.stop).toEqual([oldPid]);
    expect(a.calls.spawn).toHaveLength(2);
    expect(a.calls.spawn[1].port).toBe(SHARED_PORT_DEFAULT);
    expect(r.note).toBeUndefined();
    expect(a.servers.map((s) => s.pid)).toEqual([readState(home)!.pid]);
  });

  it('(B) a version mismatch on a provably-ours server stops it and restarts on the same port', async () => {
    const a = makeDeps(home, { cliVersion: '1.18.34' });
    await ensureSharedServer(a.deps, 4300, FAST);
    const r = await ensureSharedServer({ ...a.deps, opencodeVersion: async () => '1.19.0' }, 4300, FAST);
    expect(a.calls.stop).toHaveLength(1);
    expect(a.calls.spawn[1].port).toBe(4300);
    expect(r.note).toBeUndefined();
  });

  it('(B) a mismatch it cannot prove is ours leaves the old server for the sweep: a new instance is recorded', async () => {
    const a = makeDeps(home, { cliVersion: '1.18.34' });
    await ensureSharedServer(a.deps, undefined, FAST);
    const old = readState(home)!;
    await ensureSharedServer({ ...a.deps, opencodeVersion: async () => '1.19.0', isListening: () => false, listenerPid: () => null }, undefined, FAST);
    expect(a.calls.stop).toHaveLength(0);
    // The orphan carries a Yuri marker with an instance that is no longer recorded — exactly
    // what the extended leak sweep matches.
    expect(readState(home)!.instanceId).not.toBe(old.instanceId);
  });

  it('(C) password file deleted while our server runs: stops it, new password, same port', async () => {
    const a = makeDeps(home);
    const first = await ensureSharedServer(a.deps, undefined, FAST);
    const oldPid = readState(home)!.pid;
    fs.rmSync(path.join(home, '.yuri', 'opencode-server.password'));
    const r = await ensureSharedServer(a.deps, undefined, FAST);
    expect(a.calls.stop).toEqual([oldPid]);
    expect(r.password).not.toBe(first.password);
    expect(r.reused).toBe(false);
    expect(a.calls.spawn).toHaveLength(2);
    expect(a.calls.spawn[1].port).toBe(SHARED_PORT_DEFAULT);
    expect(r.note).toBeUndefined();
    expect(fs.readFileSync(path.join(home, '.yuri', 'opencode-server.password'), 'utf8').trim()).toBe(r.password);
  });

  it('records the LISTENING pid when opencode is a wrapper that spawns the real server', async () => {
    const a = makeDeps(home);
    const realSpawn = a.deps.spawnServer;
    const wrapped: SharedServerDeps = {
      ...a.deps,
      spawnServer: (port, env, logFile) => {
        realSpawn(port, env, logFile); // the native server (pid 1000) inherits the env
        return 7777; // the npm wrapper's pid
      },
    };
    await ensureSharedServer(wrapped, undefined, FAST);
    expect(readState(home)!.pid).toBe(1000);
    // and the next run proves and reuses it
    const r = await ensureSharedServer(a.deps, undefined, FAST);
    expect(r.reused).toBe(true);
  });

  it('keeps the spawned pid when no listener pid can be found', async () => {
    const a = makeDeps(home);
    await ensureSharedServer({ ...a.deps, listenerPid: () => null }, undefined, FAST);
    expect(readState(home)!.pid).toBe(1000);
  });

  it('ignores a listener pid that does not carry our instance marker', async () => {
    const a = makeDeps(home);
    await ensureSharedServer({ ...a.deps, listenerPid: () => 4242 }, undefined, FAST);
    expect(readState(home)!.pid).toBe(1000);
  });
});

describe('attachCommand', () => {
  it('is exact', () => {
    const state = { pid: 1, port: 4196, url: 'http://127.0.0.1:4196', version: '1', instanceId: 'x', startedAt: 0 };
    expect(attachCommand(state, os.homedir())).toBe(
      'OPENCODE_SERVER_PASSWORD="$(cat ~/.yuri/opencode-server.password)" opencode attach http://127.0.0.1:4196 --dir "$PWD"',
    );
    expect(attachCommand(state, '/tmp/h')).toBe(
      'OPENCODE_SERVER_PASSWORD="$(cat /tmp/h/.yuri/opencode-server.password)" opencode attach http://127.0.0.1:4196 --dir "$PWD"',
    );
  });
});
