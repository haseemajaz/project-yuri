// apps/daemon/src/notch/agent-tokens.ts
//
// Per-agent bearer tokens for the connector endpoint (spec §6.4). A token is the key an agent the
// USER runs (Claude Code, OpenCode) holds to reach Yuri; it fixes who is calling. Only sha-256
// hashes are stored, so the file cannot be used to call the endpoint. Tokens are never logged.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type AgentName = 'claude' | 'opencode';
const AGENTS: readonly AgentName[] = ['claude', 'opencode'];

export const defaultTokensPath = (): string => path.join(os.homedir(), '.yuri', 'agent-tokens.json');

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

function read(file: string): Partial<Record<AgentName, string>> {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof raw !== 'object' || raw === null) return {};
    const out: Partial<Record<AgentName, string>> = {};
    for (const a of AGENTS) {
      const h = (raw as Record<string, unknown>)[a];
      if (typeof h === 'string') out[a] = h;
    }
    return out;
  } catch {
    return {};
  }
}

function write(file: string, data: Partial<Record<AgentName, string>>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

/** Mints a fresh token for the agent (replacing its old one) and returns it — the only time it is visible. */
export function mintAgentToken(agent: AgentName, file = defaultTokensPath()): string {
  const token = randomBytes(32).toString('hex');
  write(file, { ...read(file), [agent]: sha(token) });
  return token;
}

export function revokeAgentToken(agent: AgentName, file = defaultTokensPath()): void {
  const cur = read(file);
  if (!(agent in cur)) return;
  delete cur[agent];
  write(file, cur);
}

/** The stored hash for the agent (opaque), taken before a re-mint so a failed install can put it back. */
export function snapshotAgentToken(agent: AgentName, file = defaultTokensPath()): string | undefined {
  return read(file)[agent];
}

/** Puts a snapshot back (undefined = there was none, so the agent ends with no token). */
export function restoreAgentToken(agent: AgentName, snap: string | undefined, file = defaultTokensPath()): void {
  if (snap === undefined) { revokeAgentToken(agent, file); return; }
  write(file, { ...read(file), [agent]: snap });
}

/** Whether an install currently holds a token for the agent (a status check; the token itself is unrecoverable). */
export function hasAgentToken(agent: AgentName, file = defaultTokensPath()): boolean {
  const h = read(file)[agent];
  return typeof h === 'string' && /^[0-9a-f]{64}$/.test(h);
}

/** Which agent a token belongs to; null when unknown or revoked. Compares hashes in constant time. */
export function agentForToken(token: string, file = defaultTokensPath()): AgentName | null {
  if (!token) return null;
  const got = Buffer.from(sha(token), 'hex');
  const stored = read(file);
  let found: AgentName | null = null;
  for (const a of AGENTS) {
    const h = stored[a];
    if (h && /^[0-9a-f]{64}$/.test(h) && timingSafeEqual(got, Buffer.from(h, 'hex'))) found = a;
  }
  return found;
}
