import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { bridgeScript, installBridge, refreshBridge } from './bridge.js'
import path from 'node:path'
import { bridgePath, hookSocketPath } from './paths.js'
import { startHookServer, type HookServer } from './hook-server.js'

let dirs: string[] = []
let servers: HookServer[] = []
const mk = (prefix: string) => {
  const d = fs.mkdtempSync(prefix)
  dirs.push(d)
  return d
}
afterEach(async () => {
  for (const s of servers) await s.close().catch(() => {})
  servers = []
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
  dirs = []
})
let home: string
beforeEach(() => {
  home = mk('/tmp/aw-')
})
const env = (extra: Record<string, string> = {}) => ({ PATH: process.env.PATH ?? '', ...extra })

describe('bridge', () => {
  it('is a 0755 script that quotes the socket path', () => {
    const p = installBridge(home)
    expect(fs.statSync(p).mode & 0o777).toBe(0o755)
    expect(bridgeScript("/a b/it's.sock")).toContain(`'/a b/it'\\''s.sock'`)
  })

  it('exits 0 with no output and quickly when there is no socket', () => {
    const p = installBridge(home)
    const t = Date.now()
    const r = spawnSync('sh', [p, 'claude', '5'], { input: '{}', env: env() })
    expect(r.status).toBe(0)
    expect(r.stdout.toString()).toBe('')
    expect(Date.now() - t).toBeLessThan(1000)
  })

  it('does nothing when AGENT_WATCH_SKIP is set', async () => {
    let calls = 0
    servers.push(await startHookServer(hookSocketPath(home), async () => (calls++, { ok: true })))
    const p = installBridge(home)
    const r = spawnSync('sh', [p, 'claude', '5'], { input: '{}', env: env({ AGENT_WATCH_SKIP: '1' }) })
    expect(r.status).toBe(0)
    expect(r.stdout.toString()).toBe('')
    expect(calls).toBe(0)
  })

  it('refreshBridge rewrites a stale bridge (0755), leaves a current one, and never creates one', () => {
    const file = bridgePath(home)
    expect(refreshBridge(home)).toBe(false)
    expect(fs.existsSync(file)).toBe(false)
    installBridge(home)
    fs.writeFileSync(file, '#!/bin/sh\n# old\n', { mode: 0o644 })
    expect(refreshBridge(home)).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe(bridgeScript(hookSocketPath(home)))
    expect(fs.statSync(file).mode & 0o777).toBe(0o755)
    expect(refreshBridge(home)).toBe(false)
    expect(fs.readdirSync(path.dirname(file))).toEqual(['agent-notch-hook'])
  })

  const runAsync = (cmd: string, args: string[], input: string, e = env()) =>
    new Promise<{ status: number | null; stdout: string }>((resolve) => {
      const c = spawn(cmd, args, { env: e })
      let out = ''
      c.stdout.on('data', (d) => (out += d))
      c.on('close', (status) => resolve({ status, stdout: out }))
      c.stdin.end(input)
    })

  it('skips Claude SDK/headless runs (CLAUDE_CODE_ENTRYPOINT=sdk-*) but not interactive ones', async () => {
    let calls = 0
    servers.push(await startHookServer(hookSocketPath(home), async () => (calls++, { ok: true })))
    const p = installBridge(home)
    for (const ep of ['sdk-ts', 'sdk-cli', 'sdk-python']) {
      const r = await runAsync('sh', [p, 'claude', '5'], '{}', env({ CLAUDE_CODE_ENTRYPOINT: ep }))
      expect(r.status).toBe(0)
      expect(r.stdout).toBe('')
    }
    expect(calls).toBe(0)
    const ok = await runAsync('sh', [p, 'claude', '5'], '{}', env({ CLAUDE_CODE_ENTRYPOINT: 'cli' }))
    expect(ok.stdout).toBe('{"ok":true}')
    expect(calls).toBe(1)
    // The filter is Claude-only.
    await runAsync('sh', [p, 'antigravity', '5'], '{}', env({ CLAUDE_CODE_ENTRYPOINT: 'sdk-ts' }))
    expect(calls).toBe(2)
  })

  it('prints the server reply and sends agent, wait and body', async () => {
    let seen: any
    servers.push(await startHookServer(hookSocketPath(home), async (c) => ((seen = c), { ok: true })))
    const p = installBridge(home)
    const r = await runAsync('sh', [p, 'claude', '5'], '{"x":1}')
    expect(r).toEqual({ status: 0, stdout: '{"ok":true}' })
    expect(seen).toMatchObject({ agent: 'claude', wait: 5, body: { x: 1 } })
  })

  it('clamps a wait of 0 to 1 (curl --max-time 0 means no timeout)', async () => {
    let seen: any
    servers.push(await startHookServer(hookSocketPath(home), async (c) => ((seen = c), { ok: true })))
    const p = installBridge(home)
    await runAsync('sh', [p, 'claude', '0'], '{}')
    expect(seen.wait).toBe(1)
  })

  it('defaults a missing or non-numeric wait to 30', async () => {
    let seen: any
    servers.push(await startHookServer(hookSocketPath(home), async (c) => ((seen = c), { ok: true })))
    const p = installBridge(home)
    for (const args of [[p, 'claude'], [p, 'claude', ''], [p, 'claude', 'abc']]) {
      seen = undefined
      const r = await runAsync('sh', args, '{}')
      expect(r.stdout).toBe('{"ok":true}')
      expect(seen.wait).toBe(30)
    }
  })

  it('works when its own path contains a space', async () => {
    const spaced = mk('/tmp/aw x-')
    servers.push(await startHookServer(hookSocketPath(spaced), async () => ({ ok: true })))
    const p = installBridge(spaced)
    expect(p).toContain('Application Support')
    const r = await runAsync('sh', ['-c', `'${p}' claude 5`], '{}')
    expect(r).toEqual({ status: 0, stdout: '{"ok":true}' })
  })
})
