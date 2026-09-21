import { loadConfig } from './config';
import { AgentOrchestrator } from './orchestrator';
import { DaemonServer } from './server';
import { installSystemPath } from './system-path';

async function main(): Promise<void> {
  console.log('[YURI:daemon] Starting...');

  // Before anything spawns. A Finder-launched app inherits a minimal PATH, and
  // the opencode SDK spawns the CLI itself with no way to be handed an env — so
  // widening our own is the only thing that reaches it.
  installSystemPath();

  const config = loadConfig();
  console.log(`[YURI:daemon] AI provider: ${config.ai.primary}`);

  const orchestrator = new AgentOrchestrator(config);
  await orchestrator.initialize();

  const server = new DaemonServer(config, orchestrator.toolAgent, orchestrator.mcpManager);
  server.start(config.server.port);

  const shutdown = async () => {
    console.log('[YURI:daemon] Shutting down...');
    server.stop();
    await orchestrator.shutdown();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('[YURI:daemon] Fatal error:', error);
  process.exit(1);
});
