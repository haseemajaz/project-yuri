import { ToolRegistry } from '@yuri/tool-system';
import type { ToolParameter, ToolRegistration } from '@yuri/tool-system';
import { PermissionTier } from '@yuri/shared-types';
import type { MCPServerEntry } from '@yuri/shared-types';
import { MCPClient } from '@yuri/mcp-client';
import type { MCPTool, MCPServerStatus } from '@yuri/mcp-client';
import { activityLog, describeError } from '../activity-log';
import { missingCommand } from '../system-path';

const MCP_TOOL_PREFIX = 'mcp_';

function sanitizeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
}

function toToolParam(schema: Record<string, unknown>): ToolParameter | undefined {
  if (!schema || typeof schema !== 'object') return undefined;
  const s = schema as Record<string, unknown>;
  const param: ToolParameter = {
    type: (s.type as ToolParameter['type']) || 'string',
    description: (s.description as string) || '',
    required: (s.required as boolean) || false,
  };
  if (s.enum) {
    param.enum = s.enum as string[];
  }
  if (s.type === 'object' && s.properties) {
    param.properties = Object.fromEntries(
      Object.entries(s.properties as Record<string, unknown>).map(([k, v]) => {
        const child = toToolParam(v as Record<string, unknown>);
        return [k, child || { type: 'string', description: '', required: false }];
      })
    );
  }
  if (s.type === 'array' && s.items) {
    const child = toToolParam(s.items as Record<string, unknown>);
    if (child) {
      param.items = child;
    }
  }
  return param;
}

function mcpToolToRegistration(serverName: string, serverTier: string | undefined, mcpTool: MCPTool): ToolRegistration {
  const prefixedName = `${MCP_TOOL_PREFIX}${sanitizeName(serverName)}_${mcpTool.name}`;
  const tier = (serverTier as PermissionTier) || PermissionTier.Approval;

  const properties = mcpTool.inputSchema?.properties || {};
  const required = mcpTool.inputSchema?.required || [];

  const parameters: Record<string, ToolParameter> = {};
  for (const [key, schema] of Object.entries(properties)) {
    const param = toToolParam(schema as Record<string, unknown>);
    if (param) {
      param.required = required.includes(key);
      parameters[key] = param;
    }
  }

  return {
    name: prefixedName,
    description: mcpTool.description || `MCP tool from ${serverName}`,
    parameters,
    permissionTier: tier,
    // Grouped per-server in the capability map ("Connected service" sections).
    category: `mcp:${serverName}`,
    handler: async () => ({
      id: crypto.randomUUID(),
      name: prefixedName,
      success: false,
      error: 'MCP tool handler not initialized',
    }),
  };
}

export class MCPServerManager {
  private clients = new Map<string, MCPClient>();
  private registry: ToolRegistry;
  private serverToolNames = new Map<string, string[]>();

  constructor(registry: ToolRegistry) {
    this.registry = registry;
  }

  async startAll(servers: MCPServerEntry[] | undefined): Promise<void> {
    if (!servers || servers.length === 0) {
      console.log('[MCP] No MCP servers configured');
      return;
    }

    // Validate configs - require name and transport
    const validServers = servers.filter((s) => {
      if (!s.name || !s.transport) {
        console.error('[MCP] Skipping invalid config (missing name or transport):', s);
        return false;
      }
      if (s.transport === 'stdio' && !s.command) {
        console.error('[MCP] Skipping stdio server without command:', s.name);
        return false;
      }
      if ((s.transport === 'sse' || s.transport === 'http') && !s.url) {
        console.error(`[MCP] Skipping ${s.transport} server without url:`, s.name);
        return false;
      }
      return true;
    });

    if (validServers.length === 0) {
      console.log('[MCP] No valid MCP servers to start');
      return;
    }

    const results = await Promise.allSettled(
      validServers
        .filter((s) => s.autoStart !== false)
        .map((config) => this.startServer(config))
    );

    for (const result of results) {
      if (result.status === 'rejected') {
        console.error('[MCP] Failed to start server:', result.reason);
      }
    }
  }

  async startServer(config: MCPServerEntry): Promise<void> {
    if (this.clients.has(config.name)) {
      throw new Error(`MCP server already running: ${config.name}`);
    }

    console.log(`[MCP] Starting server '${config.name}' (${config.transport})...`);
    if (config.transport === 'stdio') {
      console.log(`[MCP]   Command: ${config.command} ${config.args?.join(' ') || ''}`);
      if (config.env) console.log(`[MCP]   Env keys: ${Object.keys(config.env).join(', ')}`);
    } else {
      console.log(`[MCP]   URL: ${config.url}`);
      if (config.headers && Object.keys(config.headers).length > 0) {
        console.log(`[MCP]   Header keys: ${Object.keys(config.headers).join(', ')}`);
      }
    }

    if (config.transport === 'stdio' && config.command) {
      const missing = missingCommand(config.command);
      if (missing) throw new Error(`Can't start MCP server '${config.name}': ${missing}`);
    }

    const client = new MCPClient(config);

    this.clients.set(config.name, client);

    client.onToolListChanged(() => {
      this.registerServerTools(config.name, client);
    });

    client.onStatusChanged((status) => {
      if (status === 'connected') {
        this.registerServerTools(config.name, client);
      } else if (status === 'disconnected' || status === 'error') {
        this.unregisterServerTools(config.name);
      }
    });

    try {
      await client.connect();
      console.log(`[MCP] Server '${config.name}' connected successfully`);
    } catch (err: unknown) {
      console.error(`[MCP] Server '${config.name}' failed to connect:`, err);
      this.clients.delete(config.name);
      activityLog.record({
        kind: 'error',
        status: 'failed',
        title: `MCP '${config.name}' failed to connect`,
        detail: (err instanceof Error ? err.message : String(err)).slice(0, 240),
        debug: {
          error: describeError(err),
          // Env VALUES are left out on purpose — they are usually tokens.
          facts: {
            server: config.name,
            transport: String((config as any).transport ?? ''),
            command: [(config as any).command, ...(((config as any).args as string[]) ?? [])].filter(Boolean).join(' '),
            url: String((config as any).url ?? ''),
            'env keys': Object.keys(((config as any).env as Record<string, string>) ?? {}).join(', '),
          },
        },
      });
      throw err;
    }
  }

  private registerServerTools(serverName: string, client: MCPClient): void {
    this.unregisterServerTools(serverName);

    const config = client.getConfig();
    const tools = client.getTools();
    const registeredNames: string[] = [];

    for (const mcpTool of tools) {
      const registration = mcpToolToRegistration(serverName, config.permissionTier, mcpTool);

      registration.handler = async (args, context) => {
        try {
          const result = await client.callTool(mcpTool.name, args);
          const textParts = result.content
            .filter((c) => c.type === 'text' && c.text)
            .map((c) => c.text!);
          const imageParts = result.content
            .filter((c) => c.type === 'image' && c.data)
            .map((c) => `[Image: ${c.mimeType || 'unknown'}]`);

          const output = [...textParts, ...imageParts].join('\n');

          return {
            id: crypto.randomUUID(),
            name: registration.name,
            success: !result.isError,
            result: output,
          };
        } catch (err: unknown) {
          return {
            id: crypto.randomUUID(),
            name: registration.name,
            success: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      };

      try {
        this.registry.register(registration);
        registeredNames.push(registration.name);
      } catch (err) {
        console.error(`[MCP] Failed to register tool '${registration.name}':`, err);
      }
    }

    this.serverToolNames.set(serverName, registeredNames);
    console.log(`[MCP] Registered ${registeredNames.length} tools from server '${serverName}'`);
  }

  private unregisterServerTools(serverName: string): void {
    const names = this.serverToolNames.get(serverName);
    if (!names) return;

    for (const name of names) {
      this.registry.unregister(name);
    }

    this.serverToolNames.delete(serverName);
    console.log(`[MCP] Unregistered ${names.length} tools from server '${serverName}'`);
  }

  getStatus(serverName?: string): MCPServerStatus[] {
    if (serverName) {
      const client = this.clients.get(serverName);
      return client ? [client.getStatus()] : [];
    }

    return Array.from(this.clients.values()).map((c) => c.getStatus());
  }

  getClient(serverName: string): MCPClient | undefined {
    return this.clients.get(serverName);
  }

  async stopServer(serverName: string): Promise<void> {
    const client = this.clients.get(serverName);
    if (!client) {
      throw new Error(`MCP server not found: ${serverName}`);
    }

    this.unregisterServerTools(serverName);
    await client.disconnect();
    this.clients.delete(serverName);
  }

  async stopAll(): Promise<void> {
    const names = Array.from(this.clients.keys());
    await Promise.allSettled(names.map((name) => this.stopServer(name)));
  }

  async addServer(config: MCPServerEntry): Promise<void> {
    await this.startServer(config);
  }

  async removeServer(serverName: string): Promise<void> {
    await this.stopServer(serverName);
  }

  async restartServer(serverName: string): Promise<void> {
    const client = this.clients.get(serverName);
    if (!client) {
      throw new Error(`MCP server not found: ${serverName}`);
    }

    const config = client.getConfig();
    await this.stopServer(serverName);
    await this.startServer(config as MCPServerEntry);
  }
}
