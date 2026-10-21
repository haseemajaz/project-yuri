import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { AgentNotchBusy, MAX_BODY_BYTES, MAX_HERMES_BODY_BYTES, isStaleConnectError, startHookServer, type HookServer, type HookCall } from './hook-server.js'

let dir: string
let sock: string
let servers: HookServer[] = []

beforeEach(() => {
  dir = fs.mkdtempSync('/tmp/aw-')
  sock = path.join(dir, 'h.sock')
})
afterEach(async () => {
  for (const s of servers) await s.close().catch(() => {})
  servers = []
  fs.rmSync(dir, { recursive: true, force: true })
})

async function start(handler: Parameters<typeof startHookServer>[1], p = sock) {
  const s = await startHookServer(p, handler)
  servers.push(s)
  return s
}

interface Res { status: number; body: string }
function post(
  opts: { method?: string; path?: string; headers?: Record<string, string>; body?: string | Buffer } = {},
): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { socketPath: sock, method: opts.method ?? 'POST', path: opts.path ?? '/hook', headers: opts.headers },
      (res) => {
        let b = ''
        res.on('data', (c) => (b += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b }))
      },
    )
    req.on('error', reject)
    req.end(opts.method === 'GET' ? undefined : (opts.body ?? '{}'))
  })
}
const H = (agent: string, wait?: string) => ({ 'X-Agent': agent, ...(wait ? { 'X-Wait': wait } : {}) })

describe('hook server', () => {
  it('prints the handler JSON', async () => {
    await start(async () => ({ a: 1 }))
    expect(await post({ headers: H('claude', '5') })).toEqual({ status: 200, body: '{"a":1}' })
  })

  it('passes agent, wait, term and parsed body to the handler', async () => {
    let seen: HookCall | undefined
    await start(async (c) => ((seen = c), null))
    await post({ headers: { ...H('antigravity', '7'), 'X-Term': 'w0t1p0:ABC' }, body: '{"x":2}' })
    expect(seen).toEqual({ agent: 'antigravity', wait: 7, term: 'w0t1p0:ABC', body: { x: 2 } })
  })

  it('null prints nothing', async () => {
    await start(async () => null)
    expect(await post({ headers: H('claude', '5') })).toEqual({ status: 200, body: '' })
  })

  it('unknown agent -> 200 empty, handler not called', async () => {
    let called = false
    await start(async () => ((called = true), { a: 1 }))
    expect(await post({ headers: H('gemini', '5') })).toEqual({ status: 200, body: '' })
    expect(called).toBe(false)
  })

  it('bad JSON -> 200 empty', async () => {
    let called = false
    await start(async () => ((called = true), { a: 1 }))
    expect(await post({ headers: H('claude', '5'), body: '{nope' })).toEqual({ status: 200, body: '' })
    expect(called).toBe(false)
  })

  it('a throwing handler -> 200 empty', async () => {
    await start(async () => {
      throw new Error('boom')
    })
    expect(await post({ headers: H('claude', '5') })).toEqual({ status: 200, body: '' })
  })

  it('X-Wait: 1 with a never-resolving handler -> empty in < 1.5s, signal aborted, late answer a no-op', async () => {
    let sig: AbortSignal | undefined
    let release!: (v: unknown) => void
    await start((_c, s) => {
      sig = s
      return new Promise((r) => (release = r))
    })
    const t = Date.now()
    const raw: Buffer[] = []
    const r = await new Promise<Res>((resolve, reject) => {
      const req = http.request({ socketPath: sock, method: 'POST', path: '/hook', headers: H('claude', '1') }, (res) => {
        let b = ''
        res.on('data', (c) => (b += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b }))
        // anything arriving on the socket after the response is complete is a violation
        res.socket.on('data', (c) => raw.push(c))
      })
      req.on('error', reject)
      req.end('{}')
    })
    expect(Date.now() - t).toBeLessThan(1500)
    expect(r).toEqual({ status: 200, body: '' })
    expect(sig?.aborted).toBe(true)
    release({ late: true }) // must not write, throw, or crash the server
    await new Promise((r) => setTimeout(r, 50))
    expect(raw).toEqual([]) // nothing beyond the single 200 '' the client already got
    expect(await post({ headers: H('claude', '1') }).catch(() => null)).not.toBeNull()
  })

  it('clamps X-Wait per agent (max)', async () => {
    const waits: Record<string, number> = {}
    await start(async (c) => ((waits[c.agent] = c.wait), null))
    await post({ headers: H('opencode', '99999') })
    await post({ headers: H('claude', '99999') })
    await post({ headers: H('antigravity', '99999') })
    await post({ headers: H('hermes', '99999') })
    expect(waits).toEqual({ opencode: 600, claude: 310, antigravity: 310, hermes: 310 })
  })

  it('clamps X-Wait 0 up to 1s and actually holds that long', async () => {
    let wait = -1
    await start((c) => {
      wait = c.wait
      return new Promise(() => {})
    })
    const t = Date.now()
    const r = await post({ headers: H('claude', '0') })
    const dt = Date.now() - t
    expect(wait).toBe(1)
    expect(r.body).toBe('')
    expect(dt).toBeGreaterThanOrEqual(900)
    expect(dt).toBeLessThan(1500)
  })

  it('a handler that throws synchronously -> 200 empty, server survives', async () => {
    await start((() => {
      throw new Error('sync boom')
    }) as never)
    expect(await post({ headers: H('claude', '5') })).toEqual({ status: 200, body: '' })
    expect(await post({ headers: H('claude', '5') })).toEqual({ status: 200, body: '' })
  })

  it('first answer wins: handler answer then disconnect does not abort', async () => {
    let sig: AbortSignal | undefined
    await start(async (_c, s) => ((sig = s), { ok: 1 }))
    expect((await post({ headers: H('claude', '5') })).body).toBe('{"ok":1}')
    await new Promise((r) => setTimeout(r, 50))
    expect(sig?.aborted).toBe(false)
  })

  it('first answer wins: disconnect then a late handler answer is ignored', async () => {
    let release!: (v: unknown) => void
    let entered!: () => void
    const got = new Promise<void>((r) => (entered = r))
    await start(() => {
      entered()
      return new Promise((r) => (release = r))
    })
    const req = http.request({ socketPath: sock, method: 'POST', path: '/hook', headers: H('claude', '30') })
    req.on('error', () => {})
    req.end('{}')
    await got
    req.destroy()
    await new Promise((r) => setTimeout(r, 50))
    release({ late: 1 }) // must not throw writing to a closed response
    await new Promise((r) => setTimeout(r, 50))
    expect(await post({ headers: H('claude', '1') }).catch(() => null)).toEqual({ status: 200, body: '' }) // server still serves (this hold expires)
  })

  it('stale-vs-live classification of connect errors', () => {
    for (const c of ['ECONNREFUSED', 'ENOENT', 'ENOTSOCK']) expect(isStaleConnectError(c)).toBe(true)
    for (const c of ['EAGAIN', 'EACCES', 'EPERM', 'ETIMEDOUT', undefined]) expect(isStaleConnectError(c)).toBe(false)
  })

  it('client abort mid-hold aborts the signal', async () => {
    let sig: AbortSignal | undefined
    let entered!: () => void
    const got = new Promise<void>((r) => (entered = r))
    await start((_c, s) => {
      sig = s
      entered()
      return new Promise(() => {})
    })
    const req = http.request({ socketPath: sock, method: 'POST', path: '/hook', headers: H('claude', '30') })
    req.on('error', () => {})
    req.end('{}')
    await got
    req.destroy()
    await new Promise((r) => setTimeout(r, 100))
    expect(sig?.aborted).toBe(true)
  })

  it('oversized body -> 413', async () => {
    await start(async () => null)
    const r = await post({ headers: H('claude', '5'), body: Buffer.alloc(MAX_BODY_BYTES + 10, 97) }).catch(
      (e: NodeJS.ErrnoException) => ({ status: -1, body: e.code ?? '' }),
    )
    // the server may close mid-upload, so the client can see the reset instead of the 413
    if (r.status === -1) expect(['EPIPE', 'ECONNRESET']).toContain(r.body)
    else expect(r.status).toBe(413)
  })

  it('a 2 MB body is refused for claude but accepted for hermes (conversation_history), up to 8 MB', async () => {
    const seen: string[] = []
    await start(async (c: any) => { seen.push(c.agent); return null })
    const big = (n: number) => Buffer.from(JSON.stringify({ x: 'a'.repeat(n) }))
    const c = await post({ headers: H('claude', '5'), body: big(2_000_000) }).catch((e: NodeJS.ErrnoException) => ({ status: -1, body: e.code ?? '' }))
    expect(c.status === -1 || c.status === 413).toBe(true)
    const h = await post({ headers: H('hermes', '5'), body: big(2_000_000) })
    expect(h.status).toBe(200)
    expect(seen).toEqual(['hermes'])
    const over = await post({ headers: H('hermes', '5'), body: Buffer.alloc(MAX_HERMES_BODY_BYTES + 10, 97) }).catch((e: NodeJS.ErrnoException) => ({ status: -1, body: e.code ?? '' }))
    expect(over.status === -1 || over.status === 413).toBe(true)
  })

  it('GET /hook and POST /other -> 404', async () => {
    await start(async () => null)
    expect((await post({ method: 'GET' })).status).toBe(404)
    expect((await post({ path: '/other' })).status).toBe(404)
  })

  it('starts over a stale socket', async () => {
    // a process that dies without cleanup leaves its socket file behind
    const child = spawn(process.execPath, [
      '-e',
      `require('net').createServer().listen(${JSON.stringify(sock)}, () => console.log('up'))`,
    ])
    await new Promise<void>((resolve) => child.stdout.once('data', () => resolve()))
    child.kill('SIGKILL')
    await new Promise((r) => child.once('exit', r))
    expect(fs.existsSync(sock)).toBe(true)
    await start(async () => ({ ok: 1 }))
    expect((await post({ headers: H('claude', '5') })).body).toBe('{"ok":1}')
  })

  it('starts over a plain file', async () => {
    fs.writeFileSync(sock, 'junk')
    await start(async () => ({ ok: 1 }))
    expect((await post({ headers: H('claude', '5') })).body).toBe('{"ok":1}')
  })

  it('a second start on a live path rejects AgentNotchBusy', async () => {
    await start(async () => null)
    await expect(startHookServer(sock, async () => null)).rejects.toBeInstanceOf(AgentNotchBusy)
    // the first server is unharmed
    expect((await post({ headers: H('claude', '5') })).status).toBe(200)
  })

  it('socket mode is 0600 and parent dir is created 0700', async () => {
    const nested = path.join(dir, 'sub', 'h.sock')
    await start(async () => null, nested)
    expect(fs.statSync(nested).mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.dirname(nested)).mode & 0o777).toBe(0o700)
  })

  it('too-long socket path fails with a clear error', async () => {
    const long = path.join(dir, 'x'.repeat(100), 'h.sock')
    await expect(startHookServer(long, async () => null)).rejects.toThrow(/path.*length|length.*path/i)
    await expect(startHookServer(long, async () => null)).rejects.not.toBeInstanceOf(AgentNotchBusy)
  })

  it('close() removes the socket', async () => {
    const s = await startHookServer(sock, async () => null)
    await s.close()
    expect(fs.existsSync(sock)).toBe(false)
  })
})
