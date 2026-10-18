import type { SpawnOptions } from 'child_process';
import type { JSONRPCRequest, JSONRPCResponse, JSONRPCNotification, MCPServerConfig } from './types';

export interface Transport {
  connect(): Promise<void>;
  send(message: JSONRPCRequest | JSONRPCNotification): Promise<void>;
  onMessage(callback: (message: JSONRPCResponse | JSONRPCNotification) => void): void;
  onError(callback: (error: Error) => void): void;
  onClose(callback: () => void): void;
  disconnect(): Promise<void>;
}

/** The environment a stdio server is spawned with. */
export function stdioEnv(config: Pick<MCPServerConfig, 'env' | 'inheritEnv'>, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return config.inheritEnv === false ? { ...config.env } : { ...base, ...config.env };
}

/** Spawn options for a stdio server. */
export function stdioSpawnOptions(config: Pick<MCPServerConfig, 'env' | 'inheritEnv' | 'cwd'>): SpawnOptions {
  return {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: stdioEnv(config),
    ...(config.cwd ? { cwd: config.cwd } : {}),
  };
}

export class StdioTransport implements Transport {
  private process: import('child_process').ChildProcess | null = null;
  private messageCallback: ((message: JSONRPCResponse | JSONRPCNotification) => void) | null = null;
  private errorCallback: ((error: Error) => void) | null = null;
  private closeCallback: (() => void) | null = null;
  private buffer = '';
  private config: MCPServerConfig;

  constructor(config: MCPServerConfig) {
    this.config = config;
  }

  async connect(): Promise<void> {
    const { spawn } = await import('child_process');

    const command = this.config.command;
    if (!command) {
      throw new Error('MCP stdio transport requires a command');
    }

    this.process = spawn(command, this.config.args || [], stdioSpawnOptions(this.config));

    this.process.stdout?.on('data', (data: Buffer) => {
      this.buffer += data.toString();
      this.processBuffer();
    });

    this.process.stderr?.on('data', (data: Buffer) => {
      console.error(`[MCP:${this.config.name}:stderr]`, data.toString().trimEnd());
    });

    this.process.on('error', (err: Error) => {
      this.errorCallback?.(err);
    });

    this.process.on('close', (code: number | null, signal: NodeJS.Signals | null) => {
      console.log(`[MCP:${this.config.name}] Process exited with code ${code}, signal: ${signal}`);
      if (code !== 0 && code !== null) {
        this.errorCallback?.(new Error(`MCP server process exited with code ${code}${signal ? ` (signal: ${signal})` : ''}. Check server logs above for details.`));
      }
      this.closeCallback?.();
      this.process = null;
    });
  }

  private processBuffer(): void {
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      try {
        const message = JSON.parse(trimmed);
        if (message.jsonrpc === '2.0' && 'method' in message) {
          this.messageCallback?.(message as JSONRPCNotification);
        } else if (message.jsonrpc === '2.0' && ('result' in message || 'error' in message)) {
          this.messageCallback?.(message as JSONRPCResponse);
        }
      } catch {
        console.error(`[MCP:${this.config.name}] Failed to parse message:`, trimmed);
      }
    }
  }

  async send(message: JSONRPCRequest | JSONRPCNotification): Promise<void> {
    if (!this.process?.stdin) {
      throw new Error('Transport not connected');
    }

    const raw = JSON.stringify(message) + '\n';

    return new Promise((resolve, reject) => {
      const canContinue = this.process!.stdin!.write(raw, (err?: Error | null) => {
        if (err) reject(err);
      });
      if (!canContinue) {
        this.process!.stdin!.once('drain', resolve);
      } else {
        resolve();
      }
    });
  }

  onMessage(callback: (message: JSONRPCResponse | JSONRPCNotification) => void): void {
    this.messageCallback = callback;
  }

  onError(callback: (error: Error) => void): void {
    this.errorCallback = callback;
  }

  onClose(callback: () => void): void {
    this.closeCallback = callback;
  }

  async disconnect(): Promise<void> {
    if (this.process) {
      this.process.kill();
      this.process = null;
    }
  }
}

export class SSETransport implements Transport {
  private config: MCPServerConfig;
  private messageCallback: ((message: JSONRPCResponse | JSONRPCNotification) => void) | null = null;
  private errorCallback: ((error: Error) => void) | null = null;
  private closeCallback: (() => void) | null = null;
  private abortController: AbortController | null = null;
  private postEndpoint: string | null = null;

  constructor(config: MCPServerConfig) {
    this.config = config;
  }

  async connect(): Promise<void> {
    const url = this.config.url;
    if (!url) {
      throw new Error('MCP SSE transport requires a URL');
    }

    this.abortController = new AbortController();

    try {
      const response = await fetch(url, {
        signal: this.abortController.signal,
        headers: { Accept: 'text/event-stream', ...(this.config.headers || {}) },
      });

      if (!response.ok) {
        throw new Error(`SSE connection failed: ${response.status} ${response.statusText}`);
      }

      const reader = response.body?.getReader();
      if (!reader) {
        throw new Error('SSE response body is not readable');
      }

      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = '';
      let currentData = '';

      const processSSEStream = async () => {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            buffer = lines.pop() || '';

            for (const line of lines) {
              if (line.startsWith('event: ')) {
                currentEvent = line.slice(7).trim();
              } else if (line.startsWith('data: ')) {
                currentData = line.slice(6);
              } else if (line === '') {
                if (currentData) {
                  this.handleSSEEvent(currentEvent, currentData);
                }
                currentEvent = '';
                currentData = '';
              }
            }
          }
        } catch (err: unknown) {
          if ((err as Error)?.name !== 'AbortError') {
            this.errorCallback?.(err as Error);
          }
        } finally {
          this.closeCallback?.();
        }
      };

      processSSEStream();
    } catch (err: unknown) {
      if ((err as Error)?.name !== 'AbortError') {
        throw err;
      }
    }
  }

  private handleSSEEvent(event: string, data: string): void {
    if (event === 'endpoint') {
      // Servers often send a relative endpoint (e.g. "/messages?sessionId=…").
      // Node's fetch needs an absolute URL, so resolve it against the SSE base URL.
      try {
        this.postEndpoint = new URL(data, this.config.url).toString();
      } catch {
        this.postEndpoint = data;
      }
      return;
    }

    try {
      const message = JSON.parse(data);
      if (message.jsonrpc === '2.0') {
        this.messageCallback?.(message);
      }
    } catch {
      console.error(`[MCP:${this.config.name}] Failed to parse SSE message:`, data);
    }
  }

  async send(message: JSONRPCRequest | JSONRPCNotification): Promise<void> {
    const endpoint = this.postEndpoint;
    if (!endpoint) {
      throw new Error('SSE transport not connected (no endpoint received)');
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(this.config.headers || {}) },
      body: JSON.stringify(message),
    });

    if (!response.ok) {
      throw new Error(`POST to ${endpoint} failed: ${response.status}`);
    }
  }

  onMessage(callback: (message: JSONRPCResponse | JSONRPCNotification) => void): void {
    this.messageCallback = callback;
  }

  onError(callback: (error: Error) => void): void {
    this.errorCallback = callback;
  }

  onClose(callback: () => void): void {
    this.closeCallback = callback;
  }

  async disconnect(): Promise<void> {
    this.abortController?.abort();
    this.abortController = null;
  }
}

/**
 * Streamable HTTP transport (MCP 2025-03-26). The client POSTs each JSON-RPC
 * message to a single endpoint; the server replies either with a single JSON
 * object/array (Content-Type: application/json) or an SSE stream
 * (text/event-stream) carrying one or more messages. A session id returned on
 * `initialize` (Mcp-Session-Id header) is echoed on subsequent requests.
 *
 * Custom HTTP headers (e.g. Authorization) come from `config.headers`, which is
 * what enables bearer-token-protected remote servers.
 */
export class StreamableHTTPTransport implements Transport {
  private config: MCPServerConfig;
  private messageCallback: ((message: JSONRPCResponse | JSONRPCNotification) => void) | null = null;
  private errorCallback: ((error: Error) => void) | null = null;
  private closeCallback: (() => void) | null = null;
  private sessionId: string | null = null;
  private abortController = new AbortController();

  constructor(config: MCPServerConfig) {
    this.config = config;
  }

  async connect(): Promise<void> {
    if (!this.config.url) {
      throw new Error('MCP http transport requires a URL');
    }
    // Streamable HTTP is request-driven — no persistent connection to open here.
    // Responses (incl. SSE streams) are read inline per POST in send().
  }

  private buildHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {}),
      ...(this.config.headers || {}),
    };
  }

  async send(message: JSONRPCRequest | JSONRPCNotification): Promise<void> {
    const url = this.config.url;
    if (!url) throw new Error('MCP http transport not connected (no URL)');

    const response = await fetch(url, {
      method: 'POST',
      headers: this.buildHeaders(),
      body: JSON.stringify(message),
      signal: this.abortController.signal,
    });

    // Capture/refresh the session id (servers issue it on initialize).
    const sid = response.headers.get('mcp-session-id');
    if (sid) this.sessionId = sid;

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(
        `MCP HTTP ${response.status} ${response.statusText} from ${url}${body ? `: ${body.slice(0, 200)}` : ''}`,
      );
    }

    // Notifications / acknowledgements carry no body.
    if (response.status === 204 || response.status === 202 || !response.body) return;

    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('text/event-stream')) {
      await this.readSSE(response);
    } else {
      const text = await response.text();
      if (text.trim()) {
        try {
          this.dispatch(JSON.parse(text));
        } catch {
          console.error(`[MCP:${this.config.name}] Failed to parse HTTP response:`, text.slice(0, 200));
        }
      }
    }
  }

  /** Reads an SSE response body to completion, dispatching each `data:` payload. */
  private async readSSE(response: Response): Promise<void> {
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let dataLines: string[] = [];

    const flush = () => {
      if (dataLines.length === 0) return;
      const data = dataLines.join('\n');
      dataLines = [];
      try {
        this.dispatch(JSON.parse(data));
      } catch {
        console.error(`[MCP:${this.config.name}] Failed to parse SSE data:`, data.slice(0, 200));
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';
        for (const raw of lines) {
          const line = raw.replace(/\r$/, '');
          if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).replace(/^ /, ''));
          } else if (line === '') {
            flush();
          }
          // event:/id:/retry: lines are ignored — we only need the JSON-RPC payloads.
        }
      }
      flush();
    } catch (err: unknown) {
      if ((err as Error)?.name !== 'AbortError') {
        this.errorCallback?.(err as Error);
      }
    }
  }

  /** Routes a parsed message (single or batch) to the client's message handler. */
  private dispatch(json: unknown): void {
    const messages = Array.isArray(json) ? json : [json];
    for (const m of messages) {
      if (m && typeof m === 'object' && (m as { jsonrpc?: string }).jsonrpc === '2.0') {
        this.messageCallback?.(m as JSONRPCResponse | JSONRPCNotification);
      }
    }
  }

  onMessage(callback: (message: JSONRPCResponse | JSONRPCNotification) => void): void {
    this.messageCallback = callback;
  }

  onError(callback: (error: Error) => void): void {
    this.errorCallback = callback;
  }

  onClose(callback: () => void): void {
    this.closeCallback = callback;
  }

  async disconnect(): Promise<void> {
    this.abortController.abort();
    this.closeCallback?.();
  }
}

export function createTransport(config: MCPServerConfig): Transport {
  switch (config.transport) {
    case 'stdio':
      return new StdioTransport(config);
    case 'sse':
      return new SSETransport(config);
    case 'http':
      return new StreamableHTTPTransport(config);
    default:
      throw new Error(`Unknown MCP transport: ${config.transport}`);
  }
}
