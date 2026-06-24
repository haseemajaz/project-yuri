import { PermissionTier } from '@yuri/shared-types';

export interface MacOSTool {
  name: string;
  description: string;
  parameters: Record<string, {
    type: string;
    description: string;
  }>;
  execute(args: Record<string, unknown>): Promise<unknown>;
  permissionTier: PermissionTier;
}
