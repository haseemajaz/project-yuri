import { loadConfig } from './config';
import { AgentOrchestrator } from './orchestrator';
import { DaemonServer } from './server';
import { installSystemPath } from './system-path';
import { builtinClients } from './connectors/builtin-clients';
import { takeSocketAuth } from './socket-auth';
import { isE2E } from './e2e-mode';

// Yuri's own agents must not show up in the user's notch plugin as the user's sessions. Every
// child inherits this: job-manager's spawned agents (claude, opencode, antigravity/agy),
// consultViaCli, and Yuri's own opencode server (brain-config.ts also sets it in that server's
// env explicitly: the server is spawned detached and may outlive a crashed daemon).
process.env.AGENT_WATCH_SKIP = '1';

async function main(): Promise<void> {
  console.log('[YURI:daemon] Starting...');

  // Before anything spawns. A Finder-launched app inherits a minimal PATH, and every
  // agent and server the daemon starts inherits ours, so widening it here reaches them all.
  installSystemPath();

  const config = loadConfig();
  // Right after loadConfig put .env into process.env, and before anything spawns (the
  // orchestrator can start MCP servers): take the built-in OAuth client out of the
  // environment so no child process inherits its secret.
  builtinClients();
  // Likewise the socket token (socket-auth.ts): taken out of the environment before anything spawns.
  const socketAuth = takeSocketAuth(process.env);
  console.log(`[YURI:daemon] AI provider: ${config.ai.primary}`);

  const orchestrator = new AgentOrchestrator(config);
  await orchestrator.initialize();

  const server = new DaemonServer(config, orchestrator.toolAgent, orchestrator.mcpManager);
  // Integrations before anything can start opencode (a window's request, or the
  // warm-up below): opencode reads its MCP config — the connector endpoint — only
  // when its server starts. Never throws; without it Yuri runs without integrations.
  // Test mode (e2e-mode.ts) keeps to the temp HOME: no Keychain-backed connectors, no hook.sock, no opencode
  // download, no roll-ups, no calendar. Routines still run (their jobs reach the e2e fake brain).
  const e2e = isE2E();
  if (!e2e) await server.startConnectors();
  await orchestrator.restoreTasks();
  server.start(config.server.port, socketAuth);
  // Before the thinker warms: its foreign-session callbacks must be set when the first event lands.
  if (!e2e) await server.startAgentWatch();
  // Ambient awareness is local-only (an osascript poll, no Gemini); e2e also skips it.
  if (!e2e) server.startFocusWatch();
  // The screen sampler is metered like day compaction (CLAUDE.md §6) and fail-open;
  // e2e keeps to its temp HOME and its fake brain, so it skips this too.
  if (!e2e) server.startScreenSampler();
  // Proactive suggestions read only those local rows; e2e drives them through its own door.
  if (!e2e) server.startSuggestions();
  // Warm once saved connections are up (bounded), so opencode's first tool list has them.
  // The period roller after it (warm never throws): its first check needs a ready thinker.
  if (!e2e) void server.whenConnectorsSettled().then(() => orchestrator.warmThinker()).then(() => server.startPeriodRoller());
  // Routines likewise: a run caught up at launch must see the connectors (mail, calendar).
  void server.whenConnectorsSettled().then(() => { server.startRoutines(); if (!e2e) server.startHome(); });

  const shutdown = async () => {
    console.log('[YURI:daemon] Shutting down...');
    server.stop();
    await orchestrator.shutdown();
    // After opencode is down: stop the platforms' local servers and the endpoint.
    if (!e2e) await Promise.race([Promise.all([server.stopConnectors(), server.stopAgentWatch()]), new Promise((r) => setTimeout(r, 5_000))]);
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('[YURI:daemon] Fatal error:', error);
  process.exit(1);
});
