import type { YuriConfig } from '@yuri/shared-types';
import type { ToolAgent } from './agents/tool-agent';
import type { MCPServerManager } from './mcp/server-manager';

export class AgentOrchestrator {
  private config: YuriConfig;
  private _toolAgent!: ToolAgent;
  private _mcpManager!: MCPServerManager;

  constructor(config: YuriConfig) {
    this.config = config;
  }

  get toolAgent(): ToolAgent {
    return this._toolAgent;
  }

  get mcpManager(): MCPServerManager {
    return this._mcpManager;
  }

  async initialize(): Promise<void> {
    const { ToolAgentImpl } = await import('./agents/tool-agent');
    this._toolAgent = new ToolAgentImpl();
    await this._toolAgent.initialize();

    const { MCPServerManager } = await import('./mcp/server-manager');
    this._mcpManager = new MCPServerManager(this._toolAgent.getRegistry());

    if (this.config.mcpServers && this.config.mcpServers.length > 0) {
      console.log(`[YURI:orchestrator] Starting ${this.config.mcpServers.length} MCP servers...`);
      await this._mcpManager.startAll(this.config.mcpServers);
    }
  }

  async shutdown(): Promise<void> {
    if (this._mcpManager) {
      await this._mcpManager.stopAll();
    }
    if (this._toolAgent) {
      await this._toolAgent.shutdown();
    }
  }
}
