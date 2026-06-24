export interface ToolParameter {
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  description: string;
  required?: boolean;
  enum?: string[];
  properties?: Record<string, ToolParameter>;
  items?: ToolParameter;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, ToolParameter>;
  permissionTier: PermissionTier;
}

export enum PermissionTier {
  Safe = 'safe',
  Approval = 'approval',
  Sensitive = 'sensitive',
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolResult {
  id: string;
  name: string;
  success: boolean;
  result?: unknown;
  error?: string;
}

export interface ToolExecutionContext {
  sessionId: string;
  userId?: string;
  metadata?: Record<string, unknown>;
}