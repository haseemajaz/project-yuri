// apps/daemon/src/connectors/consumers.ts
//
// Points the coding agents (opencode, Claude Code, Gemini CLI) at the daemon's loopback
// connector endpoint WITHOUT touching the user's own configs (~/.claude.json,
// ~/.gemini/settings.json, opencode config). Each agent takes a per-run override:
//   - opencode:    `config` option of createOpencodeServer (in-memory)
//   - Claude Code: `--mcp-config <file>` (additive; the user's servers still load)
//   - Gemini CLI:  env GEMINI_CLI_SYSTEM_DEFAULTS_PATH=<file> (lowest-precedence scope)
// The files live in a private temp dir (0700, files 0600) that holds only the endpoint
// bearer — never a platform token — and is removed when the daemon exits.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConnectorEndpoint } from './endpoint';

const SERVER_NAME = 'yuri';

function headers(ep: ConnectorEndpoint, consumer: 'opencode' | 'Claude Code' | 'Gemini CLI'): Record<string, string> {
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

export function writeAgentMcpFiles(ep: ConnectorEndpoint, dir: string): { claudeConfig: string; geminiSettings: string } {
  const claudeConfig = path.join(dir, 'claude-mcp.json');
  const geminiSettings = path.join(dir, 'gemini-settings.json');
  writePrivate(claudeConfig, {
    mcpServers: { [SERVER_NAME]: { type: 'http', url: ep.url, headers: headers(ep, 'Claude Code') } },
  });
  // trust: true — the hub enforces approvals, and a headless Gemini would otherwise
  // withhold every MCP tool that needs confirmation.
  writePrivate(geminiSettings, {
    mcpServers: { [SERVER_NAME]: { httpUrl: ep.url, headers: headers(ep, 'Gemini CLI'), trust: true } },
  });
  return { claudeConfig, geminiSettings };
}

/** `--allowedTools mcp__yuri` allows every tool of the server: headless runs cannot answer prompts. */
export function claudeMcpArgs(claudeConfigPath: string): string[] {
  return ['--mcp-config', claudeConfigPath, '--allowedTools', `mcp__${SERVER_NAME}`];
}

// Checked against the installed Gemini CLI (0.64.0 bundle, loadSettings/mergeSettings):
// GEMINI_CLI_SYSTEM_DEFAULTS_PATH replaces the system-DEFAULTS file, the lowest-precedence
// scope (schema defaults < system defaults < user < workspace < system), so it can never
// override the user's settings or an admin's system policy. `mcpServers` merges with
// shallow_merge across scopes, so the user's servers survive and `yuri` is added; `trust`
// is read from the merged entry, so `trust: true` still applies.
// CAVEAT, same CLI: both system files are skipped ("Security Warning") unless the file and
// every parent directory are owned by root and not group/other-writable — a per-user temp
// file never is, so on 0.64.0 Gemini does not see the endpoint (SETTINGS_PATH had the
// same check). Making that work needs a different mechanism; see the final-fix report.
export function geminiMcpEnv(geminiSettingsPath: string): Record<string, string> {
  return { GEMINI_CLI_SYSTEM_DEFAULTS_PATH: geminiSettingsPath };
}

interface AgentMcp { endpoint: ConnectorEndpoint; claudeConfig: string; geminiSettings: string }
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
