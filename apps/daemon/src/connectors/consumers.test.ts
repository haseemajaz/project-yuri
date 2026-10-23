import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  claudeJobEnv, claudeMcpArgs, currentAgentMcp, setConnectorEndpoint, writeAgentMcpFiles,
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
  it('files are 0600 in a 0700 dir and contain only the endpoint bearer', () => {
    const dir = mk();
    const { claudeConfig } = writeAgentMcpFiles(ep, dir);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    for (const f of [claudeConfig]) {
      expect(path.dirname(f)).toBe(dir);
      expect(fs.statSync(f).mode & 0o777).toBe(0o600);
      const text = fs.readFileSync(f, 'utf8');
      expect(text).toContain('Bearer ep-bearer');
      expect(text.match(/Bearer [^"]+/g)).toEqual(['Bearer ep-bearer']);
    }
  });

  it('claude headers say Claude Code', () => {
    const { claudeConfig } = writeAgentMcpFiles(ep, mk());
    const c = JSON.parse(fs.readFileSync(claudeConfig, 'utf8'));
    expect(c).toEqual({ mcpServers: { yuri: { type: 'http', url: ep.url,
      // The job id is expanded by Claude Code from the job's own env (YURI_JOB_ID), so one shared file names each job.
      headers: { Authorization: 'Bearer ep-bearer', 'X-Yuri-Consumer': 'Claude Code', 'X-Yuri-Job': '${YURI_JOB_ID:-none}' } } } });
  });

  it('claudeMcpArgs is the exact array', () => {
    // Prompts go to the yuri server's approval_prompt (a card on screen) instead of being denied headless.
    expect(claudeMcpArgs('/x/claude.json')).toEqual([
      '--mcp-config', '/x/claude.json', '--allowedTools', 'mcp__yuri',
      '--permission-prompt-tool', 'mcp__yuri__approval_prompt',
    ]);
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

  it('a Claude job env names the job and turns GateGuard off for it alone', () => {
    expect(claudeJobEnv('job_ab12')).toEqual({ YURI_JOB_ID: 'job_ab12', ECC_GATEGUARD: 'off' });
  });
});
