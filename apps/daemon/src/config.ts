import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { YuriConfig } from '@yuri/shared-types';
import { DEFAULT_CONFIG } from '@yuri/shared-types';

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

  let config: YuriConfig = { ...DEFAULT_CONFIG };

  try {
    if (fs.existsSync(configPath)) {
      const raw = fs.readFileSync(configPath, 'utf-8');
      const fileConfig = JSON.parse(raw);
      config = mergeConfigs(config, fileConfig);
    }
  } catch (error) {
    console.warn(`[YURI:daemon] Could not load config from ${configPath}:`, error);
  }

  if (process.env.YURI_PROVIDER) {
    config.provider.active = process.env.YURI_PROVIDER as 'gemini' | 'openai';
  }

  if (process.env.YURI_GEMINI_API_KEY || process.env.YURI_GEMINI_MODEL || process.env.YURI_GEMINI_SYSTEM_PROMPT) {
    config.provider.gemini = {
      apiKey: process.env.YURI_GEMINI_API_KEY || config.provider.gemini?.apiKey || '',
      model: process.env.YURI_GEMINI_MODEL || config.provider.gemini?.model || 'gemini-2.5-flash',
      systemPrompt: process.env.YURI_GEMINI_SYSTEM_PROMPT || config.provider.gemini?.systemPrompt || config.voice.systemPrompt,
      // Split across DISTINCT models so each gets its own per-model free-tier
      // daily quota bucket (wake-word ≠ classifier ≠ memory).
      wakeModel: process.env.YURI_GEMINI_WAKE_MODEL || config.provider.gemini?.wakeModel || 'gemini-2.5-flash-lite',
      memoryModel: process.env.YURI_GEMINI_MEMORY_MODEL || config.provider.gemini?.memoryModel || 'gemini-flash-latest',
    };
  }

  // Addressed-classifier model lives under voice.engagement; allow an env override.
  if (process.env.YURI_GEMINI_CLASSIFIER_MODEL && config.voice.engagement) {
    config.voice.engagement.classifierModel = process.env.YURI_GEMINI_CLASSIFIER_MODEL;
  }

  if (process.env.YURI_OPENAI_API_KEY || process.env.YURI_OPENAI_MODEL || process.env.YURI_OPENAI_SYSTEM_PROMPT) {
    config.provider.openai = {
      apiKey: process.env.YURI_OPENAI_API_KEY || config.provider.openai?.apiKey || '',
      model: process.env.YURI_OPENAI_MODEL || config.provider.openai?.model || 'gpt-realtime-2',
      systemPrompt: process.env.YURI_OPENAI_SYSTEM_PROMPT || config.provider.openai?.systemPrompt || config.voice.systemPrompt,
    };
  }

  if (process.env.YURI_PORT) {
    config.server.port = parseInt(process.env.YURI_PORT, 10);
  }

  if (process.env.YURI_HOST) {
    config.server.host = process.env.YURI_HOST;
  }

  if (process.env.YURI_SYSTEM_PROMPT) {
    config.voice.systemPrompt = process.env.YURI_SYSTEM_PROMPT;
  }

  if (process.env.YURI_PUSH_TO_TALK_KEY) {
    config.voice.pushToTalkKey = process.env.YURI_PUSH_TO_TALK_KEY;
  }

  if (process.env.YURI_THINK_PROVIDER || process.env.YURI_THINK_MODEL) {
    config.brain = {
      opencode: {
        providerID: process.env.YURI_THINK_PROVIDER || config.brain?.opencode?.providerID,
        modelID: process.env.YURI_THINK_MODEL || config.brain?.opencode?.modelID,
      },
    };
  }

  if (process.env.YURI_PROJECT_DIRS) {
    config.projectDirs = process.env.YURI_PROJECT_DIRS.split(',').map(s => s.trim()).filter(Boolean);
  }

  if (process.env.YURI_LANGUAGE) {
    config.voice = { ...config.voice, language: process.env.YURI_LANGUAGE };
  }

  // OmniRoute gateway monitoring (optional). Token stays in env/config.json, never committed.
  if (process.env.YURI_OMNIROUTE_URL || process.env.YURI_OMNIROUTE_TOKEN) {
    config.usage = {
      ...config.usage,
      omniRouteUrl: process.env.YURI_OMNIROUTE_URL || config.usage?.omniRouteUrl,
      omniRouteToken: process.env.YURI_OMNIROUTE_TOKEN || config.usage?.omniRouteToken,
    };
  }

  // Global provider/model selection (optional env override; the UI is the primary control).
  if (process.env.YURI_MODELS_PROVIDER || process.env.YURI_PRIMARY_MODEL) {
    const provider = (process.env.YURI_MODELS_PROVIDER as 'gemini' | 'omniroute') || config.models?.provider || 'gemini';
    config.models = {
      provider,
      primaryModel: process.env.YURI_PRIMARY_MODEL || config.models?.primaryModel || 'gemini-flash-latest',
    };
  }

  return config;
}

function mergeConfigs(base: YuriConfig, override: Partial<YuriConfig>): YuriConfig {
  return {
    ...base,
    provider: {
      ...base.provider,
      ...override.provider,
      gemini: override.provider?.gemini ? { ...base.provider.gemini, ...override.provider.gemini } : base.provider.gemini,
      openai: override.provider?.openai ? { ...base.provider.openai, ...override.provider.openai } : base.provider.openai,
    },
    voice: { ...base.voice, ...override.voice },
    server: { ...base.server, ...override.server },
    mcpServers: override.mcpServers ?? base.mcpServers,
    projectDirs: override.projectDirs ?? base.projectDirs,
    brain: override.brain ?? base.brain,
    usage: override.usage ? { ...base.usage, ...override.usage } : base.usage,
    models: override.models ? { ...base.models, ...override.models } : base.models,
  };
}