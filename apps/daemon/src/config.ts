import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { YuriConfig } from '@yuri/shared-types';
import { DEFAULT_CONFIG, DEFAULT_ENGAGEMENT_CONFIG, DEFAULT_GEMINI_MODEL_GROUPS, resolveAgents } from '@yuri/shared-types';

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

  // Deep-merge the file over defaults so partial configs always resolve fully.
  const config: YuriConfig = {
    server: { ...DEFAULT_CONFIG.server, ...raw.server },
    voice: { ...DEFAULT_CONFIG.voice, ...raw.voice },
    engagement: { ...DEFAULT_ENGAGEMENT_CONFIG, ...raw.engagement,
      speakerId: { ...DEFAULT_ENGAGEMENT_CONFIG.speakerId, ...raw.engagement?.speakerId } },
    ai: {
      primary: raw.ai?.primary ?? DEFAULT_CONFIG.ai.primary,
      gemini: {
        keys: raw.ai?.gemini?.keys ?? [],
        models: { ...DEFAULT_GEMINI_MODEL_GROUPS, ...raw.ai?.gemini?.models },
      },
      omniroute: raw.ai?.omniroute,
      thinker: raw.ai?.thinker,
    },
    usage: { ...DEFAULT_CONFIG.usage, ...raw.usage },
    mcpServers: raw.mcpServers,
    projectDirs: raw.projectDirs,
    // Resolved against the registry so every known agent has explicit settings,
    // and one added in a later version appears with its defaults.
    agents: resolveAgents(raw.agents),
  };

  // Optional env overrides (non-secret operational settings; keys/models are dashboard-managed).
  if (process.env.YURI_PORT) config.server.port = parseInt(process.env.YURI_PORT, 10);
  if (process.env.YURI_HOST) config.server.host = process.env.YURI_HOST;
  if (process.env.YURI_SYSTEM_PROMPT) config.voice.systemPrompt = process.env.YURI_SYSTEM_PROMPT;
  if (process.env.YURI_PUSH_TO_TALK_KEY) config.voice.pushToTalkKey = process.env.YURI_PUSH_TO_TALK_KEY;
  if (process.env.YURI_LANGUAGE) config.voice.language = process.env.YURI_LANGUAGE;
  if (process.env.YURI_PROJECT_DIRS) {
    config.projectDirs = process.env.YURI_PROJECT_DIRS.split(',').map((s) => s.trim()).filter(Boolean);
  }
  if (process.env.YURI_THINK_PROVIDER || process.env.YURI_THINK_MODEL) {
    config.ai.thinker = {
      providerID: process.env.YURI_THINK_PROVIDER || config.ai.thinker?.providerID,
      modelID: process.env.YURI_THINK_MODEL || config.ai.thinker?.modelID,
    };
  }
  if (process.env.YURI_OMNIROUTE_URL || process.env.YURI_OMNIROUTE_TOKEN) {
    config.ai.omniroute = {
      ...config.ai.omniroute,
      url: process.env.YURI_OMNIROUTE_URL || config.ai.omniroute?.url,
      token: process.env.YURI_OMNIROUTE_TOKEN || config.ai.omniroute?.token,
    };
  }

  return config;
}