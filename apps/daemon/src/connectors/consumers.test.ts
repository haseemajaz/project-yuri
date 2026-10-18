import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  claudeMcpArgs, currentAgentMcp, geminiMcpEnv, opencodeMcpConfig, setConnectorEndpoint, writeAgentMcpFiles,
} from './consumers';
import type { ConnectorEndpoint } from './endpoint';

const ep: ConnectorEndpoint = { url: 'http://127.0.0.1:5555/mcp', token: 'ep-bearer', close: async () => {} };
const dirs: string[] = [];
const mk = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-mcp-test-')); fs.chmodSync(d, 0o700); dirs.push(d); return d; };

afterEach(() => {
  setConnectorEndpoint(null);
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe('connector consumers', () => {
  it('opencodeMcpConfig carries bearer and consumer header', () => {
    expect(opencodeMcpConfig(ep)).toEqual({
      mcp: { yuri: { type: 'remote', url: ep.url, enabled: true,
        headers: { Authorization: 'Bearer ep-bearer', 'X-Yuri-Consumer': 'opencode' } } },
    });
  });

  it('files are 0600 in a 0700 dir and contain only the endpoint bearer', () => {
    const dir = mk();
    const { claudeConfig, geminiSettings } = writeAgentMcpFiles(ep, dir);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    for (const f of [claudeConfig, geminiSettings]) {
      expect(path.dirname(f)).toBe(dir);
      expect(fs.statSync(f).mode & 0o777).toBe(0o600);
      const text = fs.readFileSync(f, 'utf8');
      expect(text).toContain('Bearer ep-bearer');
      expect(text.match(/Bearer [^"]+/g)).toEqual(['Bearer ep-bearer']);
    }
  });

  it('claude headers say Claude Code, gemini headers say Gemini CLI', () => {
    const { claudeConfig, geminiSettings } = writeAgentMcpFiles(ep, mk());
    const c = JSON.parse(fs.readFileSync(claudeConfig, 'utf8'));
    const g = JSON.parse(fs.readFileSync(geminiSettings, 'utf8'));
    expect(c).toEqual({ mcpServers: { yuri: { type: 'http', url: ep.url,
      headers: { Authorization: 'Bearer ep-bearer', 'X-Yuri-Consumer': 'Claude Code' } } } });
    expect(g).toEqual({ mcpServers: { yuri: { httpUrl: ep.url, trust: true,
      headers: { Authorization: 'Bearer ep-bearer', 'X-Yuri-Consumer': 'Gemini CLI' } } } });
  });

  it('claudeMcpArgs is the exact array', () => {
    expect(claudeMcpArgs('/x/claude.json')).toEqual(['--mcp-config', '/x/claude.json', '--allowedTools', 'mcp__yuri']);
  });

  it('geminiMcpEnv points the lowest-precedence system-defaults path at the file', () => {
    expect(geminiMcpEnv('/x/g.json')).toEqual({ GEMINI_CLI_SYSTEM_DEFAULTS_PATH: '/x/g.json' });
  });

  it('setConnectorEndpoint / currentAgentMcp round-trip, null clears', () => {
    expect(currentAgentMcp()).toBeNull();
    setConnectorEndpoint(ep, mk());
    const cur = currentAgentMcp();
    expect(cur?.endpoint).toBe(ep);
    expect(fs.existsSync(cur!.claudeConfig)).toBe(true);
    setConnectorEndpoint(null);
    expect(currentAgentMcp()).toBeNull();
  });
});
