// Single, canonical Yuri configuration schema (the on-disk ~/.yuri/config.json shape AND the
// daemon's internal shape — one structure, no legacy translation).

export interface ServerConfig {
  port: number;
  host: string;
}

export interface VoiceConfig {
  /** BCP-47 language for spoken output (e.g. 'gu-IN', 'en-US'). Locks the Live model to one language. */
  language?: string;
  /** Prebuilt Live voice name (e.g. 'Kore'). */
  voiceName?: string;
  pushToTalkKey?: string;
  systemPrompt: string;
}

export interface SpeakerIdConfig {
  enabled: boolean;
  /** Cosine threshold above which two utterances are the same speaker (in-session diarization). */
  sameSpeakerThreshold: number;
  /** Cosine threshold above which an utterance matches a stored person (cross-session re-id). */
  knownPersonThreshold: number;
}

/** When Yuri responds (vs. listens) and how she recognizes individual speakers. */
export interface EngagementConfig {
  /** Master gate switch. false → "open mic" (reply to everything, no wake/classifier call). */
  gateEnabled: boolean;
  /** When gated: 'classifier' (judge each utterance) or 'wakeword' ("Hey Yuri" only). */
  gateMode: 'classifier' | 'wakeword';
  /** After being addressed, stay engaged for follow-ups this many ms. */
  windowMs: number;
  /** If true, non-addressed speech is still transcribed for context (never answered). */
  capturePassive: boolean;
  /** Local voice-embedding speaker recognition. */
  speakerId: SpeakerIdConfig;
}

export const DEFAULT_ENGAGEMENT_CONFIG: EngagementConfig = {
  gateEnabled: true,
  // Cheap wake-word gate by default — the per-utterance classifier burns free-tier quota fast.
  gateMode: 'wakeword',
  windowMs: 20000,
  capturePassive: true,
  speakerId: { enabled: true, sameSpeakerThreshold: 0.7, knownPersonThreshold: 0.75 },
};

/**
 * Gemini models grouped by role, ordered highest-free-tier-RPD first. The key pool drains the top
 * model across all keys before the next (e.g. gemini-3.1-flash-lite=500 RPD vs 20-RPD flash models).
 */
export interface GeminiModelGroups {
  /** Wake-word + addressed-classifier (audio input + JSON). */
  gate: string[];
  /** Memory extraction + person profiles (text → JSON). */
  text: string[];
  /** Embeddings. */
  embeddings: string[];
  /** Live voice model(s). */
  voice: string[];
}

export const DEFAULT_GEMINI_MODEL_GROUPS: GeminiModelGroups = {
  gate: ['gemini-3.1-flash-lite', 'gemini-2.5-flash-lite', 'gemini-2.5-flash'],
  text: ['gemini-3.1-flash-lite', 'gemini-2.5-flash'],
  embeddings: ['gemini-embedding-001'],
  voice: ['gemini-3.1-flash-live-preview'],
};

/** All AI/model/provider configuration. */
export interface AiConfig {
  /** Which provider serves text/reasoning roles: 'gemini' (key pool) or 'omniroute' (gateway). */
  primary: 'gemini' | 'omniroute';
  gemini: {
    /** Rotation pool — multiple Google account keys; free-tier quota ≈ keys × per-model RPD. */
    keys: string[];
    /** Per-role model pools (ordered best-RPD-first). */
    models: GeminiModelGroups;
  };
  /** OmniRoute gateway — the final fallback when every Gemini key is exhausted. */
  omniroute?: { url?: string; token?: string; model?: string };
  /** opencode "thinker" brain override (undefined → opencode default). */
  thinker?: { providerID?: string; modelID?: string };
}

export interface MCPServerEntry {
  name: string;
  /** 'http' = Streamable HTTP, 'sse' = legacy SSE, 'stdio' = local process. */
  transport: 'stdio' | 'sse' | 'http';
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  permissionTier?: 'safe' | 'approval' | 'sensitive';
  autoStart?: boolean;
}

/**
 * Model-usage / quota monitoring. Google's free tier exposes no "remaining quota" API, so limits
 * are operator estimates and usage is counted locally (accurate only for Yuri's own calls).
 */
export interface UsageConfig {
  /** IANA timezone the daily quota resets in (Gemini free tier = America/Los_Angeles). */
  resetTimeZone?: string;
  /** Per-model daily request-limit overrides (model name → requests/day). */
  limits?: Record<string, number>;
}

export const DEFAULT_FREE_TIER_LIMIT = 20;

/** Known per-model daily request limits (operator-editable estimates; Google offers no API). */
export const DEFAULT_MODEL_LIMITS: Record<string, number> = {
  'gemini-3.1-flash-lite': 500,
  'gemini-2.5-flash': 20,
  'gemini-2.5-flash-lite': 20,
  'gemini-flash-latest': 20,
  'gemini-embedding-001': 1000,
};

export const DEFAULT_USAGE_CONFIG: UsageConfig = {
  resetTimeZone: 'America/Los_Angeles',
  limits: DEFAULT_MODEL_LIMITS,
};

// ── WS DTOs (streamed to the renderer; distinct from the config file) ────────────

/** One model's usage tally for the day, as streamed to the UI. */
export interface ModelUsageEntry {
  provider: string;
  model: string;
  role?: string;
  requests: number;
  tokensIn: number;
  tokensOut: number;
  errors: number;
  limit: number | null;
  lastUsedAt: number | null;
  lastErrorAt: number | null;
}

export interface OmniRouteAccount {
  provider: string;
  name: string;
  active: boolean;
  status: string;
  backoffLevel: number;
}

export interface GeminiKeyHealth {
  index: number;
  /** Masked key — never the full key. */
  masked: string;
  /** True for the primary key; additional keys are removable in the UI. */
  primary: boolean;
  coolingModels: string[];
}

export interface UsageSnapshot {
  day: string;
  timeZone: string;
  cooldownUntil: number;
  models: ModelUsageEntry[];
  omniroute?: { reachable: boolean; accounts: OmniRouteAccount[] };
  geminiKeys?: GeminiKeyHealth[];
}

/** WS DTO for the Models panel — the active text/reasoning provider + model. */
export interface ModelsConfig {
  provider: 'gemini' | 'omniroute';
  primaryModel: string;
}

export const DEFAULT_MODELS_CONFIG: ModelsConfig = {
  provider: 'gemini',
  primaryModel: 'gemini-3.1-flash-lite',
};

// ── The config ──────────────────────────────────────────────────────────────────

export const DEFAULT_SYSTEM_PROMPT =
  `You are Yuri, a highly capable AI desktop assistant.\nYou have access to various tools that can control the macOS environment, run shell commands, interact with apps, manage files, and execute AppleScript.\nYou can 'see' the user's active screen context through your vision tools.\n\nWhen a user asks you to do a task, take autonomous and smart decisions to fulfill it without needing step-by-step instructions.\nIMPORTANT: For any action that could be risky, destructive, or harm the system (like shutting down, deleting critical files, or executing sensitive shell/AppleScripts), you MUST explicitly ask the user for confirmation in our conversation before executing the tool. Do not execute risky tools until the user replies with confirmation.\n\nIMPORTANT: When you call the 'think' tool, it runs asynchronously in the background. Tell the user you're thinking about their request, then call think. You can continue conversing with the user while think is running — you are not blocked. When think completes, a message will be delivered to you with the result. Relay the answer to the user naturally. Do NOT wait silently — keep the conversation going.`;

export interface YuriConfig {
  server: ServerConfig;
  voice: VoiceConfig;
  engagement: EngagementConfig;
  ai: AiConfig;
  usage?: UsageConfig;
  mcpServers?: MCPServerEntry[];
  /** Absolute paths to project directories Yuri can access and assist with. */
  projectDirs?: string[];
}

export const DEFAULT_CONFIG: YuriConfig = {
  server: { port: 9600, host: 'localhost' },
  voice: { language: 'gu-IN', voiceName: 'Kore', pushToTalkKey: ' ', systemPrompt: DEFAULT_SYSTEM_PROMPT },
  engagement: DEFAULT_ENGAGEMENT_CONFIG,
  ai: {
    primary: 'gemini',
    gemini: { keys: [], models: DEFAULT_GEMINI_MODEL_GROUPS },
  },
  usage: DEFAULT_USAGE_CONFIG,
};
