import type { ToolResult } from '@yuri/shared-types';
import { PermissionTier } from '@yuri/shared-types';
import type { ToolParameter } from './types';

export interface ToolRegistration {
  name: string;
  description: string;
  parameters: Record<string, ToolParameter>;
  permissionTier: PermissionTier;
  handler: (args: Record<string, unknown>, context: { sessionId: string }) => Promise<ToolResult>;
}

export class ToolRegistry {
  private tools = new Map<string, ToolRegistration>();

  register(tool: ToolRegistration): void {
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool already registered: ${tool.name}`);
    }
    this.tools.set(tool.name, tool);
  }

  get(name: string): ToolRegistration | undefined {
    return this.tools.get(name);
  }

  list(): ToolRegistration[] {
    return Array.from(this.tools.values());
  }

  getByPermission(tier: PermissionTier): ToolRegistration[] {
    return this.list().filter((tool) => tool.permissionTier === tier);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  unregister(name: string): boolean {
    return this.tools.delete(name);
  }
}

export const toolRegistry = new ToolRegistry();