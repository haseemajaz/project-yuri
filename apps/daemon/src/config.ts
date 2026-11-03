import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { YuriConfig } from '@yuri/shared-types';
import { DEFAULT_CONFIG, DEFAULT_ENGAGEMENT_CONFIG, DEFAULT_GEMINI_MODEL_GROUPS, parseAwareness, resolveAgents } from '@yuri/shared-types';
import { importEnvOnce } from './settings';

/** Port the connector endpoint tries first, so agents' installed MCP URL survives a restart. */
export const DEFAULT_CONNECTOR_AGENT_PORT = 4198;

function findProjectRoot(start: string): string | null {
  let current = path.resolve(start)
  for (let i = 0; i < 10; i++) {
    if (fs.existsSync(path.join(current, 'pnpm-workspace.yaml'))) return current
    const parent = path.dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

function loadEnvFile(): void {
  const root = findProjectRoot(process.cwd()) || process.cwd()
  const dirs = [root, process.cwd(), path.resolve(root, '..')]
  for (const dir of [...new Set(dirs)]) {
    const envPath = path.join(dir, '.env')
    if (!fs.existsSync(envPath)) continue
    try {
      const content = fs.readFileSync(envPath, 'utf-8')
      let count = 0
      for (const line of content.split('\n')) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#')) continue
        const eqIdx = trimmed.indexOf('=')
        if (eqIdx === -1) continue
        const key = trimmed.slice(0, eqIdx).trim()
        const value = trimmed.slice(eqIdx + 1).trim()
        if (key && !process.env[key]) {
          process.env[key] = value
          count++
        }
      }
      if (count > 0) {
        console.log(`[YURI:config] Loaded ${count} env vars from ${envPath}`)
      }
      return
    } catch { }
  }
}

export function loadConfig(): YuriConfig {
  loadEnvFile()
  const configPath = path.join(os.homedir(), '.yuri', 'config.json');

  let raw: Partial<YuriConfig> = {};
  try {
    if (fs.existsSync(configPath)) {
      raw = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    }
  } catch (error) {
    console.warn(`[YURI:daemon] Could not load config from ${configPath}:`, error);
  }

  // .env is read once, ever: carry its values into the file, then config.json and
  // the Settings page own them (see settings.ts for why it no longer overrides).
  const imported = importEnvOnce(raw as Record<string, any>, process.env);
  if (imported.changed) {
    raw = imported.raw as Partial<YuriConfig>;
    try {
      fs.mkdirSync(path.dirname(configPath), { recursive: true });
      fs.writeFileSync(configPath, JSON.stringify(raw, null, 2), 'utf-8');
      if (imported.imported.length) {
        console.log(`[YURI:config] Moved ${imported.imported.join(', ')} from .env into ${configPath}; .env is no longer read for these.`);
      }
    } catch (err) {
      console.error('[YURI:config] Could not save imported .env values:', err);
    }
  }

  // Deep-merge the file over defaults so partial configs always resolve fully.
  const config: YuriConfig = {
    server: { ...DEFAULT_CONFIG.server, ...raw.server },
    voice: { ...DEFAULT_CONFIG.voice, ...raw.voice },
    engagement: { ...DEFAULT_ENGAGEMENT_CONFIG, ...raw.engagement,
      speakerId: { ...DEFAULT_ENGAGEMENT_CONFIG.speakerId, ...raw.engagement?.speakerId } },
    ai: {
      // Gemini is the only provider. Older config files may still say 'omniroute' (a
      // removed gateway) or carry an `ai.omniroute` block; both are dropped here and
      // disappear from disk on the next save.
      primary: DEFAULT_CONFIG.ai.primary,
      gemini: {
        keys: raw.ai?.gemini?.keys ?? [],
        models: { ...DEFAULT_GEMINI_MODEL_GROUPS, ...raw.ai?.gemini?.models },
      },
      thinker: raw.ai?.thinker,
      brain: raw.ai?.brain,
    },
    usage: { ...DEFAULT_CONFIG.usage, ...raw.usage },
    spend: { ...DEFAULT_CONFIG.spend, ...raw.spend },
    // Never throws: a hand-edited section falls back per field (shared-types/awareness.ts).
    awareness: parseAwareness(raw.awareness),
    mcpServers: raw.mcpServers,
    mcpServersMigratedAt: raw.mcpServersMigratedAt,
    mcpServersSkipped: raw.mcpServersSkipped,
    projectDirs: raw.projectDirs,
    // Resolved against the registry so every known agent has explicit settings,
    // and one added in a later version appears with its defaults.
    agents: resolveAgents(raw.agents),
    opencode: raw.opencode ?? {},
    memoryVault: raw.memoryVault,
    vaultEmbedDailyCap: raw.vaultEmbedDailyCap,
    envImportedAt: raw.envImportedAt,
    // Connector records (secrets are in the Keychain). Leaving these out made every
    // connector read as disconnected after a restart — and the next save erased them.
    connections: raw.connections,
    connectorRedirectPort: raw.connectorRedirectPort,
    connectorAgentPort: raw.connectorAgentPort ?? DEFAULT_CONNECTOR_AGENT_PORT,
  };

  return config;
}