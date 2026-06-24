import { PermissionTier } from '@yuri/shared-types';
import type { ToolParameter, ToolCall, ToolResult, ToolExecutionContext } from '@yuri/shared-types';

export type { ToolParameter, ToolCall, ToolResult, ToolExecutionContext };
export { PermissionTier };

export interface RegisteredTool {
  name: string;
  description: string;
  parameters: Record<string, ToolParameter>;
  permissionTier: PermissionTier;
}

export interface ToolHandler {
  (args: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolResult>;
}