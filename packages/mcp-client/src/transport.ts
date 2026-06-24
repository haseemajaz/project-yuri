import type { JSONRPCRequest, JSONRPCResponse, JSONRPCNotification, MCPServerConfig } from './types';

export interface Transport {
  connect(): Promise<void>;
  send(message: JSONRPCRequest | JSONRPCNotification): Promise<void>;
  onMessage(callback: (message: JSONRPCResponse | JSONRPCNotification) => void): void;
  onError(callback: (error: Error) => void): void;
  onClose(callback: () => void): void;
  disconnect(): Promise<void>;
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

    this.process = spawn(command, this.config.args || [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...this.config.env,
      },
    });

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
        headers: { Accept: 'text/event-stream' },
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
      this.postEndpoint = data;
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
      headers: { 'Content-Type': 'application/json' },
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

export function createTransport(config: MCPServerConfig): Transport {
  switch (config.transport) {
    case 'stdio':
      return new StdioTransport(config);
    case 'sse':
      return new SSETransport(config);
    default:
      throw new Error(`Unknown MCP transport: ${config.transport}`);
  }
}
