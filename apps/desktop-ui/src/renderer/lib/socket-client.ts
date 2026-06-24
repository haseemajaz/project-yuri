import type { DaemonToUIMessage, UIToDaemonMessage } from '@yuri/shared-types'

export type MessageHandler = (message: DaemonToUIMessage) => void
export type BinaryHandler = (data: ArrayBuffer) => void
export type ConnectionHandler = () => void
export type ErrorHandler = (error: Event) => void

export interface SocketClientOptions {
  onMessage?: MessageHandler
  onBinary?: BinaryHandler
  onConnect?: ConnectionHandler
  onDisconnect?: ConnectionHandler
  onError?: ErrorHandler
  maxRetries?: number
  maxInterval?: number
}

const BINARY_PREFIX = 0x01

export class SocketClient {
  private ws: WebSocket | null = null
  private url: string
  private options: Required<SocketClientOptions>
  private retryCount = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private shouldReconnect = true

  constructor(url: string, options: SocketClientOptions = {}) {
    this.url = url
    this.options = {
      onMessage: () => {},
      onBinary: () => {},
      onConnect: () => {},
      onDisconnect: () => {},
      onError: () => {},
      maxRetries: 10,
      maxInterval: 30000,
      ...options,
    }
  }

  connect(): void {
    if (this.ws?.readyState === WebSocket.OPEN) return

    this.shouldReconnect = true

    try {
      this.ws = new WebSocket(this.url)
      this.ws.binaryType = 'arraybuffer'

      this.ws.onopen = () => {
        this.retryCount = 0
        this.options.onConnect()
      }

      this.ws.onmessage = (event: MessageEvent) => {
        if (event.data instanceof ArrayBuffer) {
          this.handleBinary(event.data)
        } else {
          this.handleJson(event.data as string)
        }
      }

      this.ws.onclose = () => {
        this.options.onDisconnect()
        this.scheduleReconnect()
      }

      this.ws.onerror = (event: Event) => {
        this.options.onError(event)
      }
    } catch (error) {
      console.error('[SocketClient] Connection failed:', error)
      this.scheduleReconnect()
    }
  }

  private handleBinary(data: ArrayBuffer): void {
    const view = new Uint8Array(data)
    if (view.length > 0 && view[0] === BINARY_PREFIX) {
      const audioData = data.slice(1)
      this.options.onBinary(audioData)
    }
  }

  private handleJson(data: string): void {
    try {
      const message = JSON.parse(data) as DaemonToUIMessage
      this.options.onMessage(message)
    } catch (error) {
      console.error('[SocketClient] Failed to parse message:', error)
    }
  }

  private scheduleReconnect(): void {
    if (!this.shouldReconnect) return
    if (this.retryCount >= this.options.maxRetries) return

    const interval = Math.min(
      1000 * Math.pow(2, this.retryCount),
      this.options.maxInterval
    )

    this.retryTimer = setTimeout(() => {
      this.retryCount++
      console.log(`[SocketClient] Reconnecting (attempt ${this.retryCount})...`)
      this.connect()
    }, interval)
  }

  send(message: UIToDaemonMessage): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return
    this.ws.send(JSON.stringify(message))
  }

  sendAudioChunk(audio: ArrayBuffer): void {
    this.sendBinary(audio)
  }

  sendBinary(data: ArrayBuffer): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return

    const prefix = new Uint8Array([BINARY_PREFIX])
    const payload = new Uint8Array(data)
    const frame = new Uint8Array(prefix.length + payload.length)
    frame.set(prefix, 0)
    frame.set(payload, prefix.length)

    this.ws.send(frame.buffer)
  }

  disconnect(): void {
    this.shouldReconnect = false
    if (this.retryTimer) {
      clearTimeout(this.retryTimer)
      this.retryTimer = null
    }
    if (this.ws) {
      this.ws.close(1000, 'Client disconnecting')
      this.ws = null
    }
  }

  get isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN
  }
}