import { loadConfig } from './config';
import { AgentOrchestrator } from './orchestrator';
import { DaemonServer } from './server';

async function main(): Promise<void> {
  console.log('[YURI:daemon] Starting...');

  const config = loadConfig();
  console.log(`[YURI:daemon] Active provider: ${config.provider.active}`);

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
