// apps/daemon/src/brain/codex/runtime.ts
//
// Manages the Codex exec-server: spawn, reuse, stop, health check, config.
// Mirrors opencode-runtime.ts pattern.

import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { expandedPath } from '../../system-path';

const CODEX_EXEC_SERVER_PORT = 4198; // Different from opencode's 4097
const CODEX_EXEC_SERVER_HOST = '127.0.0.1';
const CODEX_TOKEN_FILE = path.join(os.homedir(), '.yuri', 'codex-token');
const CODEX_STATE_FILE = path.join(os.homedir(), '.yuri', 'codex-server.json');

interface CodexServerState {
  pid: number;
  port: number;
  token: string;
  configHash: string;
}

/** Build the Codex exec-server config content for Yuri's private server. */
export function buildCodexConfig(): string {
  // TOML config for Codex exec-server
  // We use capability-token auth with a token file
  return `
# Yuri's private Codex exec-server config
[server]
listen = "ws://${CODEX_EXEC_SERVER_HOST}:${CODEX_EXEC_SERVER_PORT}"
ws_auth = "capability-token"
ws_token_file = "${CODEX_TOKEN_FILE}"

# Disable telemetry
[analytics]
enabled = false

# Ensure non-interactive
[features]
non_interactive = true
`.trimStart();
}

/** Compute hash of config + token for change detection. */
export function computeConfigHash(config: string, token: string): string {
  const crypto = require('crypto');
  return crypto.createHash('sha256').update(config + token).digest('hex');
}

/** Generate a random capability token. */
export function generateToken(): string {
  const crypto = require('crypto');
  return crypto.randomBytes(32).toString('hex');
}

/** Ensure the Codex exec-server is running and healthy. */
export async function ensureCodexServer(
  log: (msg: string) => void,
  deps: { now: () => number; homeDir: string }
): Promise<{ url: string; token: string }> {
  const config = buildCodexConfig();
  let token: string;
  let state: CodexServerState | null = null;

  // Read or create token
  if (fs.existsSync(CODEX_TOKEN_FILE)) {
    token = fs.readFileSync(CODEX_TOKEN_FILE, 'utf8').trim();
  } else {
    token = generateToken();
    fs.writeFileSync(CODEX_TOKEN_FILE, token, { mode: 0o600 });
  }

  const configHash = computeConfigHash(config, token);

  // Read existing state
  if (fs.existsSync(CODEX_STATE_FILE)) {
    try {
      state = JSON.parse(fs.readFileSync(CODEX_STATE_FILE, 'utf8'));
    } catch {
      state = null;
    }
  }

  // Check if we can reuse the existing server
  if (state && state.pid && state.port === CODEX_EXEC_SERVER_PORT && state.configHash === configHash) {
    try {
      // Check if process is still alive
      process.kill(state.pid, 0);
      // Check if it's listening on the port
      const isListening = await checkPort(CODEX_EXEC_SERVER_HOST, state.port);
      if (isListening) {
        // Verify it's our server by checking /health or similar
        const healthy = await checkServerHealth(`http://${CODEX_EXEC_SERVER_HOST}:${state.port}`);
        if (healthy) {
          log('[YURI:codex] Reusing existing exec-server');
          return { url: `ws://${CODEX_EXEC_SERVER_HOST}:${state.port}`, token: state.token };
        }
      }
    } catch {
      // Process doesn't exist or not healthy
    }
  }

  // Stop any existing server on our port
  await stopExistingServer(log);

  // Start new server
  log('[YURI:codex] Starting Codex exec-server...');
  const child = spawn('codex', [
    'exec-server',
    '--listen', `ws://${CODEX_EXEC_SERVER_HOST}:${CODEX_EXEC_SERVER_PORT}`,
    '--ws-auth', 'capability-token',
    '--ws-token-file', CODEX_TOKEN_FILE,
    '--exit-on-stdin-close'
  ], {
    cwd: deps.homeDir,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      PATH: expandedPath(),
      CODEX_TELEMETRY: '0',
      CODEX_NON_INTERACTIVE: '1',
    }
  });

  child.unref();

  // Write PID file for potential reuse
  const newState: CodexServerState = {
    pid: child.pid!,
    port: CODEX_EXEC_SERVER_PORT,
    token,
    configHash,
  };
  fs.writeFileSync(CODEX_STATE_FILE, JSON.stringify(newState), { mode: 0o600 });

  // Wait for server to be ready
  await waitForServer(`ws://${CODEX_EXEC_SERVER_HOST}:${CODEX_EXEC_SERVER_PORT}`, token, log);

  log('[YURI:codex] Codex exec-server ready');
  return { url: `ws://${CODEX_EXEC_SERVER_HOST}:${CODEX_EXEC_SERVER_PORT}`, token };
}

/** Check if a port is listening. */
function checkPort(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const net = require('net');
    const socket = new net.Socket();
    socket.setTimeout(1000);
    socket.on('connect', () => { socket.destroy(); resolve(true); });
    socket.on('timeout', () => { socket.destroy(); resolve(false); });
    socket.on('error', () => resolve(false));
    socket.connect(port, host);
  });
}

/** Check server health via HTTP endpoint if available. */
async function checkServerHealth(url: string): Promise<boolean> {
  try {
    // Try to connect via WebSocket with a simple ping
    const response = await fetch(`${url.replace('ws://', 'http://')}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(2000)
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Wait for the Codex exec-server to be ready. */
async function waitForServer(url: string, token: string, log: (msg: string) => void): Promise<void> {
  const maxAttempts = 30; // 30 seconds max
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const ws = await connectWithToken(url, token);
      ws.close();
      return;
    } catch {
      await new Promise(r => setTimeout(r, 1000));
    }
  }
  throw new Error('Codex exec-server did not become ready in time');
}

/** Connect to WebSocket with capability token auth. */
function connectWithToken(url: string, token: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new (require('ws'))(url, {
      headers: {
        'Authorization': `Bearer ${token}`
      }
    });
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
    setTimeout(() => reject(new Error('Connection timeout')), 5000);
  });
}

/** Stop any existing Codex exec-server on our port. */
async function stopExistingServer(log: (msg: string) => void): Promise<void> {
  if (fs.existsSync(CODEX_STATE_FILE)) {
    try {
      const state = JSON.parse(fs.readFileSync(CODEX_STATE_FILE, 'utf8')) as CodexServerState;
      if (state.pid) {
        try {
          process.kill(state.pid, 'SIGTERM');
          await new Promise(r => setTimeout(r, 1000));
          try { process.kill(state.pid, 0); } catch { return; }
          process.kill(state.pid, 'SIGKILL');
        } catch {
          // Already dead
        }
      }
    } catch {
      // Ignore
    }
  }

  // Also kill anything on our port
  try {
    const { execSync } = require('child_process');
    const output = execSync(`lsof -ti:${CODEX_EXEC_SERVER_PORT}`, { encoding: 'utf8' }).trim();
    if (output) {
      for (const pid of output.split('\n')) {
        try { process.kill(parseInt(pid), 'SIGKILL'); } catch {}
      }
    }
  } catch {
    // lsof not available or no process
  }
}

/** Stop the Codex exec-server (called on daemon shutdown). */
export function stopCodexServer(log: (msg: string) => void): void {
  stopExistingServer(log).catch(() => {});
  try { fs.unlinkSync(CODEX_STATE_FILE); } catch {}
  try { fs.unlinkSync(CODEX_TOKEN_FILE); } catch {}
}