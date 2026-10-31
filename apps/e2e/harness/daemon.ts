// apps/e2e/harness/daemon.ts
//
// Starts a real, built daemon in test mode (YURI_E2E=1) with HOME pointing at a fresh temp dir, so ~/.yuri and
// everything else it writes stays out of the maintainer's home; spec docs/superpowers/specs/2026-10-31-e2e-suite-design.md.

import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FakeScript } from './scripts'
import { DaemonClient } from './client'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
// The e2e build (`pnpm --filter @yuri/daemon build:e2e`): the shipped dist/ has the test mode compiled out.
const DAEMON = path.join(REPO, 'apps/daemon/dist-e2e/index.cjs')

export interface StartOptions {
  /** The fake brain's scripts (written to a file the daemon re-reads on every run). */
  scripts?: FakeScript[]
  /** Merged into the temp config.json (ports are always set by the harness). */
  config?: Record<string, unknown>
  /** Real Gemini for live tests: copies only the Gemini key from the maintainer's config. */
  live?: boolean
}

export interface Daemon {
  home: string
  client: DaemonClient
  /** Replace the fake brain's scripts; the next run reads them. */
  setScripts(scripts: FakeScript[]): void
  log(): string
  stop(): Promise<void>
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port
      srv.close(() => resolve(port))
    })
  })
}

/** The maintainer's Gemini keys (`ai.gemini.keys`), for live tests only; never any other secret. */
function liveGeminiKeys(): string[] {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.yuri', 'config.json'), 'utf8'))
    const keys = cfg?.ai?.gemini?.keys
    return Array.isArray(keys) ? keys.filter((k: unknown): k is string => typeof k === 'string' && !!k) : []
  } catch {
    return []
  }
}

/** The child's environment: the parent's, minus anything that would reach the maintainer's accounts or Yuri. */
function cleanEnv(home: string, scriptsFile: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(YURI_|GEMINI_|GOOGLE_|ANTHROPIC_|OPENAI_|OPENCODE_)/.test(k)) continue
    env[k] = v
  }
  return { ...env, HOME: home, YURI_E2E: '1', YURI_E2E_SCRIPTS: scriptsFile }
}

export async function startDaemon(opts: StartOptions = {}): Promise<Daemon> {
  if (!fs.existsSync(DAEMON)) throw new Error(`No e2e daemon build at ${DAEMON}: run \`pnpm --filter @yuri/daemon build:e2e\` first.`)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'yuri-e2e-'))
  const yuriDir = path.join(home, '.yuri')
  fs.mkdirSync(yuriDir, { recursive: true })

  const [ws, oc, agent, redirect] = [await freePort(), await freePort(), await freePort(), await freePort()]
  const config: Record<string, unknown> = {
    ...opts.config,
    server: { port: ws, host: 'localhost' },
    opencode: { port: oc },
    connectorAgentPort: agent,
    connectorRedirectPort: redirect,
  }
  if (opts.live) {
    const keys = liveGeminiKeys()
    if (!keys.length) throw new Error('Live test: no Gemini key in ~/.yuri/config.json (ai.gemini.keys)')
    config.ai = { ...(config.ai as object), gemini: { keys } }
  }
  fs.writeFileSync(path.join(yuriDir, 'config.json'), JSON.stringify(config, null, 2))
  const scriptsFile = path.join(home, 'e2e-scripts.json')
  fs.writeFileSync(scriptsFile, JSON.stringify(opts.scripts ?? []))

  const logFile = path.join(home, 'daemon.log')
  const out = fs.openSync(logFile, 'a')
  // cwd = the temp HOME: the config loader also reads a `.env` found from cwd, and must find none.
  const child: ChildProcess = spawn(process.execPath, [DAEMON], {
    cwd: home, env: cleanEnv(home, scriptsFile), stdio: ['ignore', out, out], detached: true,
  })

  const tokenFile = path.join(yuriDir, 'daemon-token')
  const deadline = Date.now() + 20_000
  while (!fs.existsSync(tokenFile)) {
    if (child.exitCode !== null) throw new Error(`Daemon exited during startup:\n${fs.readFileSync(logFile, 'utf8')}`)
    if (Date.now() > deadline) throw new Error(`Daemon did not start in 20 s:\n${fs.readFileSync(logFile, 'utf8')}`)
    await new Promise((r) => setTimeout(r, 100))
  }
  const client = await DaemonClient.connect(ws, fs.readFileSync(tokenFile, 'utf8').trim())

  return {
    home,
    client,
    setScripts: (scripts) => fs.writeFileSync(scriptsFile, JSON.stringify(scripts)),
    log: () => fs.readFileSync(logFile, 'utf8'),
    async stop() {
      client.close()
      // The whole process group: anything the daemon spawned goes with it.
      try { process.kill(-child.pid!, 'SIGTERM') } catch { /* already gone */ }
      await new Promise((r) => setTimeout(r, 300))
      try { process.kill(-child.pid!, 'SIGKILL') } catch { /* already gone */ }
      if (process.env.YURI_E2E_KEEP !== '1') fs.rmSync(home, { recursive: true, force: true })
      else {
        // A kept live run must not leave copies of the maintainer's Gemini keys in a temp dir.
        if (opts.live) {
          const cfgFile = path.join(yuriDir, 'config.json')
          try {
            const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'))
            if (cfg?.ai?.gemini) cfg.ai.gemini.keys = []
            fs.writeFileSync(cfgFile, JSON.stringify(cfg, null, 2))
          } catch { /* the daemon may have rewritten it; best effort */ }
        }
        console.log(`[e2e] kept ${home}`)
      }
    },
  }
}
