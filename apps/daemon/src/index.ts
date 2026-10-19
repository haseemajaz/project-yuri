import { loadConfig } from './config';
import { AgentOrchestrator } from './orchestrator';
import { DaemonServer } from './server';
import { installSystemPath } from './system-path';
import { builtinClients } from './connectors/builtin-clients';

async function main(): Promise<void> {
  console.log('[YURI:daemon] Starting...');

  // Before anything spawns. A Finder-launched app inherits a minimal PATH, and
  // the opencode SDK spawns the CLI itself with no way to be handed an env — so
  // widening our own is the only thing that reaches it.
  installSystemPath();

  const config = loadConfig();
  // Right after loadConfig put .env into process.env, and before anything spawns (the
  // orchestrator can start MCP servers): take the built-in OAuth client out of the
  // environment so no child process inherits its secret.
  builtinClients();
  console.log(`[YURI:daemon] AI provider: ${config.ai.primary}`);

  const orchestrator = new AgentOrchestrator(config);
  await orchestrator.initialize();

  const server = new DaemonServer(config, orchestrator.toolAgent, orchestrator.mcpManager);
  // Integrations before anything can start opencode (a window's request, or the
  // warm-up below): opencode reads its MCP config — the connector endpoint — only
  // when its server starts. Never throws; without it Yuri runs without integrations.
  await server.startConnectors();
  await orchestrator.restoreTasks();
  server.start(config.server.port);
  // Warm once saved connections are up (bounded), so opencode's first tool list has them.
  void server.whenConnectorsSettled().then(() => orchestrator.warmThinker());
  // Routines likewise: a run caught up at launch must see the connectors (mail, calendar).
  void server.whenConnectorsSettled().then(() => server.startRoutines());

  const shutdown = async () => {
    console.log('[YURI:daemon] Shutting down...');
    server.stop();
    await orchestrator.shutdown();
    // After opencode is down: stop the platforms' local servers and the endpoint.
    await Promise.race([server.stopConnectors(), new Promise((r) => setTimeout(r, 5_000))]);
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('[YURI:daemon] Fatal error:', error);
  process.exit(1);
});
