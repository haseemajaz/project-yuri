import type {
  MCPServerConfig,
  MCPServerStatus,
  MCPTool,
  MCPToolResult,
  JSONRPCRequest,
  JSONRPCResponse,
  JSONRPCNotification,
  MCPInitializeResult,
} from './types';
import type { Transport } from './transport';
import { createTransport } from './transport';

export class MCPClient {
  private config: MCPServerConfig;
  private transport: Transport;
  private requestId = 1;
  private pendingRequests = new Map<number | string, { resolve: (value: unknown) => void; reject: (reason: Error) => void }>();
  private _tools: MCPTool[] = [];
  private _status: MCPServerStatus['status'] = 'disconnected';
  private toolListChangedCallback: (() => void) | null = null;
  private statusChangedCallback: ((status: MCPServerStatus['status']) => void) | null = null;

  constructor(config: MCPServerConfig) {
    this.config = config;
    this.transport = createTransport(config);
    this.setupTransportHandlers();
  }

  private setupTransportHandlers(): void {
    this.transport.onMessage((message: JSONRPCResponse | JSONRPCNotification) => {
      if ('id' in message && ('result' in message || 'error' in message)) {
        const response = message as JSONRPCResponse;
        const pending = this.pendingRequests.get(response.id);
        if (pending) {
          this.pendingRequests.delete(response.id);
          if (response.error) {
            pending.reject(new Error(response.error.message));
          } else {
            pending.resolve(response.result);
          }
        }
      }
    });

    this.transport.onError((error: Error) => {
      console.error(`[MCP:${this.config.name}] Transport error:`, error.message);
      this.setStatus('error');
    });

    this.transport.onClose(() => {
      // Nothing will answer now: fail what is waiting instead of letting it run out its timeout.
      for (const pending of this.pendingRequests.values()) {
        pending.reject(new Error('MCP server exited before it answered'));
      }
      this.pendingRequests.clear();
      this.setStatus('disconnected');
    });
  }

  private setStatus(status: MCPServerStatus['status']): void {
    this._status = status;
    this.statusChangedCallback?.(status);
  }

  private async request<T>(method: string, params?: unknown): Promise<T> {
    const id = ++this.requestId;
    const request: JSONRPCRequest = {
      jsonrpc: '2.0',
      id,
      method,
      params,
    };

    // Use longer timeout for initialize (npx may need to download package)
    const timeout = method === 'initialize' ? (this.config.initializeTimeoutMs ?? 120000) : 30000;

    return new Promise<T>((resolve, reject) => {
      this.pendingRequests.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.transport.send(request).catch(reject);

      setTimeout(() => {
        const pending = this.pendingRequests.get(id);
        if (pending) {
          this.pendingRequests.delete(id);
          reject(new Error(`MCP request timed out: ${method}`));
        }
      }, timeout);
    });
  }

  async connect(): Promise<void> {
    this.setStatus('connecting');

    try {
      await this.transport.connect();

      const result = await this.request<MCPInitializeResult>('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {
          tools: {},
        },
        clientInfo: {
          name: 'yuri',
          version: '1.0.0',
        },
      });

      if (!result.protocolVersion) {
        throw new Error('MCP server did not return a protocol version');
      }

      this.transport.send({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      } as JSONRPCNotification);

      await this.refreshTools();
      this.setStatus('connected');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.setStatus('error');
      throw new Error(`Failed to connect to MCP server '${this.config.name}': ${message}`);
    }
  }

  async refreshTools(): Promise<MCPTool[]> {
    const result = await this.request<{ tools: MCPTool[] }>('tools/list');
    this._tools = result.tools || [];
    this.toolListChangedCallback?.();
    return this._tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<MCPToolResult> {
    const result = await this.request<MCPToolResult>('tools/call', {
      name,
      arguments: args,
    });

    return result;
  }

  getStatus(): MCPServerStatus {
    return {
      name: this.config.name,
      transport: this.config.transport,
      status: this._status,
      tools: this._tools,
    };
  }

  getTools(): MCPTool[] {
    return this._tools;
  }

  /**
   * Replaces the HTTP headers (e.g. a refreshed Authorization). Mutates the shared
   * config object, which the transport reads on every POST/GET, so the next request
   * uses them without reconnecting.
   */
  setHeaders(headers: Record<string, string>): void {
    this.config.headers = { ...headers };
  }

  getConfig(): MCPServerConfig {
    return this.config;
  }

  onToolListChanged(callback: () => void): void {
    this.toolListChangedCallback = callback;
  }

  onStatusChanged(callback: (status: MCPServerStatus['status']) => void): void {
    this.statusChangedCallback = callback;
  }

  async disconnect(): Promise<void> {
    for (const pending of this.pendingRequests.values()) {
      pending.reject(new Error('MCP client disconnected'));
    }
    this.pendingRequests.clear();
    await this.transport.disconnect();
    this.setStatus('disconnected');
  }
}
