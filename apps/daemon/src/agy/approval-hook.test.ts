import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as http from 'http';
import { spawnSync, spawn } from 'child_process';
import {
  AGY_HOOK_NAME, bridgeScript, hookEntry, planInstall, applyInstall, applyRemove, status, install, remove,
} from './approval-hook';

const tmpDirs: string[] = [];
const mkHome = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-agyhook-'));
  tmpDirs.push(d);
  return d;
};
afterEach(() => { while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });

const BRIDGE = '/h/.yuri/bin/yuri-agy-approve';
const hooksFile = (home: string) => path.join(home, '.gemini', 'config', 'hooks.json');
const other = { 'agent-notch': { enabled: true, PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: '/x/notch', timeout: 5 }] }] } };

describe('hookEntry', () => {
  it('matches the verified agy 1.4.3 format', () => {
    expect(AGY_HOOK_NAME).toBe('yuri-approvals');
    expect(hookEntry(BRIDGE, 150)).toEqual({
      enabled: true,
      PreToolUse: [{ matcher: 'run_command', hooks: [{ type: 'command', command: BRIDGE, timeout: 150 }] }],
    });
  });
});

describe('pure install/remove', () => {
  it('round-trips with another named hook present', () => {
    const { next, createdFile } = applyInstall(other, BRIDGE, 150);
    expect(createdFile).toBe(false);
    expect(next['agent-notch']).toEqual(other['agent-notch']);
    expect(next[AGY_HOOK_NAME]).toBeDefined();
    expect(applyRemove(next, { createdFile })).toEqual(other);
  });
  it('deletes a file we created when it ends up empty', () => {
    const { next, createdFile } = applyInstall(null, BRIDGE, 150);
    expect(createdFile).toBe(true);
    expect(applyRemove(next, { createdFile })).toBeNull();
  });
  it('keeps a pre-existing empty file', () => {
    const { next, createdFile } = applyInstall({}, BRIDGE, 150);
    expect(createdFile).toBe(false);
    expect(applyRemove(next, { createdFile })).toEqual({});
  });
  it('is idempotent', () => {
    const a = applyInstall(other, BRIDGE, 150).next;
    expect(applyInstall(a, BRIDGE, 150).next).toEqual(a);
  });
  it('plan and status', () => {
    expect(planInstall(other).alreadyInstalled).toBe(false);
    expect(planInstall(other).summary.length).toBeGreaterThan(0);
    const next = applyInstall(other, BRIDGE, 150).next;
    expect(planInstall(next).alreadyInstalled).toBe(true);
    expect(status(other, BRIDGE)).toBe('not_installed');
    expect(status(null, BRIDGE)).toBe('not_installed');
    expect(status(next, BRIDGE)).toBe('installed');
    expect(status(next, '/elsewhere/bridge')).toBe('outdated');
  });
});

describe('install / remove on disk (temp home)', () => {
  it('installs bridge 0755, hooks file, record; remove deletes a file we created', () => {
    const home = mkHome();
    install(home);
    const bridge = path.join(home, '.yuri', 'bin', 'yuri-agy-approve');
    expect(fs.statSync(bridge).mode & 0o777).toBe(0o755);
    expect(fs.readFileSync(bridge, 'utf8')).toBe(bridgeScript());
    const j = JSON.parse(fs.readFileSync(hooksFile(home), 'utf8'));
    expect(j[AGY_HOOK_NAME].PreToolUse[0].hooks[0]).toEqual({ type: 'command', command: bridge, timeout: 150 });
    expect(fs.existsSync(path.join(home, '.yuri', 'agy-hooks-installed.json'))).toBe(true);
    expect(fs.existsSync(path.join(home, '.yuri', 'backups'))).toBe(false); // nothing to back up
    remove(home);
    expect(fs.existsSync(hooksFile(home))).toBe(false);
    expect(fs.existsSync(path.join(home, '.yuri', 'agy-hooks-installed.json'))).toBe(false);
  });
  it('backs up an existing file (0600), keeps others, round-trips, idempotent reinstall', () => {
    const home = mkHome();
    fs.mkdirSync(path.dirname(hooksFile(home)), { recursive: true });
    fs.writeFileSync(hooksFile(home), JSON.stringify(other));
    install(home);
    install(home);
    const backups = fs.readdirSync(path.join(home, '.yuri', 'backups'));
    expect(backups.length).toBeGreaterThanOrEqual(1);
    expect(backups[0]).toMatch(/^agy-hooks-.*\.json$/);
    expect(fs.statSync(path.join(home, '.yuri', 'backups', backups[0])).mode & 0o777).toBe(0o600);
    const j = JSON.parse(fs.readFileSync(hooksFile(home), 'utf8'));
    expect(Object.keys(j).sort()).toEqual(['agent-notch', AGY_HOOK_NAME]);
    remove(home);
    expect(JSON.parse(fs.readFileSync(hooksFile(home), 'utf8'))).toEqual(other);
  });
});

describe('bridge script', () => {
  const run = (home: string, env: Record<string, string>) => {
    const f = path.join(home, 'bridge.sh');
    fs.writeFileSync(f, bridgeScript(), { mode: 0o755 });
    return spawnSync('sh', [f], { input: '{"toolCall":{}}', env: { PATH: process.env.PATH ?? '', ...env }, encoding: 'utf8' });
  };
  it('does nothing without YURI_AGY_JOB, fast', () => {
    const t = Date.now();
    const r = run(mkHome(), {});
    expect(r.stdout).toBe('');
    expect(r.status).toBe(0);
    expect(Date.now() - t).toBeLessThan(1000);
  });
  it('denies when Yuri is unreachable', () => {
    const r = run(mkHome(), { YURI_AGY_JOB: 'j1', YURI_AGY_URL: 'http://127.0.0.1:1', YURI_AGY_TOKEN: 't' });
    expect(JSON.parse(r.stdout)).toEqual({ decision: 'deny', reason: "Yuri isn't running." });
    expect(r.status).toBe(0);
  });
  it('relays the daemon decision and sends job, token and body', async () => {
    const seen: { url?: string; auth?: string; body?: string } = {};
    const server = http.createServer((req, res) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => {
        Object.assign(seen, { url: req.url, auth: req.headers.authorization, body: b });
        res.setHeader('content-type', 'application/json');
        res.end('{"decision":"auto_approve"}');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const port = (server.address() as { port: number }).port;
      const home = mkHome();
      const f = path.join(home, 'bridge.sh');
      fs.writeFileSync(f, bridgeScript(), { mode: 0o755 });
      // async spawn: spawnSync would block the stub server's event loop
      const out = await new Promise<{ stdout: string; code: number | null }>((resolve) => {
        const p = spawn('sh', [f], { env: { PATH: process.env.PATH ?? '', YURI_AGY_JOB: 'job 1', YURI_AGY_URL: `http://127.0.0.1:${port}`, YURI_AGY_TOKEN: 'sekret' } });
        let stdout = '';
        p.stdout.on('data', (c) => (stdout += c));
        p.on('close', (code) => resolve({ stdout, code }));
        p.stdin.end('{"toolCall":{"name":"run_command"}}');
      });
      expect(out.stdout).toBe('{"decision":"auto_approve"}');
      expect(out.code).toBe(0);
      const u = new URL(seen.url!, 'http://x');
      expect(u.pathname).toBe('/agy/approve');
      expect(u.searchParams.get('job')).toBe('job 1');
      expect(seen.auth).toBe('Bearer sekret');
      expect(seen.body).toBe('{"toolCall":{"name":"run_command"}}');
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
  it('never echoes the token', () => {
    expect(bridgeScript()).not.toMatch(/echo[^\n]*TOKEN|printf[^\n]*TOKEN/);
  });
});

describe('symlinked hooks.json', () => {
  it('install and remove write through to the link target and keep the link', () => {
    const home = mkHome();
    const real = path.join(home, 'dotfiles', 'hooks.json');
    fs.mkdirSync(path.dirname(real), { recursive: true });
    fs.writeFileSync(real, JSON.stringify(other));
    fs.mkdirSync(path.dirname(hooksFile(home)), { recursive: true });
    fs.symlinkSync(real, hooksFile(home));
    install(home);
    expect(fs.lstatSync(hooksFile(home)).isSymbolicLink()).toBe(true);
    expect(Object.keys(JSON.parse(fs.readFileSync(real, 'utf8'))).sort()).toEqual(['agent-notch', AGY_HOOK_NAME]);
    remove(home);
    expect(fs.lstatSync(hooksFile(home)).isSymbolicLink()).toBe(true);
    expect(JSON.parse(fs.readFileSync(real, 'utf8'))).toEqual(other);
  });
});
