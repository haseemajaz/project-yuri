import type { ToolResult } from '@yuri/shared-types';
import { toolRegistry } from './registry';

export class ToolExecutor {
  async execute(toolName: string, args: Record<string, unknown>, sessionId: string): Promise<ToolResult> {
    const tool = toolRegistry.get(toolName);
    if (!tool) {
      return {
        id: crypto.randomUUID(),
        name: toolName,
        success: false,
        error: `Tool not found: ${toolName}`,
      };
    }

    try {
      const result = await tool.handler(args, { sessionId });
      return result;
    } catch (error) {
      return {
        id: crypto.randomUUID(),
        name: toolName,
        success: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}