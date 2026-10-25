import type { YuriConfig } from '@yuri/shared-types';
import type { ToolAgent } from './agents/tool-agent';
import type { MCPServerManager } from './mcp/server-manager';
import { applyBrainConfig, brain } from './brain/brain-router';
import { initTaskScheduler, getTaskScheduler } from './tasks/task-scheduler';
import { TaskStore, getDb } from '@yuri/memory-engine';
import { activityLog } from './activity-log';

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

    initTaskScheduler({
      runAction: (action) => this._toolAgent.runTaskAction(action),
      store: new TaskStore(getDb()),
      activityLog,
    });

    // The brains to use (ai.brain, else opencode), and opencode's own model chain: an explicit
    // pin (+ its fallbacks) or the opencode default. The opencode port is read from config.json
    // by the brain at each server start.
    applyBrainConfig(this.config);
  }

  /**
   * Re-arm saved tasks. Separate from initialize() for the same reason as warmThinker():
   * a past-due task fires at once and may start opencode, so index.ts calls this only
   * after the connector endpoint is registered.
   */
  async restoreTasks(): Promise<void> {
    await getTaskScheduler().restore();
  }

  /**
   * Warm the configured "thinker" brains so the first `think` call isn't slow. Called by
   * index.ts AFTER the connector endpoint is registered: warming starts opencode's
   * server, and its MCP config (the connector hub) is fixed at that moment.
   */
  warmThinker(): Promise<void> {
    return brain.warm();
  }

  async shutdown(): Promise<void> {
    try {
      getTaskScheduler().stopAll();
    } catch { /* scheduler may not be initialized */ }
    if (this._mcpManager) {
      await this._mcpManager.stopAll();
    }
    if (this._toolAgent) {
      await this._toolAgent.shutdown();
    }
    await brain.shutdown();
  }
}
