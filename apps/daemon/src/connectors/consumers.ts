// apps/daemon/src/connectors/consumers.ts
//
// Points the coding agents (opencode, Claude Code) at the daemon's loopback
// connector endpoint WITHOUT touching the user's own configs (~/.claude.json,
// opencode config). Each agent takes a per-run override:
//   - opencode:    `POST /mcp` (client.mcp.add) per directory on the shared server (in-memory)
//   - Claude Code: `--mcp-config <file>` (additive; the user's servers still load)
// The files live in a private temp dir (0700, files 0600) that holds only the endpoint
// bearer — never a platform token — and is removed when the daemon exits.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConnectorEndpoint } from './endpoint';

const SERVER_NAME = 'yuri';

function headers(ep: ConnectorEndpoint, consumer: 'opencode' | 'Claude Code'): Record<string, string> {
  return { Authorization: `Bearer ${ep.token}`, 'X-Yuri-Consumer': consumer };
}

/** opencode's `Config` (verified against @opencode-ai/sdk McpRemoteConfig). */
export function opencodeMcpConfig(ep: ConnectorEndpoint): { mcp: Record<string, unknown> } {
  return {
    mcp: {
      [SERVER_NAME]: { type: 'remote', url: ep.url, enabled: true, headers: headers(ep, 'opencode') },
    },
  };
}

function writePrivate(file: string, body: unknown): void {
  fs.writeFileSync(file, JSON.stringify(body, null, 2), { mode: 0o600 });
  fs.chmodSync(file, 0o600); // writeFileSync's mode is masked by umask and ignored on overwrite
}

export function writeAgentMcpFiles(ep: ConnectorEndpoint, dir: string): { claudeConfig: string } {
  const claudeConfig = path.join(dir, 'claude-mcp.json');
  writePrivate(claudeConfig, {
    mcpServers: { [SERVER_NAME]: { type: 'http', url: ep.url, headers: headers(ep, 'Claude Code') } },
  });
  return { claudeConfig };
}

/** `--allowedTools mcp__yuri` allows every tool of the server: headless runs cannot answer prompts. */
export function claudeMcpArgs(claudeConfigPath: string): string[] {
  return ['--mcp-config', claudeConfigPath, '--allowedTools', `mcp__${SERVER_NAME}`];
}

interface AgentMcp { endpoint: ConnectorEndpoint; claudeConfig: string }
let current: AgentMcp | null = null;
let ownedDir: string | null = null;
let exitHooked = false;

function removeOwnedDir(): void {
  if (ownedDir) {
    try { fs.rmSync(ownedDir, { recursive: true, force: true }); } catch { /* best effort */ }
    ownedDir = null;
  }
}

/**
 * Register (or clear, with null) the endpoint the agents should use. When no `dir` is
 * given a private temp dir is created once and removed on process exit.
 */
export function setConnectorEndpoint(ep: ConnectorEndpoint | null, dir?: string): void {
  if (!ep) { current = null; removeOwnedDir(); return; }
  let target = dir;
  if (!target) {
    if (!ownedDir) ownedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-mcp-')); // mkdtemp is 0700
    target = ownedDir;
  }
  if (!exitHooked) { exitHooked = true; process.on('exit', removeOwnedDir); }
  const files = writeAgentMcpFiles(ep, target);
  current = { endpoint: ep, ...files };
}

export function currentAgentMcp(): AgentMcp | null {
  return current;
}
