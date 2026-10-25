// apps/daemon/src/brain/run-files.ts
//
// The files one CLI-brain run is started with: its brief (`--append-system-prompt-file`) and its
// `--mcp-config` carrying the run's own bearer. Each run gets a fresh private dir (0700, files
// 0600, created exclusively) inside `dir` (itself tightened to 0700), and cleanup() removes it at
// the run's end. The bearer goes in a file, never argv or a log.

import fs from 'node:fs';
import path from 'node:path';
import { yuriMcpConfig } from '../connectors/consumers';

export interface RunFiles {
  briefFile?: string;
  mcpConfig?: string;
  cleanup(): void;
}

function writePrivate(file: string, text: string): void {
  // 'wx': never follow or reuse something already at that path.
  fs.writeFileSync(file, text, { mode: 0o600, flag: 'wx' });
  fs.chmodSync(file, 0o600); // the mode is masked by umask
}

export function writeRunFiles(
  dir: string,
  i: { brief?: string; mcp?: { endpointUrl: string; token: string; consumer: string } },
): RunFiles {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700); // an existing dir keeps its mode otherwise
  const runDir = fs.mkdtempSync(path.join(dir, 'run-')); // mkdtemp is 0700
  const cleanup = () => {
    try { fs.rmSync(runDir, { recursive: true, force: true }); } catch { /* best effort */ }
  };
  try {
    const out: RunFiles = { cleanup };
    if (i.brief !== undefined) {
      out.briefFile = path.join(runDir, 'brief.md');
      writePrivate(out.briefFile, i.brief);
    }
    if (i.mcp) {
      out.mcpConfig = path.join(runDir, 'mcp.json');
      const headers = { Authorization: `Bearer ${i.mcp.token}`, 'X-Yuri-Consumer': i.mcp.consumer };
      writePrivate(out.mcpConfig, JSON.stringify(yuriMcpConfig(i.mcp.endpointUrl, headers), null, 2));
    }
    return out;
  } catch (err) {
    cleanup(); // never leave a half-written bearer behind
    throw err;
  }
}
