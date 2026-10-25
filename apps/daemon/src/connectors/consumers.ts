// apps/daemon/src/connectors/consumers.ts
//
// Points Claude Code jobs at the daemon's loopback connector endpoint WITHOUT
// touching the user's own ~/.claude.json: `--mcp-config <file>` is additive, so the
// user's servers still load. (Yuri's opencode server gets the same endpoint as its
// `yuri` MCP through OPENCODE_CONFIG_CONTENT — see brain/brain-config.ts.)
// The files live in a private temp dir (0700, files 0600) that holds only the endpoint
// bearer — never a platform token — and is removed when the daemon exits.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ConnectorEndpoint } from './endpoint';

const SERVER_NAME = 'yuri';

/** Expanded by Claude Code from each job's own env (job-manager sets it), so one shared file still
 *  tells the endpoint which job a permission prompt comes from. */
export const JOB_ID_ENV = 'YURI_JOB_ID';

/** Env for one Claude Code job. The user's GateGuard hook (ECC) is turned off for HER jobs only:
 *  its fact-forcing step blocks a headless job's first edit before Yuri's approval card can ask,
 *  and the card is the check for her jobs. The user's own sessions keep it. */
export function claudeJobEnv(jobId: string): Record<string, string> {
  return { [JOB_ID_ENV]: jobId, ECC_GATEGUARD: 'off' };
}

function headers(ep: ConnectorEndpoint, consumer: 'Claude Code'): Record<string, string> {
  return { Authorization: `Bearer ${ep.token}`, 'X-Yuri-Consumer': consumer, 'X-Yuri-Job': `\${${JOB_ID_ENV}:-none}` };
}

function writePrivate(file: string, body: unknown): void {
  fs.writeFileSync(file, JSON.stringify(body, null, 2), { mode: 0o600 });
  fs.chmodSync(file, 0o600); // writeFileSync's mode is masked by umask and ignored on overwrite
}

/** The `--mcp-config` body: the one `yuri` server. Shared with CLI-brain runs (brain/run-files.ts). */
export function yuriMcpConfig(url: string, headers: Record<string, string>): object {
  return { mcpServers: { [SERVER_NAME]: { type: 'http', url, headers } } };
}

export function writeAgentMcpFiles(ep: ConnectorEndpoint, dir: string): { claudeConfig: string } {
  const claudeConfig = path.join(dir, 'claude-mcp.json');
  writePrivate(claudeConfig, yuriMcpConfig(ep.url, headers(ep, 'Claude Code')));
  return { claudeConfig };
}

/**
 * `--allowedTools mcp__yuri` allows every tool of the server unasked. Any other prompt (a Write,
 * a Bash command) goes to the server's `approval_prompt` — a card on Yuri's screen — instead of
 * being denied because a headless run has nobody to ask.
 */
export function claudeMcpArgs(claudeConfigPath: string): string[] {
  return [
    '--mcp-config', claudeConfigPath, '--allowedTools', `mcp__${SERVER_NAME}`,
    // No `--permission-prompts host`: it is the default, and an older CLI would reject the flag.
    '--permission-prompt-tool', `mcp__${SERVER_NAME}__approval_prompt`,
  ];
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
