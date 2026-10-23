import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  BrainVersionMismatch,
  KNOWN_NEWEST_MIGRATION,
  assertBrainSchema,
  brainConfigHash,
  ensureBrainServer,
  readBrainRoot,
  writeBrainRoot,
  stopBrainServer,
  stopLegacyV1Server,
  type BrainServerState,
  type RuntimeDeps,
} from './opencode-runtime';

const BIN = '/fake/opencode';
const ENV: NodeJS.ProcessEnv = { OPENCODE_PASSWORD: 'pw', OPENCODE_CONFIG_CONTENT: '{"plugins":"tok-1"}', OPENCODE_DB: '/db' };
let home: string;

const stateFile = () => path.join(home, '.yuri', 'opencode-brain.json');
function writeState(s: Partial<BrainServerState> = {}): BrainServerState {
  const state: BrainServerState = {
    pid: 111, port: 4196, url: 'http://127.0.0.1:4196', version: '2.1.2', instanceId: 'abc', startedAt: 1, configHash: brainConfigHash(ENV), ...s,
  };
  fs.mkdirSync(path.join(home, '.yuri'), { recursive: true });
  fs.writeFileSync(stateFile(), JSON.stringify(state));
  return state;
}

function makeDeps(over: Partial<RuntimeDeps> = {}): RuntimeDeps & { spawned: Array<{ args: string[]; env: NodeJS.ProcessEnv }> } {
  const spawned: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = [];
  let t = 0;
  const deps: RuntimeDeps = {
    home,
    spawn: vi.fn((_bin, args, env) => {
      spawned.push({ args, env });
      return { pid: 222, onExit: () => {} };
    }),
    isAlive: vi.fn(() => false),
    envMarker: vi.fn(() => null),
    listenerPid: vi.fn(() => null),
    freePort: vi.fn(async () => 5555),
    info: vi.fn(async () => ({ version: '2.1.2' })),
    kill: vi.fn(async () => {}),
    readPassword: () => 'pw',
    now: () => (t += 1000),
    newestMigration: vi.fn(() => KNOWN_NEWEST_MIGRATION),
    ...over,
  };
  return Object.assign(deps, { spawned });
}

beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'brain-rt-')); });
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }); vi.restoreAllMocks(); });

describe('ensureBrainServer', () => {
  it('reuses a live, ours, matching server that is the listener on its port', async () => {
    writeState();
    const deps = makeDeps({ isAlive: () => true, envMarker: () => 'abc', listenerPid: () => 111 });
    const r = await ensureBrainServer(deps, BIN, ENV);
    expect(r).toEqual({ url: 'http://127.0.0.1:4196', password: 'pw', reused: true });
    expect(deps.spawn).not.toHaveBeenCalled();
  });

  it('restarts, on the same port, a server started with other bearers (an unclean exit)', async () => {
    writeState();
    let listener: number | null = 111;
    const deps = makeDeps({ isAlive: () => true, envMarker: () => 'abc', listenerPid: () => listener });
    (deps.kill as ReturnType<typeof vi.fn>).mockImplementation(async () => { listener = null; });
    const fresh = { ...ENV, OPENCODE_CONFIG_CONTENT: '{"plugins":"tok-2"}' };
    const r = await ensureBrainServer(deps, BIN, fresh);
    expect(deps.kill).toHaveBeenCalledWith(111);
    expect(r).toMatchObject({ url: 'http://127.0.0.1:4196', reused: false });
    expect(deps.spawned[0].args).toContain('4196');
    const st = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as BrainServerState;
    expect(st.configHash).toBe(brainConfigHash(fresh));
    expect(st.configHash).not.toBe(brainConfigHash(ENV));
  });

  it('a record from before the config hash is restarted, not trusted', async () => {
    writeState({ configHash: undefined });
    const deps = makeDeps({ isAlive: () => true, envMarker: () => 'abc', listenerPid: () => 111 });
    (deps.kill as ReturnType<typeof vi.fn>).mockImplementation(async () => { (deps.listenerPid as any) = () => null; });
    const r = await ensureBrainServer(deps, BIN, ENV);
    expect(r.reused).toBe(false);
    expect(deps.kill).toHaveBeenCalledWith(111);
  });

  it('does not reuse a recorded pid that is alive and marked but not the listener', async () => {
    writeState();
    const deps = makeDeps({ isAlive: () => true, envMarker: (pid) => (pid === 111 ? 'abc' : null), listenerPid: () => null });
    const r = await ensureBrainServer(deps, BIN, ENV);
    expect(deps.kill).toHaveBeenCalledWith(111);
    expect(r.reused).toBe(false);
    expect(deps.spawned[0].args).toContain('4196');
  });

  it('restarts a server answering the wrong version', async () => {
    writeState();
    let spawnedYet = false;
    const deps = makeDeps({
      isAlive: () => true,
      envMarker: () => 'abc',
      info: vi.fn(async () => ({ version: spawnedYet ? '2.1.2' : '2.1.1' })),
    });
    (deps.spawn as ReturnType<typeof vi.fn>).mockImplementation(() => { spawnedYet = true; return { pid: 222, onExit: () => {} }; });
    const r = await ensureBrainServer(deps, BIN, ENV);
    expect(deps.kill).toHaveBeenCalledWith(111);
    expect(deps.spawn).toHaveBeenCalledTimes(1);
    expect(r.reused).toBe(false);
  });

  it('moves to a free port when 4196 is held by a stranger', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const deps = makeDeps({
      listenerPid: (p) => (p === 4196 ? 999 : null),
      envMarker: (pid) => (pid === 999 ? 'stranger' : null),
    });
    const r = await ensureBrainServer(deps, BIN, ENV);
    expect(deps.spawned[0].args).toEqual(['serve', '--hostname', '127.0.0.1', '--port', '5555']);
    expect(r.url).toBe('http://127.0.0.1:5555');
    expect(deps.kill).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it('waits for /api/info then records state 0600, marker on a copied env', async () => {
    const base = { ...ENV };
    let calls = 0;
    const deps = makeDeps({ info: vi.fn(async () => (++calls < 3 ? null : { version: '2.1.2' })) });
    const r = await ensureBrainServer(deps, BIN, base);
    expect(r.reused).toBe(false);
    expect(calls).toBe(3);
    const st = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as BrainServerState;
    expect(st).toMatchObject({ pid: 222, port: 4196, url: 'http://127.0.0.1:4196', version: '2.1.2' });
    expect(fs.statSync(stateFile()).mode & 0o777).toBe(0o600);
    expect(deps.spawned[0].env.YURI_OPENCODE_INSTANCE).toBe(st.instanceId);
    expect(base).toEqual(ENV);
  });

  it('reports a schema mismatch before spawning and does not retry-loop', async () => {
    const newest = vi.fn(() => '20270101000000_x');
    const deps = makeDeps({ newestMigration: newest });
    const err = await ensureBrainServer(deps, BIN, ENV).catch((e) => e);
    expect(err).toBeInstanceOf(BrainVersionMismatch);
    expect(err).toMatchObject({ schema: true, found: '20270101000000_x' });
    expect(deps.spawn).not.toHaveBeenCalled();
    await expect(ensureBrainServer(deps, BIN, ENV)).rejects.toBeInstanceOf(BrainVersionMismatch);
    expect(newest).toHaveBeenCalledTimes(1);
    expect(deps.spawn).not.toHaveBeenCalled();
  });

  it('assertBrainSchema reads the DB at most every 30 s and throws on a newer schema', () => {
    let t = 0;
    let newest = KNOWN_NEWEST_MIGRATION;
    const read = vi.fn(() => newest);
    const deps = makeDeps({ newestMigration: read, now: () => t });
    assertBrainSchema(deps);
    t = 29_000;
    assertBrainSchema(deps);
    expect(read).toHaveBeenCalledTimes(1);
    newest = '20270101000000_x';
    t = 31_000;
    expect(() => assertBrainSchema(deps)).toThrow(BrainVersionMismatch);
    expect(read).toHaveBeenCalledTimes(2);
    // Latched: neither a re-read nor a pass within the latch.
    t = 40_000;
    expect(() => assertBrainSchema(deps)).toThrow(BrainVersionMismatch);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('treats 503 "plugins did not finish activating" as not ready yet', async () => {
    let calls = 0;
    const deps = makeDeps({
      info: vi.fn(async () => {
        if (++calls <= 2) throw Object.assign(new Error('Location plugins did not finish activating'), { status: 503 });
        return { version: '2.1.2' };
      }),
    });
    await expect(ensureBrainServer(deps, BIN, ENV)).resolves.toMatchObject({ reused: false });
    expect(calls).toBe(3);
  });

  it('never treats a 200 HTML response as healthy', async () => {
    const deps = makeDeps({ info: vi.fn(async () => null), now: (() => { let t = 0; return () => (t += 20_000); })() });
    await expect(ensureBrainServer(deps, BIN, ENV)).rejects.toThrow(/did not become healthy/);
    expect(deps.kill).toHaveBeenCalledWith(222);
  });
});

describe('stopBrainServer', () => {
  it('stops a proven-ours server and removes the state file', async () => {
    writeState();
    const deps = makeDeps({ isAlive: () => true, envMarker: () => 'abc' });
    await stopBrainServer(deps);
    expect(deps.kill).toHaveBeenCalledWith(111);
    expect(fs.existsSync(stateFile())).toBe(false);
  });
});

describe('stopLegacyV1Server', () => {
  const v1State = () => path.join(home, '.yuri', 'opencode-server.json');
  const v1Pw = () => path.join(home, '.yuri', 'opencode-server.password');
  function writeV1() {
    fs.mkdirSync(path.join(home, '.yuri'), { recursive: true });
    fs.writeFileSync(v1State(), JSON.stringify({ pid: 333, port: 4196, url: 'http://127.0.0.1:4196', version: '1.18.0', instanceId: 'old', startedAt: 1 }));
    fs.writeFileSync(v1Pw(), 'x');
  }

  it('only stops a proven-ours v1 server', async () => {
    writeV1();
    const stranger = makeDeps({ isAlive: () => true, envMarker: () => 'someone-else' });
    expect(await stopLegacyV1Server(stranger)).toBe(false);
    expect(stranger.kill).not.toHaveBeenCalled();

    writeV1();
    const ours = makeDeps({ isAlive: () => true, envMarker: () => 'old' });
    expect(await stopLegacyV1Server(ours)).toBe(true);
    expect(ours.kill).toHaveBeenCalledWith(333);
    expect(fs.existsSync(v1State())).toBe(false);
    expect(fs.existsSync(v1Pw())).toBe(false);
  });

  it('is a no-op without a v1 record', async () => {
    expect(await stopLegacyV1Server(makeDeps())).toBe(false);
  });
});

describe('root session record', () => {
  const rootFile = () => path.join(home, '.yuri', 'opencode-brain-root.json');
  const readFile = () => JSON.parse(fs.readFileSync(rootFile(), 'utf8'));

  it('keeps one root per directory, written 0600, read back only for the same db', () => {
    expect(readBrainRoot(home, '/db', '/a')).toBeNull();
    writeBrainRoot(home, '/db', '/a', 'ses_a');
    writeBrainRoot(home, '/db', '/b', 'ses_b');
    expect(fs.statSync(rootFile()).mode & 0o777).toBe(0o600);
    expect(readFile()).toEqual({ db: '/db', roots: { '/a': 'ses_a', '/b': 'ses_b' } });
    expect(readBrainRoot(home, '/db', '/a')).toBe('ses_a');
    expect(readBrainRoot(home, '/db', '/b')).toBe('ses_b');
    expect(readBrainRoot(home, '/db', '/c')).toBeNull();
    expect(readBrainRoot(home, '/other.db', '/a')).toBeNull();
    writeBrainRoot(home, '/db', '/a', 'ses_a2');
    expect(readFile().roots).toEqual({ '/a': 'ses_a2', '/b': 'ses_b' });
    fs.writeFileSync(rootFile(), '{not json');
    expect(readBrainRoot(home, '/db', '/a')).toBeNull();
  });

  it('reads an old single-root record as the root of the legacy (think) folder, and rewrites it on write', () => {
    fs.mkdirSync(path.join(home, '.yuri'), { recursive: true });
    fs.writeFileSync(rootFile(), JSON.stringify({ rootSessionId: 'ses_old', db: '/db' }));
    expect(readBrainRoot(home, '/db', '/think', '/think')).toBe('ses_old');
    expect(readBrainRoot(home, '/db', '/proj', '/think')).toBeNull();
    expect(readBrainRoot(home, '/db', '/think')).toBeNull(); // no legacy folder given: not guessed
    writeBrainRoot(home, '/db', '/proj', 'ses_proj', '/think');
    expect(readFile()).toEqual({ db: '/db', roots: { '/think': 'ses_old', '/proj': 'ses_proj' } });
  });

  it("a write drops another database's roots", () => {
    writeBrainRoot(home, '/old.db', '/a', 'ses_old');
    writeBrainRoot(home, '/db', '/b', 'ses_b');
    expect(readFile()).toEqual({ db: '/db', roots: { '/b': 'ses_b' } });
  });

  it('root ids survive stopBrainServer', async () => {
    writeState();
    writeBrainRoot(home, '/db', '/a', 'ses_root');
    await stopBrainServer(makeDeps());
    expect(fs.existsSync(stateFile())).toBe(false);
    expect(readBrainRoot(home, '/db', '/a')).toBe('ses_root');
  });
});
