// apps/daemon/src/brain/run-files.ts
//
// The files one CLI-brain run is started with: its brief (`--append-system-prompt-file`) and its
// `--mcp-config` carrying the run's own bearer. Each run gets a fresh private dir (0700, files
// 0600, created exclusively) inside `dir` (itself tightened to 0700), and cleanup() removes it at
// the run's end. The bearer goes in a file, never argv or a log.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { yuriMcpConfig } from '../connectors/consumers';

/** Where run dirs live by default. Exported so a lane can deny its agent reads of it. */
export const BRAIN_RUNS_DIR = path.join(os.homedir(), '.yuri', 'brain-runs');
/** The env var a run's bearer is passed in when the config only names it (`tokenFromEnv`). */
export const BRAIN_TOKEN_ENV = 'YURI_BRAIN_TOKEN';

export interface RunFiles {
  briefFile?: string;
  mcpConfig?: string;
  settingsFile?: string;
  cleanup(): void;
}

function writePrivate(file: string, text: string): void {
  // 'wx': never follow or reuse something already at that path.
  fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
  fs.chmodSync(file, 0o600); // the mode is masked by umask
}

/**
 * `mcp.tokenFromEnv`: the header is the literal `Bearer ${YURI_BRAIN_TOKEN}`, expanded by the agent
 * from the run's env (as `X-Yuri-Job` is for Claude Code jobs), so the token is in no file at all.
 * Without it (agents that do not expand env in headers) the token is written, 0600.
 */
export function writeRunFiles(
  dir: string = BRAIN_RUNS_DIR,
  i: { brief?: string; settings?: Record<string, unknown> | ((runDir: string) => Record<string, unknown>); mcp?: { endpointUrl: string; token: string; consumer: string; tokenFromEnv?: boolean } } = {},
): RunFiles {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700); // an existing dir keeps its mode otherwise
  const runDir = fs.mkdtempSync(path.join(dir, 'run-')); // mkdtemp is 0700
  const cleanup = () => {
    try { fs.rmSync(runDir, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  try {
    const out: RunFiles = { cleanup };
    if (i.settings) {
      out.settingsFile = path.join(runDir, 'settings.json');
      writePrivate(out.settingsFile, JSON.stringify(typeof i.settings === 'function' ? i.settings(runDir) : i.settings, null, 2));
    }
    if (i.brief !== undefined) {
      out.briefFile = path.join(runDir, 'brief.md');
      writePrivate(out.briefFile, i.brief);
    }
    if (i.mcp) {
      out.mcpConfig = path.join(runDir, 'mcp.json');
      const bearer = i.mcp.tokenFromEnv ? `\${${BRAIN_TOKEN_ENV}}` : i.mcp.token;
      const headers = { Authorization: `Bearer ${bearer}`, 'X-Yuri-Consumer': i.mcp.consumer };
      writePrivate(out.mcpConfig, JSON.stringify(yuriMcpConfig(i.mcp.endpointUrl, headers), null, 2));
    }
    return out;
  } catch (err) {
    cleanup(); // never leave a half-written bearer behind
    throw err;
  }
}
