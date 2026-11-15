export interface JSONRPCRequest {
  jsonrpc: '2.0';
  id: number | string;
  method: string;
  params?: unknown;
}

export interface JSONRPCResponse {
  jsonrpc: '2.0';
  id: number | string;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface JSONRPCNotification {
  jsonrpc: '2.0';
  method: string;
  params?: unknown;
}

export type JSONRPCMessage = JSONRPCRequest | JSONRPCResponse | JSONRPCNotification;

export interface MCPTool {
  name: string;
  description?: string;
  inputSchema: {
    type: 'object';
    properties?: Record<string, unknown>;
    required?: string[];
  };
  /** Behaviour hints a server may attach (MCP spec); absent on many servers. */
  annotations?: {
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    title?: string;
  };
}

export interface MCPToolResultContent {
  type: 'text' | 'image' | 'resource';
  text?: string;
  data?: string;
  mimeType?: string;
  uri?: string;
}

export interface MCPToolResult {
  content: MCPToolResultContent[];
  isError?: boolean;
}

export interface MCPInitializeParams {
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  clientInfo: {
    name: string;
    version: string;
  };
}

export interface MCPInitializeResult {
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  serverInfo: {
    name: string;
    version: string;
  };
}

export type MCPTransportType = 'stdio' | 'sse' | 'http';

export interface MCPServerConfig {
  name: string;
  transport: MCPTransportType;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  /**
   * stdio only: start from the daemon's own environment (default true). When false the
   * server gets ONLY `env` — for servers that must not see the daemon's secrets.
   */
  inheritEnv?: boolean;
  /** stdio only: working directory of the spawned server (default: the daemon's). */
  cwd?: string;
  /**
   * How long `initialize` may take (default 120 s). A launcher that fetches its packages
   * first (`uvx`, `npx`) can need far longer on a slow link.
   */
  initializeTimeoutMs?: number;
  /** Extra HTTP headers for remote transports (e.g. { Authorization: 'Bearer …' }). */
  headers?: Record<string, string>;
  permissionTier?: string;
  autoStart?: boolean;
}

export interface MCPServerStatus {
  name: string;
  transport: MCPTransportType;
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  tools: MCPTool[];
  error?: string;
}
