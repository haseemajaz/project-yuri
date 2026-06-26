import type { AudioFormat } from './audio';

export interface ProviderConfig {
  apiKey: string;
  model: string;
  systemPrompt: string;
  voice?: string;
  audioFormat?: AudioFormat;
  /** Cheap non-Live model for one-shot "Hey Yuri" wake-word checks. */
  wakeModel?: string;
  /** Model for post-conversation memory + per-person profile extraction.
   *  Kept distinct from wakeModel/classifier so each uses a SEPARATE free-tier
   *  per-day quota bucket (the free-tier limit is per-model). */
  memoryModel?: string;
}

export interface VoiceConfig {
  inputDevice?: string;
  systemPrompt: string;
  pushToTalkKey?: string;
  /** Engagement + speaker-awareness behaviour during an active session. */
  engagement?: EngagementConfig;
}

/**
 * Controls when Yuri actually responds (vs. listens passively) and how she
 * recognizes individual speakers. See the daemon engagement gate.
 */
export interface EngagementConfig {
  /**
   * How Yuri decides to (re)enter a conversation when not already engaged:
   * - 'classifier': transcribe + judge "addressed to Yuri?" per utterance (most
   *   natural, but one Gemini request per disengaged utterance).
   * - 'wakeword': only the wake phrase ("Hey Yuri") engages her — cheaper, fully
   *   predictable, and avoids the heavy per-utterance classifier.
   */
  gateMode: 'classifier' | 'wakeword';
  /**
   * After being addressed, Yuri stays "engaged" (answers follow-ups without a
   * fresh wake phrase) until this many ms of inactivity elapse. Default 20000.
   */
  windowMs: number;
  /** Cheap non-Live model used to classify "is this addressed to Yuri?". */
  classifierModel?: string;
  /**
   * If true, speech NOT addressed to Yuri is still transcribed and attributed
   * to a speaker for context/profile building (but never answered).
   */
  capturePassive: boolean;
  /** Local voice-embedding speaker recognition. */
  speakerId: SpeakerIdConfig;
}

export interface SpeakerIdConfig {
  enabled: boolean;
  /** Cosine threshold above which two utterances are the same speaker (in-session diarization). */
  sameSpeakerThreshold: number;
  /** Cosine threshold above which an utterance matches a stored person (cross-session re-id). */
  knownPersonThreshold: number;
}

export const DEFAULT_ENGAGEMENT_CONFIG: EngagementConfig = {
  gateMode: 'classifier',
  // Distinct from wakeModel/memoryModel so the addressed-classifier uses its own
  // per-model free-tier quota bucket.
  classifierModel: 'gemini-2.5-flash',
  windowMs: 20000,
  capturePassive: true,
  speakerId: {
    enabled: true,
    sameSpeakerThreshold: 0.7,
    knownPersonThreshold: 0.75,
  },
};

export interface ServerConfig {
  port: number;
  host: string;
}

export interface ProviderConfigs {
  active: 'gemini' | 'openai';
  gemini?: ProviderConfig;
  openai?: ProviderConfig;
}

export interface MCPServerEntry {
  name: string;
  /** 'http' = Streamable HTTP (modern remote MCP), 'sse' = legacy SSE, 'stdio' = local process. */
  transport: 'stdio' | 'sse' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  /** Extra HTTP headers for remote transports (e.g. { Authorization: 'Bearer …' }). */
  headers?: Record<string, string>;
  permissionTier?: 'safe' | 'approval' | 'sensitive';
  autoStart?: boolean;
}

/** Optional override for the opencode "thinker" brain. Undefined → opencode default model. */
export interface BrainConfig {
  opencode?: {
    providerID?: string;
    modelID?: string;
  };
}

export interface YuriConfig {
  provider: ProviderConfigs;
  voice: VoiceConfig;
  server: ServerConfig;
  mcpServers?: MCPServerEntry[];
  brain?: BrainConfig;
  /** Absolute paths to project directories Yuri can access and assist with. */
  projectDirs?: string[];
}

export const DEFAULT_CONFIG: YuriConfig = {
  provider: {
    active: 'gemini',
  },
  voice: {
    engagement: DEFAULT_ENGAGEMENT_CONFIG,
    systemPrompt: `You are Yuri, a highly capable AI desktop assistant.\nYou have access to various tools that can control the macOS environment, run shell commands, interact with apps, manage files, and execute AppleScript.\nYou can 'see' the user's active screen context through your vision tools.\n\nWhen a user asks you to do a task, take autonomous and smart decisions to fulfill it without needing step-by-step instructions.\nIMPORTANT: For any action that could be risky, destructive, or harm the system (like shutting down, deleting critical files, or executing sensitive shell/AppleScripts), you MUST explicitly ask the user for confirmation in our conversation before executing the tool. Do not execute risky tools until the user replies with confirmation.\n\nIMPORTANT: When you call the 'think' tool, it runs asynchronously in the background. Tell the user you're thinking about their request, then call think. You can continue conversing with the user while think is running — you are not blocked. When think completes, a message will be delivered to you with the result. Relay the answer to the user naturally. Do NOT wait silently — keep the conversation going.`,
    pushToTalkKey: ' ',
  },
  server: {
    port: 9600,
    host: 'localhost',
  },
};

export function loadConfig(): YuriConfig {
  const config: YuriConfig = { ...DEFAULT_CONFIG };

  // Ensure engagement defaults are always present even if a partial config is merged elsewhere.
  config.voice = {
    ...config.voice,
    engagement: { ...DEFAULT_ENGAGEMENT_CONFIG, ...config.voice.engagement },
  };

  if (process.env.YURI_GATE_MODE === 'wakeword' || process.env.YURI_GATE_MODE === 'classifier') {
    config.voice.engagement!.gateMode = process.env.YURI_GATE_MODE;
  }
  if (process.env.YURI_ENGAGEMENT_WINDOW_MS) {
    const ms = parseInt(process.env.YURI_ENGAGEMENT_WINDOW_MS, 10);
    if (!Number.isNaN(ms)) config.voice.engagement!.windowMs = ms;
  }
  if (process.env.YURI_CAPTURE_PASSIVE) {
    config.voice.engagement!.capturePassive = process.env.YURI_CAPTURE_PASSIVE !== 'false';
  }
  if (process.env.YURI_SPEAKER_ID) {
    config.voice.engagement!.speakerId.enabled = process.env.YURI_SPEAKER_ID !== 'false';
  }

  if (process.env.YURI_PROVIDER) {
    config.provider.active = process.env.YURI_PROVIDER as 'gemini' | 'openai';
  }

  if (process.env.YURI_GEMINI_API_KEY) {
    config.provider.gemini = {
      ...config.provider.gemini,
      apiKey: process.env.YURI_GEMINI_API_KEY,
      model: process.env.YURI_GEMINI_MODEL || 'gemini-2.5-flash',
      systemPrompt: config.provider.gemini?.systemPrompt || config.voice.systemPrompt,
    };
  }

  if (process.env.YURI_OPENAI_API_KEY) {
    config.provider.openai = {
      ...config.provider.openai,
      apiKey: process.env.YURI_OPENAI_API_KEY,
      model: process.env.YURI_OPENAI_MODEL || 'gpt-realtime-2',
      systemPrompt: config.provider.openai?.systemPrompt || config.voice.systemPrompt,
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

  if (process.env.YURI_PROJECT_DIRS) {
    config.projectDirs = process.env.YURI_PROJECT_DIRS.split(',').map(s => s.trim()).filter(Boolean);
  }

  return config;
}

export function validateConfig(config: YuriConfig): void {
  const activeProvider = config.provider[config.provider.active];
  if (!activeProvider?.apiKey) {
    throw new Error(`Missing API key for provider: ${config.provider.active}`);
  }
}