import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BRAIN_RUNS_DIR, BRAIN_TOKEN_ENV, writeRunFiles } from './run-files';

let root = '';
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-runfiles-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const mode = (p: string) => fs.statSync(p).mode & 0o777;

describe('writeRunFiles', () => {
  it('writes the brief and MCP config 0600 in a 0700 dir; cleanup removes all', () => {
    const dir = path.join(root, 'claude-brain', 'runs');
    const f = writeRunFiles(dir, {
      brief: 'You work for Yuri.',
      mcp: { endpointUrl: 'http://127.0.0.1:4198/mcp', token: 'a'.repeat(64), consumer: 'Yuri (claude)' },
    });
    expect(f.briefFile && f.mcpConfig).toBeTruthy();
    expect(mode(f.briefFile!)).toBe(0o600);
    expect(mode(f.mcpConfig!)).toBe(0o600);
    expect(mode(path.dirname(f.briefFile!))).toBe(0o700);
    expect(mode(dir)).toBe(0o700);
    expect(fs.readFileSync(f.briefFile!, 'utf8')).toBe('You work for Yuri.');
    // The same shape as the shared claude-mcp.json, with the run's own bearer and consumer.
    expect(JSON.parse(fs.readFileSync(f.mcpConfig!, 'utf8'))).toEqual({
      mcpServers: {
        yuri: {
          type: 'http', url: 'http://127.0.0.1:4198/mcp',
          headers: { Authorization: `Bearer ${'a'.repeat(64)}`, 'X-Yuri-Consumer': 'Yuri (claude)' },
        },
      },
    });
    f.cleanup();
    expect(fs.existsSync(f.briefFile!)).toBe(false);
    expect(fs.existsSync(f.mcpConfig!)).toBe(false);
    expect(fs.existsSync(path.dirname(f.briefFile!))).toBe(false);
    f.cleanup(); // twice is harmless
  });

  it('two runs never share files', () => {
    const a = writeRunFiles(root, { brief: 'a' });
    const b = writeRunFiles(root, { brief: 'b' });
    expect(a.briefFile).not.toBe(b.briefFile);
    a.cleanup();
    expect(fs.readFileSync(b.briefFile!, 'utf8')).toBe('b');
    b.cleanup();
  });

  it('writes only what it is given', () => {
    const f = writeRunFiles(root, {});
    expect(f.briefFile).toBeUndefined();
    expect(f.mcpConfig).toBeUndefined();
    f.cleanup();
  });

  it('tightens a pre-existing loose parent dir', () => {
    const dir = path.join(root, 'loose');
    fs.mkdirSync(dir, { mode: 0o755 });
    fs.chmodSync(dir, 0o755);
    const f = writeRunFiles(dir, { brief: 'x' });
    expect(mode(dir)).toBe(0o700);
    f.cleanup();
  });

  it('with tokenFromEnv the bearer is the ${YURI_BRAIN_TOKEN} expansion and the token is in no file', () => {
    const token = 'b'.repeat(64);
    const f = writeRunFiles(root, {
      brief: 'brief',
      mcp: { endpointUrl: 'http://127.0.0.1:4198/mcp', token, consumer: 'Yuri (claude)', tokenFromEnv: true },
    });
    expect(BRAIN_TOKEN_ENV).toBe('YURI_BRAIN_TOKEN');
    const cfg = JSON.parse(fs.readFileSync(f.mcpConfig!, 'utf8'));
    expect(cfg.mcpServers.yuri.headers).toEqual({ Authorization: 'Bearer ${YURI_BRAIN_TOKEN}', 'X-Yuri-Consumer': 'Yuri (claude)' });
    for (const name of fs.readdirSync(path.dirname(f.mcpConfig!))) {
      expect(fs.readFileSync(path.join(path.dirname(f.mcpConfig!), name), 'utf8')).not.toContain(token);
    }
    f.cleanup();
  });

  it('runs live under ~/.yuri/brain-runs unless another dir is given', () => {
    expect(BRAIN_RUNS_DIR).toBe(path.join(os.homedir(), '.yuri', 'brain-runs'));
  });
});
