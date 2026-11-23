// apps/daemon/src/brain/codex/client.ts
//
// WebSocket client for Codex exec-server. Handles JSON-RPC requests and notifications.
// Mirrors opencode-client.ts pattern.

import WebSocket from 'ws';
import type { CodexRunHandle, RunCodexOptions } from './run';

// Re-export types from the protocol
export interface ThreadStartParams {
  model?: string | null;
  modelProvider?: string | null;
  serviceTier?: string | null;
  cwd?: string | null;
  approvalPolicy?: AskForApproval | null;
  approvalsReviewer?: ApprovalsReviewer | null;
  sandbox?: SandboxMode | null;
  config?: Record<string, unknown> | null;
  serviceName?: string | null;
  baseInstructions?: string | null;
  developerInstructions?: string | null;
  personality?: Personality | null;
  ephemeral?: boolean | null;
  sessionStartSource?: ThreadStartSource | null;
  threadSource?: ThreadSource | null;
}

export interface TurnStartParams {
  threadId: string;
  disabledPluginIds?: string[] | null;
  clientUserMessageId?: string | null;
  input: UserInput[];
  turnTrigger?: string | null;
  parentTurnId?: string | null;
  rootTurnId?: string | null;
  toolOutput?: TurnToolOutput | null;
  cwd?: string | null;
  approvalPolicy?: AskForApproval | null;
  approvalsReviewer?: ApprovalsReviewer | null;
  sandboxPolicy?: SandboxPolicy | null;
  model?: string | null;
  serviceTier?: string | null;
  serviceTierForTurn?: string | null;
  effort?: ReasoningEffort | null;
  summary?: ReasoningSummary | null;
  personality?: Personality | null;
  outputSchema?: unknown | null;
}

export interface ThreadStartedNotification {
  threadId: string;
  status: string;
}

export interface ItemStartedNotification {
  item: ThreadItem;
  threadId: string;
  turnId: string;
  startedAtMs: number;
}

export interface ItemCompletedNotification {
  item: ThreadItem;
  threadId: string;
  turnId: string;
  contentTokenCount?: number | null;
  completedAtMs: number;
}

export interface TurnStartedNotification {
  threadId: string;
  turnId: string;
}

export interface TurnCompletedNotification {
  threadId: string;
  turnId: string;
}

export interface ErrorNotification {
  message: string;
  code?: number;
}

export type AskForApproval = "untrusted" | "on-request" | { granular: { sandbox_approval: boolean; rules: boolean; skill_approval: boolean; request_permissions: boolean; mcp_elicitations: boolean } } | "never";
export type ApprovalsReviewer = "user" | "auto_review" | "guardian_subagent";
export type SandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export type UserInput = 
  | { type: "text"; text: string; text_elements: TextElement[] }
  | { type: "image"; detail?: ImageDetail; url: string }
  | { type: "image"; detail?: ImageDetail; fileId: string }
  | { type: "localImage"; detail?: ImageDetail; path: string }
  | { type: "audio"; url: string }
  | { type: "audio"; fileId: string }
  | { type: "localAudio"; path: string }
  | { type: "skill"; name: string; path: string }
  | { type: "mention"; name: string; path: string };

export interface TextElement { type: string; start: number; end: number; }
export interface ImageDetail { url?: string; file_id?: string; path?: string; }
export type ReasoningEffort = "default" | "low" | "medium" | "high" | "xhigh" | "max";
export type ReasoningSummary = "auto" | "concise" | "detailed";
export type ThreadStartSource = "user" | "agent" | "system";
export type ThreadSource = "user" | "agent" | "system";
export type Personality = "friendly" | "pragmatic" | "minimal";
export type SandboxPolicy = "read-only" | "workspace-write" | "danger-full-access";
export type TurnToolOutput = { callId: string; output: unknown };

export interface ThreadItem {
  startedAtMs?: number | null;
  completedAtMs?: number | null;
  type: string;
  id: string;
  [key: string]: unknown;
}

// Client implementation
export interface CodexClientDeps {
  url: string;
  token: string;
  log: (msg: string) => void;
  onNotification: (notification: ServerNotification) => void;
  onClose: () => void;
  onError: (err: Error) => void;
}

export interface CodexClient {
  connect(): Promise<void>;
  disconnect(): void;
  isConnected(): boolean;
  
  // Requests
  initialize(params: InitializeParams): Promise<InitializeResponse>;
  threadStart(params: ThreadStartParams): Promise<{ threadId: string }>;
  threadResume(params: { threadId: string }): Promise<{ threadId: string }>;
  threadList(params: { limit?: number; offset?: number }): Promise<{ threads: ThreadSummary[] }>;
  threadRead(params: { threadId: string }): Promise<ThreadDetail>;
  turnStart(params: TurnStartParams): Promise<{ turnId: string }>;
  turnInterrupt(params: { threadId: string; turnId: string }): Promise<void>;
  
  // File operations
  fsReadFile(params: { path: string }): Promise<{ content: string }>;
  fsWriteFile(params: { path: string; content: string }): Promise<void>;
  fsListDir(params: { path: string }): Promise<{ entries: Array<{ name: string; type: string }> }>;
  
  // Shell commands
  shellExec(params: { command: string; cwd?: string }): Promise<{ processId: string }>;
  shellWrite(params: { processId: string; data: string }): Promise<void>;
  shellTerminate(params: { processId: string }): Promise<void>;
  
  // MCP
  mcpListServers(): Promise<{ servers: McpServerInfo[] }>;
  mcpCallTool(params: { server: string; tool: string; arguments: unknown }): Promise<unknown>;
  
  // Generic request method for other calls
  request(method: string, params?: unknown): Promise<unknown>;
}

export interface InitializeParams {
  clientInfo: { name: string; version: string };
  capabilities: { protocolVersion: string };
}

export interface InitializeResponse {
  serverInfo: { name: string; version: string };
  capabilities: Record<string, unknown>;
}

export interface ThreadSummary {
  id: string;
  name: string;
  status: string;
  updatedAtMs: number;
  cwd: string;
  model: string;
}

export interface ThreadDetail {
  id: string;
  name: string;
  status: string;
  cwd: string;
  model: string;
  items: ThreadItem[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface McpServerInfo {
  name: string;
  status: string;
  environmentId?: string;
}

export type ServerNotification = 
  | { method: "error"; params: ErrorNotification }
  | { method: "thread/started"; params: ThreadStartedNotification }
  | { method: "thread/status/changed"; params: { threadId: string; status: string } }
  | { method: "thread/closed"; params: { threadId: string } }
  | { method: "turn/started"; params: TurnStartedNotification }
  | { method: "turn/completed"; params: TurnCompletedNotification }
  | { method: "item/started"; params: ItemStartedNotification }
  | { method: "item/completed"; params: ItemCompletedNotification }
  | { method: "hook/started"; params: { threadId: string; turnId: string; hookId: string } }
  | { method: "hook/completed"; params: { threadId: string; turnId: string; hookId: string; result: unknown } }
  | { method: "mcp/tool/progress"; params: { threadId: string; turnId: string; server: string; tool: string; progress: unknown } }
  | { method: "mcp/tool/completed"; params: { threadId: string; turnId: string; server: string; tool: string; result: unknown } }
  | { method: "rawResponse/item/completed"; params: { threadId: string; turnId: string; item: unknown } };

// Simple JSON-RPC request/response
interface RequestEnvelope {
  method: string;
  id: string;
  params?: unknown;
}

interface ResponseEnvelope {
  id: string;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function generateId(): string {
  return Math.random().toString(36).substring(2, 15) + Date.now().toString(36);
}

export function createCodexClient(deps: CodexClientDeps): CodexClient {
  let ws: WebSocket | null = null;
  let connected = false;
  const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  function handleMessage(data: string): void {
    try {
      const msg = JSON.parse(data);
      
      // Check if it's a response to a request
      if (msg.id && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id)!;
        pending.delete(msg.id);
        if (msg.error) {
          reject(new Error(msg.error.message));
        } else {
          resolve(msg.result);
        }
        return;
      }
      
      // Otherwise it's a notification
      deps.onNotification(msg as ServerNotification);
    } catch (e) {
      deps.log(`[YURI:codex] Failed to parse message: ${e}`);
    }
  }

  return {
    async connect() {
      return new Promise<void>((resolve, reject) => {
        try {
          ws = new WebSocket(deps.url, {
            headers: {
              'Authorization': `Bearer ${deps.token}`
            }
          });
          
          ws.on('open', () => {
            connected = true;
            deps.log('[YURI:codex] Client connected');
            resolve();
          });
          
          ws.on('message', (data) => handleMessage(data.toString()));
          
          ws.on('close', () => {
            connected = false;
            deps.log('[YURI:codex] Client disconnected');
            deps.onClose();
          });
          
          ws.on('error', (err) => {
            deps.log(`[YURI:codex] Client error: ${err.message}`);
            deps.onError(err);
          });
        } catch (e) {
          reject(e);
        }
      });
    },
    
    disconnect() {
      if (ws) {
        ws.close();
        ws = null;
      }
      connected = false;
    },
    
    isConnected() {
      return connected && ws?.readyState === WebSocket.OPEN;
    },
    
    async initialize(params: InitializeParams) {
      return this.request('initialize', params) as Promise<InitializeResponse>;
    },
    
    async threadStart(params: ThreadStartParams) {
      return this.request('thread/start', params) as Promise<{ threadId: string }>;
    },
    
    async threadResume(params: { threadId: string }) {
      return this.request('thread/resume', params) as Promise<{ threadId: string }>;
    },
    
    async threadList(params: { limit?: number; offset?: number }) {
      return this.request('thread/list', params) as Promise<{ threads: ThreadSummary[] }>;
    },
    
    async threadRead(params: { threadId: string }) {
      return this.request('thread/read', params) as Promise<ThreadDetail>;
    },
    
    async turnStart(params: TurnStartParams) {
      return this.request('turn/start', params) as Promise<{ turnId: string }>;
    },
    
    async turnInterrupt(params: { threadId: string; turnId: string }) {
      return this.request('turn/interrupt', params) as Promise<void>;
    },
    
    async fsReadFile(params: { path: string }) {
      return this.request('fs/readFile', params) as Promise<{ content: string }>;
    },
    
    async fsWriteFile(params: { path: string; content: string }) {
      return this.request('fs/writeFile', params) as Promise<void>;
    },
    
    async fsListDir(params: { path: string }) {
      return this.request('fs/listDir', params) as Promise<{ entries: Array<{ name: string; type: string }> }>;
    },
    
    async shellExec(params: { command: string; cwd?: string }) {
      return this.request('shell/exec', params) as Promise<{ processId: string }>;
    },
    
    async shellWrite(params: { processId: string; data: string }) {
      return this.request('shell/write', params) as Promise<void>;
    },
    
    async shellTerminate(params: { processId: string }) {
      return this.request('shell/terminate', params) as Promise<void>;
    },
    
    async mcpListServers() {
      return this.request('mcp/listServers') as Promise<{ servers: McpServerInfo[] }>;
    },
    
    async mcpCallTool(params: { server: string; tool: string; arguments: unknown }) {
      return this.request('mcp/callTool', params) as Promise<unknown>;
    },
    
    async request(method: string, params?: unknown): Promise<unknown> {
      if (!this.isConnected()) {
        throw new Error('Not connected to Codex exec-server');
      }
      
      const id = generateId();
      const envelope: RequestEnvelope = { method, id, params };
      
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        
        ws!.send(JSON.stringify(envelope));
        
        // Timeout after 30 seconds
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            reject(new Error(`Request ${method} timed out`));
          }
        }, 30000);
      });
    }
  };
}