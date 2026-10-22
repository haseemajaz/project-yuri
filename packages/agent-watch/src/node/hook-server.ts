// Unix-socket HTTP server the agents' hook bridges POST to. A request is held while the handler
// decides; whoever answers first wins (the handler, the hold expiring, or the client leaving).
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'

export interface HookCall {
  agent: 'claude' | 'antigravity' | 'opencode' | 'hermes'
  wait: number
  term?: string
  body: unknown
}
/** Return a JSON value to print, or null for "print nothing" (the agent asks in its terminal). */
export type HookHandler = (call: HookCall, signal: AbortSignal) => Promise<unknown | null>
export interface HookServer {
  readonly path: string
  close(): Promise<void>
}
export class AgentNotchBusy extends Error {}

export const MAX_BODY_BYTES = 1_000_000
/** Hermes's pre_llm_call / post_llm_call carry the whole conversation_history, so its cap is larger. */
export const MAX_HERMES_BODY_BYTES = 8_000_000
/** sockaddr_un.sun_path is 104 bytes on macOS (incl. the NUL). */
const MAX_SOCKET_PATH_BYTES = 103
const MIN_WAIT_S = 1
const DEFAULT_WAIT_S = 30
/** OpenCode is not bridged, so it may hold longer; bridged agents are capped by the bridge (310 s). */
const MAX_WAIT_S: Record<HookCall['agent'], number> = { claude: 310, antigravity: 310, opencode: 600, hermes: 310 }
const AGENTS = new Set<string>(Object.keys(MAX_WAIT_S))

function clampWait(raw: string | undefined, agent: HookCall['agent']): number {
  const n = raw === undefined ? DEFAULT_WAIT_S : Number(raw)
  const v = Number.isFinite(n) ? n : DEFAULT_WAIT_S
  return Math.min(MAX_WAIT_S[agent], Math.max(MIN_WAIT_S, v))
}

function header(req: http.IncomingMessage, name: string): string | undefined {
  const v = req.headers[name]
  return Array.isArray(v) ? v[0] : v
}

function empty(res: http.ServerResponse) {
  if (res.headersSent || res.writableEnded) return
  res.writeHead(200, { 'Content-Length': 0 })
  res.end()
}

/** Only these connect errors prove nobody is listening; anything else (EAGAIN, EACCES, ...) may be a live owner. */
export function isStaleConnectError(code: string | undefined): boolean {
  return code === 'ECONNREFUSED' || code === 'ENOENT' || code === 'ENOTSOCK'
}

async function isLive(p: string): Promise<boolean> {
  return new Promise((resolve) => {
    const c = net.connect(p)
    c.once('connect', () => {
      c.destroy()
      resolve(true)
    })
    c.once('error', (e: NodeJS.ErrnoException) => resolve(!isStaleConnectError(e.code)))
  })
}

export async function startHookServer(socketPath: string, handler: HookHandler): Promise<HookServer> {
  const len = Buffer.byteLength(socketPath)
  if (len > MAX_SOCKET_PATH_BYTES) {
    throw new Error(
      `hook socket path is too long (path length ${len} bytes, max ${MAX_SOCKET_PATH_BYTES}): ${socketPath}`,
    )
  }
  fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 })
  if (fs.existsSync(socketPath)) {
    if (await isLive(socketPath)) throw new AgentNotchBusy(`another process is listening on ${socketPath}`)
    fs.unlinkSync(socketPath) // stale socket file, or a plain file in the way
  }

  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/hook') {
      res.writeHead(404, { 'Content-Length': 0 })
      res.end()
      req.resume()
      return
    }
    const chunks: Buffer[] = []
    let size = 0
    let tooBig = false
    const cap = header(req, 'x-agent') === 'hermes' ? MAX_HERMES_BODY_BYTES : MAX_BODY_BYTES
    req.on('data', (c: Buffer) => {
      if (tooBig) return
      size += c.length
      if (size > cap) {
        tooBig = true
        chunks.length = 0
        res.writeHead(413, { 'Content-Length': 0, Connection: 'close' })
        res.end()
        return
      }
      chunks.push(c)
    })
    req.on('error', () => {})
    req.on('end', () => {
      if (tooBig) return
      const agent = header(req, 'x-agent')
      if (!agent || !AGENTS.has(agent)) return empty(res)
      let body: unknown
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        return empty(res) // a broken payload must never block an agent
      }
      const kind = agent as HookCall['agent']
      const wait = clampWait(header(req, 'x-wait'), kind)
      const term = header(req, 'x-term')
      const call: HookCall = { agent: kind, wait, body, ...(term ? { term } : {}) }

      const ac = new AbortController()
      let done = false
      const finish = (value: unknown | null) => {
        if (done) return // first answer wins
        done = true
        clearTimeout(timer)
        if (value === null || value === undefined) return empty(res)
        const json = JSON.stringify(value)
        if (json === undefined) return empty(res)
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) })
        res.end(json)
      }
      const timer = setTimeout(() => {
        finish(null)
        ac.abort() // tells the handler its hold expired
      }, wait * 1000)
      res.on('close', () => {
        if (!done) {
          done = true
          clearTimeout(timer)
        }
        if (!res.writableFinished) ac.abort() // client went away
      })
      try {
        // Promise.resolve: a non-async handler may also throw or return a plain value.
        Promise.resolve(handler(call, ac.signal)).then(finish, () => finish(null))
      } catch {
        finish(null) // a throwing handler must never escape this listener (it would crash the daemon)
      }
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(socketPath, () => {
      server.off('error', reject)
      resolve()
    })
  })
  fs.chmodSync(socketPath, 0o600)

  return {
    path: socketPath,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        server.closeAllConnections()
        try {
          fs.unlinkSync(socketPath)
        } catch {
          /* already gone */
        }
      }),
  }
}
