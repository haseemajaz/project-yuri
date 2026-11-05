// apps/e2e/harness/client.ts
//
// A WebSocket client for a test daemon: connects as the renderer does (allowed Origin + ?token=), records
// every message so a failing test can show what the daemon actually said, and waits on messages by type.

import WebSocket from 'ws'
import { randomUUID } from 'node:crypto'

export type Msg = { type: string; [k: string]: any }

export class DaemonClient {
  readonly received: Msg[] = []
  private waiters: Array<{ match: (m: Msg) => boolean; resolve: (m: Msg) => void }> = []

  private constructor(private readonly ws: WebSocket) {
    ws.on('message', (data) => {
      let m: Msg
      try { m = JSON.parse(data.toString()) } catch { return }
      this.received.push(m)
      this.waiters = this.waiters.filter((w) => {
        if (!w.match(m)) return true
        w.resolve(m)
        return false
      })
    })
  }

  static connect(port: number, token: string): Promise<DaemonClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://localhost:${port}/?token=${encodeURIComponent(token)}`, { origin: `http://localhost:${port}` })
      ws.once('open', () => resolve(new DaemonClient(ws)))
      ws.once('error', reject)
    })
  }

  send(m: Msg): void {
    this.ws.send(JSON.stringify(m))
  }

  /** Waits for a message of `type` matching `pred`, including one already received. */
  waitFor(type: string, pred: (m: Msg) => boolean = () => true, timeoutMs = 15_000): Promise<Msg> {
    const match = (m: Msg) => m.type === type && pred(m)
    const seen = this.received.find(match)
    if (seen) return Promise.resolve(seen)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const types = [...new Set(this.received.map((m) => m.type))].join(', ')
        reject(new Error(`No "${type}" matching in ${timeoutMs} ms. Types seen: ${types}`))
      }, timeoutMs)
      this.waiters.push({ match, resolve: (m) => { clearTimeout(timer); resolve(m) } })
    })
  }

  /** Waits for the next message (after this call) of `type` matching `pred`. */
  next(type: string, pred: (m: Msg) => boolean = () => true, timeoutMs = 15_000): Promise<Msg> {
    const from = this.received.length
    return this.waitFor(type, (m) => this.received.indexOf(m) >= from && pred(m), timeoutMs)
  }

  /** Sends with a fresh requestId and waits for the reply of `replyType` carrying it. */
  async request(m: Msg, replyType: string, timeoutMs = 15_000): Promise<Msg> {
    const requestId = randomUUID()
    const reply = this.next(replyType, (r) => r.requestId === requestId, timeoutMs)
    this.send({ ...m, requestId })
    return reply
  }

  /** Plays the part of Gemini choosing a tool (test mode only; e2e-mode.ts). */
  toolCall(name: string, args: Record<string, unknown>, timeoutMs = 30_000): Promise<Msg> {
    return this.request({ type: 'e2e_tool_call', name, args }, 'e2e_tool_result', timeoutMs)
  }

  close(): void {
    this.ws.close()
  }
}
