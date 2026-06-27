import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Modality } from '@google/genai';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { YuriConfig, MCPServerEntry, EngagementConfig, UsageSnapshot, OmniRouteAccount, ModelsConfig } from '@yuri/shared-types';
import { DEFAULT_USAGE_CONFIG, DEFAULT_MODELS_CONFIG } from '@yuri/shared-types';
import type { ToolAgent } from './agents/tool-agent';
import type { MCPServerManager } from './mcp/server-manager';
import { persistentMemory, ConversationStore, PersonStore, UsageStore, type StoredMessage } from '@yuri/memory-engine';
import { createSpeakerIdentifier, type SpeakerIdentifier } from '@yuri/voice-engine';
import { activityLog } from './activity-log';
import { UsageMeter } from './usage-meter';
import { GeminiTextProvider, OmniRouteProvider, type TextProvider } from './providers/text-provider';
import { opencodeBrain } from './brain/opencode-brain';
import { resolveThinkerModel } from './brain/thinker-model';
import { buildActiveMemoryBlock, buildRecentConversationsBlock, buildProjectDirsBlock, buildSystemInstruction, buildPersonBlock, buildModelsBlock, type CurrentPerson } from './system-instruction';
import { configureRecall, embedText } from './brain/recall';
import { extractAndStoreMemories, extractPersonProfile } from './brain/extract-memory';


const BROWSER_TOOLS = new Set(['openWebsite', 'setReminder', 'getTime', 'searchWeb', 'saveMemoryItem', 'show_dashboard_modal']);

/** Wraps raw little-endian PCM16 mono samples in a minimal WAV container (base64 in, base64 out). */
export function pcm16ToWavBase64(base64Pcm: string, sampleRate: number): string {
  const pcm = Buffer.from(base64Pcm, 'base64');
  const header = Buffer.alloc(44);
  const byteRate = sampleRate * 2; // mono, 16-bit
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // audio format = PCM
  header.writeUInt16LE(1, 22); // channels = 1
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]).toString('base64');
}

export class DaemonServer {
  private wss: WebSocketServer | null = null;
  private config: YuriConfig;
  private toolAgent: ToolAgent;
  private mcpManager: MCPServerManager;
  private activeSession: any = null;
  private activeWs: WebSocket | null = null;
  private wakeAi: GoogleGenAI | null = null;
  private conversationStore = new ConversationStore();
  private personStore = new PersonStore();
  private usageStore = new UsageStore();
  private usageMeter: UsageMeter;
  /** Last OmniRoute gateway health poll (undefined until first poll / if not configured). */
  private lastOmniRoute: { reachable: boolean; accounts: OmniRouteAccount[] } | undefined;
  private omniRouteTimer: NodeJS.Timeout | null = null;
  private speakerId: SpeakerIdentifier;
  private currentConversationId: string | undefined;
  private userTurnBuffer = '';
  private modelTurnBuffer = '';

  // --- Engagement / speaker state (reset per session in connectLiveSession) ---
  /** Yuri answers without a fresh wake phrase until now() passes this timestamp. */
  private engagedUntilMs = 0;
  /** The person who currently "holds" the conversation (drives follow-up grace). */
  private engagedPersonId: string | undefined;
  /** The person Yuri believes she is speaking with right now. */
  private currentPerson: CurrentPerson | undefined;
  /** person_id to attribute the next persisted user turn to (set per utterance). */
  private pendingUserPersonId: string | null = null;
  /** Distinct people heard this session (for "2 people are talking" awareness). */
  private sessionSpeakerIds = new Set<string>();
  /** Most recent screen-share frame (base64 JPEG), attached to addressed turns so
   *  Yuri answers about what the user is currently showing. */
  private lastVideoFrame: string | null = null;
  /** Per-model quota/rate-limit cooldown (model id → epoch ms until). Tracked PER MODEL so a
   *  classifier 429 doesn't pause the wake-word (separate free-tier buckets) — letting Yuri fall
   *  back to "Hey Yuri" gating when the classifier bucket is exhausted instead of answering all. */
  private modelCooldownUntil = new Map<string, number>();
  /** Whether we've already surfaced a "voice recognition unavailable" notice. */
  private speakerWarned = false;

  constructor(config: YuriConfig, toolAgent: ToolAgent, mcpManager: MCPServerManager) {
    this.config = config;
    this.toolAgent = toolAgent;
    this.mcpManager = mcpManager;
    const sid = config.voice?.engagement?.speakerId;
    this.speakerId = createSpeakerIdentifier({ enabled: sid?.enabled !== false });

    // Model-usage meter for the quota page. Limits are operator estimates (no
    // quota API exists); usage is counted locally and persisted across restarts.
    const usageCfg = config.usage ?? DEFAULT_USAGE_CONFIG;
    this.usageMeter = new UsageMeter({
      store: this.usageStore,
      timeZone: usageCfg.resetTimeZone ?? DEFAULT_USAGE_CONFIG.resetTimeZone,
      limits: usageCfg.limits ?? DEFAULT_USAGE_CONFIG.limits,
    });

    // Let Yuri bind a name to the current speaker's voiceprint (quota-free DB write),
    // so a recognized voice is greeted by name instead of being asked every session.
    this.toolAgent.setRememberSpeaker((name) => {
      const p = this.currentPerson;
      if (!p) {
        return "I can't tell whose voice this is yet (voice recognition may be off), so I can't bind that name to a voice.";
      }
      try {
        this.personStore.setName(p.id, name);
        this.currentPerson = { ...p, displayName: name };
        return `Saved — I'll remember your voice, ${name}.`;
      } catch (err) {
        console.error('[YURI:daemon] remember_speaker failed:', err);
        return "Sorry, I couldn't save that just now.";
      }
    });

    // Let Yuri switch her own provider/model by voice (persists + broadcasts to UI).
    this.toolAgent.setSwitchModel((provider, model) => {
      const current = this.currentModelsConfig();
      const merged: ModelsConfig = {
        provider: (provider as ModelsConfig['provider']) ?? current.provider,
        primaryModel: model ?? current.primaryModel,
      };
      const invalid = this.validateModelsSelection(merged.provider, merged.primaryModel);
      if (invalid) return invalid;
      this.config.models = merged;
      try {
        this.saveConfig({ models: merged });
      } catch (err) {
        console.error('[YURI:daemon] Failed to persist model switch:', err);
      }
      this.applyModelSwitch();
      if (this.activeWs && this.activeWs.readyState === WebSocket.OPEN) {
        this.activeWs.send(JSON.stringify({ type: 'models_config', config: merged }));
      }
      activityLog.record({
        kind: 'system', title: 'models · switched (voice)', status: 'ok',
        detail: `${merged.provider} · ${merged.primaryModel}`,
      });
      return `Done — I'll use ${merged.provider} (${merged.primaryModel}) for reasoning and memory. Voice and embeddings stay on Gemini.`;
    });
  }

  /** The engagement config (with defaults applied) as sent to the UI. */
  private publicEngagementConfig(): EngagementConfig {
    const c = this.engagementCfg;
    return {
      gateEnabled: c.gateEnabled,
      gateMode: c.gateMode,
      windowMs: c.windowMs,
      capturePassive: c.capturePassive,
      classifierModel: c.classifierModel,
      speakerId: {
        enabled: c.speakerEnabled,
        sameSpeakerThreshold: c.sameSpeakerThreshold,
        knownPersonThreshold: c.knownPersonThreshold,
      },
    };
  }

  /** Applies a UI-driven engagement config change, persists it, and re-arms speaker ID. */
  private handleUpdateEngagement(ws: WebSocket, incoming: Partial<EngagementConfig> | undefined): void {
    if (!incoming) return;
    const current = this.publicEngagementConfig();
    const merged: EngagementConfig = {
      gateEnabled: incoming.gateEnabled ?? current.gateEnabled,
      gateMode: incoming.gateMode ?? current.gateMode,
      windowMs: incoming.windowMs ?? current.windowMs,
      capturePassive: incoming.capturePassive ?? current.capturePassive,
      classifierModel: incoming.classifierModel ?? current.classifierModel,
      speakerId: {
        enabled: incoming.speakerId?.enabled ?? current.speakerId.enabled,
        sameSpeakerThreshold: incoming.speakerId?.sameSpeakerThreshold ?? current.speakerId.sameSpeakerThreshold,
        knownPersonThreshold: incoming.speakerId?.knownPersonThreshold ?? current.speakerId.knownPersonThreshold,
      },
    };

    const wasEnabled = this.engagementCfg.speakerEnabled;
    this.config.voice = { ...this.config.voice, engagement: merged };
    if (merged.speakerId.enabled !== wasEnabled) {
      this.speakerId = createSpeakerIdentifier({ enabled: merged.speakerId.enabled });
    }

    try {
      this.saveConfig({ voice: this.config.voice });
    } catch (err) {
      console.error('[YURI:daemon] Failed to persist engagement config:', err);
    }
    this.send(ws, { type: 'engagement_config', config: this.publicEngagementConfig() });
  }

  /** True while a specific model is in a quota/rate-limit cooldown. */
  private isCoolingDown(model: string): boolean {
    return Date.now() < (this.modelCooldownUntil.get(model) ?? 0);
  }

  /** Longest active cooldown across all models (for the usage snapshot banner). */
  private maxCooldownUntil(): number {
    let max = 0;
    for (const t of this.modelCooldownUntil.values()) if (t > max) max = t;
    return max;
  }

  /**
   * Records a quota/rate-limit error for ONE model and pauses just that model's calls. Honors the
   * server's suggested retryDelay (clamped 30s–5min). Per-model so a classifier 429 leaves the
   * wake-word model usable (separate bucket).
   */
  private noteQuotaError(model: string, message: string): void {
    const wasCooling = this.isCoolingDown(model);
    const suggested = Number(/retryDelay"?:\s*"?(\d+)/i.exec(message)?.[1]);
    const secs = Number.isFinite(suggested) && suggested > 0 ? suggested : 60;
    const until = Date.now() + Math.min(Math.max(secs, 30), 300) * 1000;
    if (until > (this.modelCooldownUntil.get(model) ?? 0)) {
      this.modelCooldownUntil.set(model, until);
      const waitS = Math.round((until - Date.now()) / 1000);
      console.warn(`[YURI:daemon] Gemini quota/rate-limit hit on ${model} — pausing it for ~${waitS}s.`);
      // Surface to the UI only on the transition into cooldown (avoid spam).
      if (!wasCooling) {
        const daily = /PerDay|per day|free_tier/i.test(message);
        activityLog.record({
          kind: 'error',
          status: 'failed',
          title: 'Gemini quota reached',
          detail: daily
            ? `Daily free-tier limit hit on ${model}. Enable billing or wait for the daily reset — Yuri falls back to "Hey Yuri".`
            : `Rate limit hit on ${model} — paused ~${waitS}s, will resume automatically.`,
        });
      }
    }
  }

  /** Engagement config with defaults applied (config may predate this feature). */
  private get engagementCfg() {
    const e = this.config.voice?.engagement;
    return {
      gateEnabled: e?.gateEnabled !== false,
      gateMode: e?.gateMode ?? 'classifier',
      windowMs: e?.windowMs ?? 20000,
      capturePassive: e?.capturePassive ?? true,
      classifierModel: e?.classifierModel || 'gemini-2.5-flash',
      speakerEnabled: e?.speakerId?.enabled !== false,
      sameSpeakerThreshold: e?.speakerId?.sameSpeakerThreshold ?? 0.7,
      knownPersonThreshold: e?.speakerId?.knownPersonThreshold ?? 0.75,
    };
  }

  start(port?: number): void {
    const p = port ?? this.config.server.port;
    const host = this.config.server.host;

    this.wss = new WebSocketServer({ host, port: p });

    this.wss.on('listening', () => {
      console.log(`[YURI:daemon] WebSocket server listening on ${host}:${p}`);
    });

        persistentMemory.onChange = (memories) => {
      if (this.activeWs && this.activeWs.readyState === WebSocket.OPEN) {
        this.activeWs.send(JSON.stringify({ type: 'memory_sync', memories }));
      }
    };

    activityLog.onChange = (event) => {
      if (this.activeWs && this.activeWs.readyState === WebSocket.OPEN) {
        this.activeWs.send(JSON.stringify({ type: 'activity', event }));
      }
    };

    this.usageMeter.onChange = (entry) => {
      if (this.activeWs && this.activeWs.readyState === WebSocket.OPEN) {
        this.activeWs.send(JSON.stringify({ type: 'usage_update', entry }));
      }
    };

    // Poll OmniRoute account health (if configured) so the quota page can show
    // real upstream-account state alongside locally-counted Gemini usage.
    this.startOmniRoutePolling();

    this.wss.on('connection', (ws, req) => {
      // Lightweight wake-word path: no Gemini Live session, just one-shot phrase checks.
      if ((req?.url || '').includes('mode=wake')) {
        this.handleWakeConnection(ws, req);
        return;
      }

      console.log('[YURI:daemon] Client connected');
            this.activeWs = ws;
      ws.send(JSON.stringify({ type: 'memory_sync', memories: persistentMemory.getMemories() }));
      ws.send(JSON.stringify({ type: 'activity_snapshot', events: activityLog.list() }));
      this.send(ws, { type: 'mcp_servers_update', servers: this.mcpManager.getStatus() });
      this.send(ws, { type: 'project_dirs', dirs: this.config.projectDirs || [] });
      this.send(ws, { type: 'engagement_config', config: this.publicEngagementConfig() });
      this.send(ws, { type: 'usage_snapshot', snapshot: this.buildUsageSnapshot() });
      this.send(ws, { type: 'models_config', config: this.currentModelsConfig() });
      this.connectLiveSession(ws);

      ws.on('message', (data) => {
        try {
          const payload = JSON.parse(data.toString());
          this.handleMessage(ws, payload);
        } catch (err) {
          console.error('[YURI:daemon] Failed to parse message:', err);
        }
      });

      ws.on('close', () => {
        console.log('[YURI:daemon] Client disconnected');
        void this.finalizeConversation();
        this.closeSession();
        this.activeWs = null;
      });

      ws.on('error', (err) => {
        console.error('[YURI:daemon] WebSocket error:', err);
        void this.finalizeConversation();
        this.closeSession();
        this.activeWs = null;
      });
    });
  }

  /** Token counts from a @google/genai generateContent response (0 if absent). */
  private tokensOf(response: any): { tokensIn: number; tokensOut: number } {
    const m = response?.usageMetadata;
    return {
      tokensIn: Number(m?.promptTokenCount ?? 0),
      tokensOut: Number(m?.candidatesTokenCount ?? 0),
    };
  }

  /** Current global model selection (defaults applied). */
  private currentModelsConfig(): ModelsConfig {
    return this.config.models ?? DEFAULT_MODELS_CONFIG;
  }

  /**
   * Direct-Gemini client for the cheap AUDIO calls (wake-word + classifier).
   *
   * These ALWAYS use direct Gemini — never OmniRoute. They run on the response-gating critical
   * path (per utterance), and routing audio through OmniRoute measured 30–70s (timeouts) vs
   * ~3.5s direct, because OmniRoute's aggregated free accounts are slow/unreliable for audio.
   * The provider switch only re-routes the latency-tolerant roles (memory/profiles + thinker).
   */
  private getCheapAi(): GoogleGenAI {
    if (!this.wakeAi) {
      const apiKey = this.config.provider.gemini?.apiKey ?? '';
      this.wakeAi = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'yuri-daemon' } } });
    }
    return this.wakeAi;
  }

  /**
   * One cheap audio→structured-JSON call (direct Gemini). Records usage on success; throws on API
   * error so callers keep their retry/cooldown/fail-open handling. Returns parsed JSON (or null).
   */
  private async cheapAudioStructured(
    model: string,
    promptText: string,
    schema: Record<string, any>,
    wavBase64: string,
    role: 'wake' | 'classifier',
  ): Promise<any | null> {
    const response = await this.getCheapAi().models.generateContent({
      model,
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'audio/wav', data: wavBase64 } }, { text: promptText }] }],
      config: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0 },
    });
    this.usageMeter.record('gemini', model, this.tokensOf(response), role);
    return response.text ? JSON.parse(response.text) : null;
  }

  /** Apply a provider/model switch everywhere: reconfigure the thinker + rebuild the audio client. */
  private applyModelSwitch(): void {
    opencodeBrain.configure(resolveThinkerModel(this.config));
    this.wakeAi = null;
  }

  /**
   * Validate a proposed model selection. Returns an error string if invalid, else null.
   * Shared by the UI path (update_models) and the voice tool (switch_model).
   */
  private validateModelsSelection(provider: string, primaryModel: unknown): string | null {
    if (provider !== 'gemini' && provider !== 'omniroute') {
      return `Unknown provider "${provider}". Use "gemini" or "omniroute".`;
    }
    if (provider === 'omniroute' && !this.config.usage?.omniRouteUrl) {
      return 'OmniRoute is not configured (no gateway URL). Set usage.omniRouteUrl first.';
    }
    if (typeof primaryModel !== 'string' || !primaryModel.trim()) {
      return 'A non-empty primaryModel is required.';
    }
    return null;
  }

  /** Apply + persist a UI/voice-driven model switch, rebroadcast, and inform the live session. */
  private handleUpdateModels(ws: WebSocket, incoming: Partial<ModelsConfig> | undefined, session: any): void {
    if (!incoming) return;
    const current = this.currentModelsConfig();
    const merged: ModelsConfig = {
      provider: incoming.provider ?? current.provider,
      primaryModel: incoming.primaryModel ?? current.primaryModel,
    };
    const invalid = this.validateModelsSelection(merged.provider, merged.primaryModel);
    if (invalid) {
      console.warn(`[YURI:daemon] Rejected model switch: ${invalid}`);
      // Surface via the activity log (toast + modal, §7) — NOT a {type:'error'} which would
      // disconnect the session. Re-send the current config so the UI reverts its selection.
      activityLog.record({ kind: 'error', title: 'models · rejected', status: 'failed', detail: invalid });
      this.send(ws, { type: 'models_config', config: current });
      return;
    }
    this.config.models = merged;
    try {
      this.saveConfig({ models: merged });
    } catch (err) {
      console.error('[YURI:daemon] Failed to persist model config:', err);
    }
    this.applyModelSwitch();
    this.send(ws, { type: 'models_config', config: merged });
    activityLog.record({
      kind: 'system', title: 'models · switched', status: 'ok',
      detail: `${merged.provider} · ${merged.primaryModel}`,
    });
    if (session) {
      try {
        session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: `[System] Your model configuration changed — provider: ${merged.provider}, primary model: ${merged.primaryModel}. Voice and embeddings still use Gemini.` }] }],
          turnComplete: true,
        });
      } catch (e) {
        console.error('[YURI:daemon] Failed to notify live session of model change:', e);
      }
    }
  }

  /**
   * List selectable models per provider. For OmniRoute we return the models opencode actually
   * has configured (`config.providers()`), because the primary model also drives the opencode
   * thinker — which 500s on any model not in its provider config. Those are valid OmniRoute
   * models too, so the direct text/audio paths can use them. Only if opencode can't be reached
   * do we fall back to OmniRoute's live `/v1/models` list (text/audio still work; thinker may not).
   */
  private async fetchAvailableModels(): Promise<{ gemini: string[]; omniroute: string[] }> {
    const gemini = ['gemini-flash-latest', 'gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.5-pro'];
    let omniroute: string[] = [];
    if (!this.config.usage?.omniRouteUrl) return { gemini, omniroute };

    try {
      omniroute = await opencodeBrain.listProviderModels('omniroute');
    } catch (err) {
      console.error('[YURI:daemon] listProviderModels failed:', err);
    }
    if (omniroute.length > 0) return { gemini, omniroute };

    // Fallback: opencode not ready — show OmniRoute's live chat models.
    try {
      const base = this.config.usage.omniRouteUrl;
      const token = this.config.usage?.omniRouteToken;
      const res = await fetch(`${base.replace(/\/$/, '')}/v1/models`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (res.ok) {
        const json: any = await res.json();
        const data: any[] = Array.isArray(json?.data) ? json.data : [];
        omniroute = data
          .filter((m) => {
            const type = m?.type;
            const eps = m?.supported_endpoints;
            if (type === 'embedding' || type === 'audio') return false;
            if (Array.isArray(eps) && (eps.includes('embeddings') || eps.includes('audio'))) return false;
            return true;
          })
          .map((m) => String(m.id))
          .filter(Boolean);
      }
    } catch (err) {
      console.error('[YURI:daemon] fetchAvailableModels (omniroute live) failed:', err);
    }
    return { gemini, omniroute };
  }

  private async handleGetAvailableModels(ws: WebSocket): Promise<void> {
    this.send(ws, { type: 'available_models', models: await this.fetchAvailableModels() });
  }

  /**
   * Resolve the active text/reasoning provider + model from config.models (global switch).
   * Falls back to direct Gemini + the legacy memoryModel when no selection is stored, so
   * behaviour is unchanged until the operator switches providers.
   */
  private resolveTextProvider(): { provider: TextProvider; model: string } {
    const cfg = this.config.models;
    const apiKey = this.config.provider.gemini?.apiKey ?? '';
    if (cfg?.provider === 'omniroute' && this.config.usage?.omniRouteUrl) {
      return {
        provider: new OmniRouteProvider(this.config.usage.omniRouteUrl, this.config.usage.omniRouteToken),
        model: cfg.primaryModel,
      };
    }
    const model = cfg?.provider === 'gemini'
      ? cfg.primaryModel
      : (this.config.provider.gemini?.memoryModel || 'gemini-flash-latest');
    const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'yuri-daemon' } } });
    return { provider: new GeminiTextProvider(ai), model };
  }

  /** Today's full usage picture: locally-counted models + cooldown + OmniRoute health. */
  private buildUsageSnapshot(): UsageSnapshot {
    return this.usageMeter.snapshot({
      cooldownUntil: this.maxCooldownUntil(),
      omniroute: this.lastOmniRoute,
    });
  }

  /** Begin periodic OmniRoute account-health polling if a gateway URL is configured. */
  private startOmniRoutePolling(): void {
    const url = this.config.usage?.omniRouteUrl;
    if (!url || this.omniRouteTimer) return;
    void this.pollOmniRoute();
    // Every 60s — health/backoff changes slowly; this is just for display.
    this.omniRouteTimer = setInterval(() => void this.pollOmniRoute(), 60_000);
  }

  /** Fetch OmniRoute `/api/providers` and map connections to account-health entries. */
  private async pollOmniRoute(): Promise<void> {
    const base = this.config.usage?.omniRouteUrl;
    if (!base) return;
    const token = this.config.usage?.omniRouteToken;
    try {
      const res = await fetch(`${base.replace(/\/$/, '')}/api/providers`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) {
        this.lastOmniRoute = { reachable: false, accounts: [] };
        return;
      }
      const json: any = await res.json();
      const connections: any[] = Array.isArray(json?.connections) ? json.connections : [];
      const accounts: OmniRouteAccount[] = connections.map((c) => ({
        provider: String(c.provider ?? 'unknown'),
        name: String(c.name ?? c.email ?? c.id ?? ''),
        active: c.isActive !== false,
        status: String(c.testStatus ?? 'unknown'),
        backoffLevel: Number(c.backoffLevel ?? 0),
      }));
      this.lastOmniRoute = { reachable: true, accounts };
    } catch {
      this.lastOmniRoute = { reachable: false, accounts: [] };
    }
    if (this.activeWs && this.activeWs.readyState === WebSocket.OPEN) {
      this.activeWs.send(JSON.stringify({ type: 'usage_snapshot', snapshot: this.buildUsageSnapshot() }));
    }
  }

  private readYuriFile(name: string): string | undefined {
    try {
      const p = path.join(os.homedir(), '.yuri', name);
      if (fs.existsSync(p)) {
        return fs.readFileSync(p, 'utf-8');
      }
    } catch (err) {
      console.error(`[YURI:daemon] Failed to read ~/.yuri/${name}:`, err);
    }
    return undefined;
  }

  private async connectLiveSession(ws: WebSocket): Promise<void> {
    const apiKey = this.config.provider.gemini?.apiKey;
    if (!apiKey) {
      this.send(ws, { type: 'error', message: 'No Gemini API key configured' });
      return;
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'yuri-daemon' } },
    });

    const basePrompt = this.config.voice?.systemPrompt ||
      "Your name is Yuri. You are a young, confident, witty, and charming female AI assistant. " +
      "You are friendly, highly supportive, and conversational. Keep responses concise.";

    const toolDeclarations = this.toolAgent.getToolDeclarations();

    // Load layered personality files (identity/policy/playbook) and user profile.
    const identity = this.readYuriFile('identity.md');
    const policy = this.readYuriFile('policy.md');
    const playbook = this.readYuriFile('playbook.md');
    const userProfile = this.readYuriFile('user.md');

    // Start a persisted conversation and wire the recall service for this session.
    this.currentConversationId = this.conversationStore.startConversation();
    this.userTurnBuffer = '';
    this.modelTurnBuffer = '';
    // Reset engagement/speaker state for the new session. Always start DISENGAGED: the main
    // session opens on app launch (not necessarily a wake summon), so Yuri must be addressed
    // first (wake word or classifier) before she responds — otherwise she'd answer everything
    // for the opening window.
    this.engagedUntilMs = 0;
    this.engagedPersonId = undefined;
    this.currentPerson = undefined;
    this.pendingUserPersonId = null;
    this.sessionSpeakerIds = new Set();
    this.lastVideoFrame = null;
    configureRecall({
      apiKey,
      conversationStore: this.conversationStore,
      getConversationId: () => this.currentConversationId,
      onUsage: () => this.usageMeter.record('gemini', 'gemini-embedding-001', {}, 'embeddings'),
    });

    // Federated memory: preferences + open tasks/jobs injected directly into context.
    const activeMemory = buildActiveMemoryBlock(persistentMemory.getMemories());
    // Cross-session continuity: digest of recent past conversations.
    const recentConversations = buildRecentConversationsBlock(
      this.conversationStore.getRecentSummaries(5),
    );

    // Connected MCP servers context.
    const mcpServers = this.mcpManager.getStatus();
    const connectedMcpServers = mcpServers.filter(s => s.status === 'connected');
    if (connectedMcpServers.length > 0) {
      console.log(`[YURI:daemon] Connected MCP servers: ${connectedMcpServers.map(s => s.name).join(', ')}`);
    }
    let mcpContext = '';
    if (connectedMcpServers.length > 0) {
      const serverDetails = connectedMcpServers.map(s => {
        const toolNames = s.tools.map(t => t.name).join(', ') || 'none';
        return `${s.name} (${s.transport}): ${toolNames}`;
      }).join('\n');
      mcpContext = `--- CONNECTED MCP SERVERS ---\nYou have access to tools from the following external MCP servers:\n${serverDetails}\n\nWhen you use tools prefixed with "mcp_<server>_", you are calling tools on these external servers.`;
    }

    const loadedFiles = ['identity.md', 'policy.md', 'playbook.md', 'user.md']
      .filter((_, i) => [identity, policy, playbook, userProfile][i] !== undefined);
    console.log(`[YURI:daemon] Loaded personality files: ${loadedFiles.join(', ') || 'none'}`);

    const projectDirs = buildProjectDirsBlock(this.config.projectDirs || []);
    const mc = this.currentModelsConfig();
    const modelsContext = buildModelsBlock(mc.provider, mc.primaryModel);

    const systemInstruction = buildSystemInstruction({
      basePrompt,
      identity,
      policy,
      playbook,
      userProfile,
      activeMemory,
      recentConversations,
      mcpContext,
      projectDirs,
      modelsContext,
    });

    try {
      this.send(ws, { type: 'status', state: 'connecting' });

      const session = await ai.live.connect({
        model: 'gemini-3.1-flash-live-preview',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Kore' },
            },
            // Lock the output language so the model can't switch languages mid-response.
            languageCode: this.config.voice?.language || 'gu-IN',
          },
          systemInstruction,
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          // Disable Gemini's automatic VAD: the daemon decides which utterances
          // become answered turns (engagement gate) via manual activityStart/End.
          realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
          tools: toolDeclarations.length > 0 ? [{ functionDeclarations: toolDeclarations }] : undefined,
        },
        callbacks: {
          onmessage: (msg: any) => {
            try {
              const audioChunk = msg.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
              if (audioChunk) {
                this.send(ws, { type: 'audio', data: audioChunk });
              }

              if (msg.serverContent?.interrupted) {
                this.send(ws, { type: 'interrupted' });
              }

              const modelText = msg.serverContent?.outputTranscription?.text;
              if (modelText) {
                this.modelTurnBuffer += modelText;
                this.send(ws, { type: 'model_transcription', text: modelText });
              }

              const userText = msg.serverContent?.inputTranscription?.text;
              if (userText) {
                this.userTurnBuffer += userText;
                this.send(ws, { type: 'user_transcription', text: userText });
              }

              if (msg.serverContent?.turnComplete) {
                void this.flushTurn();
                this.send(ws, { type: 'status', state: 'done' });
              }

              if (msg.toolCall?.functionCalls) {
                for (const fCall of msg.toolCall.functionCalls) {
                  console.log(`[YURI:daemon] Tool call: ${fCall.name}`);
                  this.handleToolCall(ws, session, fCall);
                }
              }
            } catch (err) {
              console.error('[YURI:daemon] Error parsing Live message:', err);
            }
          },
        },
      });

      this.activeSession = session;
      // Count each Live voice session as one request against its (separate) bucket.
      this.usageMeter.record('gemini', 'gemini-3.1-flash-live-preview', {}, 'voice');
      const { getTaskScheduler } = await import('./tasks/task-scheduler');
      try {
        getTaskScheduler().setSpeakBridge((text: string) => {
          try {
            session.sendClientContent({ turns: [{ role: 'user', parts: [{ text }] }], turnComplete: true });
          } catch (e) { console.error('[YURI:daemon] speak bridge failed:', e); }
        });
      } catch { /* scheduler not ready yet */ }
      console.log('[YURI:daemon] Gemini Live session established');
      this.send(ws, { type: 'status', state: 'listening' });

      // Session lifecycle events so the Activity Log reflects what's happening
      // even before any tool fires.
      activityLog.record({ kind: 'system', title: 'session · live', status: 'ok', detail: 'Voice session connected — listening.' });
      if (connectedMcpServers.length > 0) {
        activityLog.record({
          kind: 'mcp', title: 'mcp · connected', status: 'ok',
          detail: connectedMcpServers.map((s) => s.name).join(', '),
        });
      }
    } catch (err: any) {
      console.error('[YURI:daemon] Live session failed:', err.message || err);
      this.send(ws, { type: 'error', message: `Gemini connection failed: ${err.message || err}` });
    }
  }

  /**
   * Handles a standby "wake word" connection. Unlike a normal connection this opens NO
   * Gemini Live session — it only answers one-shot "did the user say Hey Yuri?" checks on
   * short audio clips the client streams when it detects speech. This keeps client CPU and
   * Gemini usage minimal (no continuous audio, no live session while idle).
   */
  private handleWakeConnection(ws: WebSocket, req: any): void {
    const url = new URL(req.url || '', `http://${req.headers.host}`);
    const wakeEnabled = url.searchParams.get('enabled') === 'true';
    
    if (!wakeEnabled) {
      console.log('[YURI:daemon] Wake-word connection rejected: wake word is disabled');
      ws.close(4003, 'Wake word disabled');
      return;
    }

    console.log('[YURI:daemon] Wake-word client connected');
    let busy = false;

    ws.on('message', async (data) => {
      try {
        const payload = JSON.parse(data.toString());
        if (payload.type !== 'wake_check' || !payload.data) return;
        // Drop overlapping checks rather than queueing them — keeps latency and cost low.
        if (busy) return;
        busy = true;
        try {
          const detected = await this.checkWakeWord(payload.data);
          this.send(ws, { type: 'wake_result', detected });
        } finally {
          busy = false;
        }
      } catch (err) {
        console.error('[YURI:daemon] Wake check failed:', err);
      }
    });

    ws.on('close', () => console.log('[YURI:daemon] Wake-word client disconnected'));
    ws.on('error', () => {});
  }

  /**
   * Asks Gemini (a cheap one-shot generateContent call, not the Live model) whether a short
   * audio clip contains the "Hey Yuri" wake phrase. Returns false on any error so a flaky
   * network never produces a false wake.
   */
  private async checkWakeWord(base64Pcm16: string): Promise<boolean> {
    const apiKey = this.config.provider.gemini?.apiKey;
    if (!apiKey) return false;
    const model = this.config.provider.gemini?.wakeModel || 'gemini-2.5-flash-lite';
    // Quota cooldown: don't waste scarce requests while THIS model is rate-limited.
    if (this.isCoolingDown(model)) return false;

    const wavBase64 = pcm16ToWavBase64(base64Pcm16, 16000);
    const providerId = 'gemini';
    const prompt =
      'You are a strict wake-word detector. The audio is a short microphone clip. ' +
      'Respond detected=true ONLY if the speaker clearly says the wake phrase "Hey Yuri" ' +
      '(also accept very close variants: "hey yuri", "ok yuri", "okay yuri", "hello yuri", "hi yuri", "wake up yuri"). ' +
      'If you are unsure, or it is background speech/noise, respond detected=false. ' +
      'Respond ONLY with JSON {"detected": boolean}.';
    const schema = { type: 'object', properties: { detected: { type: 'boolean' } }, required: ['detected'] };
    const MAX_ATTEMPTS = 2;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const parsed = await this.cheapAudioStructured(model, prompt, schema, wavBase64, 'wake');
        return parsed?.detected === true;
      } catch (err: any) {
        const message = err?.message || String(err);
        // Quota/rate-limit (429): retrying won't help — start a cooldown and bail.
        if (/RESOURCE_EXHAUSTED|429/i.test(message)) {
          this.usageMeter.record(providerId, model, { error: true }, 'wake');
          this.noteQuotaError(model, message);
          return false;
        }
        // 503 overload is a transient spike — retry once before giving up.
        const transient = /UNAVAILABLE|503|high demand|overloaded/i.test(message);
        if (transient && attempt < MAX_ATTEMPTS) {
          await new Promise((r) => setTimeout(r, 400));
          continue;
        }
        console.error('[YURI:daemon] Wake-word model error:', message);
        return false;
      }
    }
    return false;
  }

  private async handleToolCall(ws: WebSocket, session: any, fCall: any): Promise<void> {
    const { name, args, id } = fCall;
    const isMacOSTool = !BROWSER_TOOLS.has(name);

    if (isMacOSTool) {
      const kind = name === 'think' ? 'think' : 'tool';
      activityLog.record({
        kind, title: `${kind} · ${name}`, status: 'running', refId: id,
        detail: name === 'think' ? String((args?.task ?? '')).slice(0, 120) : undefined,
      });
      this.send(ws, { type: 'backend_tool_start', call: { id, name, args: args || {} } });

      if (name === 'think') {
        // Non-blocking think: unblock the session immediately, run reasoning in background.
        // When complete, inject the result into the session so Yuri can relay it.
        session.sendToolResponse({
          functionResponses: [{
            id, name,
            response: { output: { thinking: true, message: "I've started working on that, I'll update you once I've thought it through." } },
          }],
        });
        this.send(ws, { type: 'backend_tool_end', id, success: true, result: 'Thinking started (background)' });
        activityLog.update(id, { status: 'ok', detail: 'Thinking in background, will notify when complete' });

        this.toolAgent.handleToolCall(name, args || {}).then((result) => {
          const text = result.success && result.result ? String(result.result) : (result.error || 'No answer');
          try {
            session.sendClientContent({
              turns: [{
                role: 'user',
                parts: [{ text: `[System] I finished reasoning about the task. Here's what I worked out:\n\n${text}\n\nRelay this answer to the user naturally in your own voice.` }],
              }],
              turnComplete: true,
            });
          } catch (e) {
            console.error('[YURI:daemon] Failed to deliver think result to session:', e);
          }
        }).catch((err) => {
          console.error('[YURI:daemon] Background think failed:', err);
        });
        return;
      }

      try {
        const result = await this.toolAgent.handleToolCall(name, args || {});

        activityLog.update(id, {
          status: result.success ? 'ok' : 'failed',
          detail: String(result.success ? (result.result ?? 'ok') : result.error).slice(0, 160),
        });
        this.send(ws, { type: 'backend_tool_end', id, success: result.success, result: result.success ? result.result || 'Success' : result.error });
        if (name === 'capture_screen' && result.success && result.result) {
          session.sendRealtimeInput({
            video: { data: result.result, mimeType: 'image/jpeg' },
          });
          session.sendToolResponse({
            functionResponses: [{
              id,
              name,
              response: { output: { success: true, message: 'Screen captured' } },
            }],
          });
        } else {
          session.sendToolResponse({
            functionResponses: [{ id, name, response: { output: result } }],
          });
        }
      } catch (err: any) {
        activityLog.update(id, { status: 'failed', detail: String(err.message).slice(0, 160) });
        this.send(ws, { type: 'backend_tool_end', id, success: false, result: err.message });
        session.sendToolResponse({
          functionResponses: [{ id, name, response: { output: { success: false, error: err.message } } }],
        });
      }
    } else {
      // Browser tools execute in the UI; we don't get a completion here, so
      // record a single event when dispatched (still real Yuri activity).
      const detail = args && Object.keys(args).length ? JSON.stringify(args).slice(0, 140) : undefined;
      activityLog.record({ kind: 'tool', title: `tool · ${name}`, status: 'ok', detail });
      this.send(ws, {
        type: 'tool_call',
        call: { name, args: args || {}, id },
      });
    }
  }

  private handleMessage(ws: WebSocket, payload: any): void {
    const session = this.activeSession;

    switch (payload.type) {
      case 'audio':
        if (!session) return;
        if (payload.data) {
          session.sendRealtimeInput({
            audio: { data: payload.data, mimeType: 'audio/pcm;rate=16000' },
          });
        }
        break;

      // A discrete utterance segmented client-side. The daemon decides whether
      // it's addressed to Yuri (respond) or ambient/side speech (capture only).
      case 'utterance':
        if (!session) return;
        if (payload.data) {
          void this.handleUtterance(ws, session, payload.data);
        }
        break;

      case 'video':
        if (!session) return;
        if (payload.data) {
          // Remember the latest frame so it can be bound to the next addressed
          // turn (manual activity detection means loose frames aren't tied to a turn).
          this.lastVideoFrame = payload.data;
          session.sendRealtimeInput({
            video: { data: payload.data, mimeType: 'image/jpeg' },
          });
        }
        break;

      case 'tool_response':
        if (!session) return;
        if (payload.response) {
          const { id, name, result } = payload.response;
          session.sendToolResponse({
            functionResponses: [{ id, name, response: { output: result } }],
          });
        }
        break;

      case 'get_project_dirs':
        this.send(ws, { type: 'project_dirs', dirs: this.config.projectDirs || [] });
        break;

      case 'get_usage':
        this.send(ws, { type: 'usage_snapshot', snapshot: this.buildUsageSnapshot() });
        break;

      case 'get_models_config':
        this.send(ws, { type: 'models_config', config: this.currentModelsConfig() });
        break;

      case 'get_available_models':
        void this.handleGetAvailableModels(ws);
        break;

      case 'update_models':
        this.handleUpdateModels(ws, payload.config, session);
        break;

      case 'update_project_dirs':
        this.handleUpdateProjectDirs(ws, payload.dirs, session);
        break;

      case 'get_engagement_config':
        this.send(ws, { type: 'engagement_config', config: this.publicEngagementConfig() });
        break;

      case 'update_engagement':
        this.handleUpdateEngagement(ws, payload.config);
        break;

      case 'mcp_get_servers':
        this.send(ws, { type: 'mcp_servers_update', servers: this.mcpManager.getStatus() });
        break;

      case 'mcp_add_server':
        this.handleMcpAddServer(ws, payload.config);
        break;

      case 'mcp_remove_server':
        this.handleMcpRemoveServer(ws, payload.name);
        break;

      case 'mcp_restart_server':
        this.handleMcpRestartServer(ws, payload.name);
        break;

      case 'mcp_reload':
        this.handleMcpReload(ws);
        break;

      case 'get_conversations': {
        // Lazy-fetch recent conversations + their turns for the chat history panel.
        const conversations = this.conversationStore.listConversations(20).map((c) => ({
          id: c.id,
          startedAt: c.startedAt,
          endedAt: c.endedAt,
          summary: c.summary,
          messages: this.conversationStore
            .getRecentMessages(c.id, 200)
            .filter((m) => m.role === 'user' || m.role === 'assistant')
            .map((m) => ({ role: m.role, content: m.content, ts: m.ts })),
        }));
        this.send(ws, { type: 'conversations', conversations });
        break;
      }

      default:
        console.log('[YURI:daemon] Unknown message type:', payload.type);
    }
  }

  private async handleMcpAddServer(ws: WebSocket, config: MCPServerEntry): Promise<void> {
    try {
      await this.mcpManager.addServer(config);
      // Replace any existing entry with the same name, then persist so the server
      // (incl. remote URL + headers) survives a daemon restart.
      this.config.mcpServers = [
        ...(this.config.mcpServers || []).filter((s) => s.name !== config.name),
        config,
      ];
      try { this.saveConfig({ mcpServers: this.config.mcpServers }); } catch (e) { console.error('[YURI:daemon] Failed to persist MCP servers:', e); }
      this.send(ws, { type: 'mcp_server_added', name: config.name, success: true });
      this.send(ws, { type: 'mcp_servers_update', servers: this.mcpManager.getStatus() });
    } catch (err: unknown) {
      this.send(ws, {
        type: 'mcp_server_added', name: config.name, success: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async handleMcpRemoveServer(ws: WebSocket, name: string): Promise<void> {
    try {
      await this.mcpManager.removeServer(name);
      if (this.config.mcpServers) {
        this.config.mcpServers = this.config.mcpServers.filter((s) => s.name !== name);
        try { this.saveConfig({ mcpServers: this.config.mcpServers }); } catch (e) { console.error('[YURI:daemon] Failed to persist MCP servers:', e); }
      }
      this.send(ws, { type: 'mcp_server_removed', name, success: true });
      this.send(ws, { type: 'mcp_servers_update', servers: this.mcpManager.getStatus() });
    } catch (err: unknown) {
      this.send(ws, {
        type: 'mcp_server_removed', name, success: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async handleMcpRestartServer(ws: WebSocket, name: string): Promise<void> {
    try {
      await this.mcpManager.restartServer(name);
      this.send(ws, { type: 'mcp_server_restarted', name, success: true });
      this.send(ws, { type: 'mcp_servers_update', servers: this.mcpManager.getStatus() });
    } catch (err: unknown) {
      this.send(ws, {
        type: 'mcp_server_restarted', name, success: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private async handleMcpReload(ws: WebSocket): Promise<void> {
    try {
      await this.mcpManager.stopAll();
      if (this.config.mcpServers && this.config.mcpServers.length > 0) {
        console.log(`[YURI:daemon] Reloading ${this.config.mcpServers.length} MCP servers from config...`);
        await this.mcpManager.startAll(this.config.mcpServers);
      }
      this.send(ws, { type: 'mcp_reloaded', success: true });
      this.send(ws, { type: 'mcp_servers_update', servers: this.mcpManager.getStatus() });
    } catch (err: unknown) {
      this.send(ws, {
        type: 'mcp_reloaded', success: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private send(ws: WebSocket, message: Record<string, unknown>): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  private closeSession(): void {
    import('./tasks/task-scheduler').then(m => { try { m.getTaskScheduler().setSpeakBridge(null); } catch {} }).catch(() => {});
    if (this.activeSession) {
      try { this.activeSession.close(); } catch {}
      this.activeSession = null;
    }
  }

  /**
   * Core engagement pipeline for one segmented utterance:
   *  1. identify the speaker (voice embedding → PersonStore) and classify the
   *     clip ("addressed to Yuri?") in parallel,
   *  2. switch person context if a different/new voice is heard,
   *  3. if addressed → forward audio to Live bracketed by activityStart/End so
   *     Yuri responds; otherwise capture the transcript passively (no response).
   */
  private async handleUtterance(ws: WebSocket, session: any, base64Pcm: string): Promise<void> {
    const cfg = this.engagementCfg;
    let pcm: Buffer;
    try {
      pcm = Buffer.from(base64Pcm, 'base64');
    } catch {
      return;
    }

    // Speaker embedding is local + free — always compute it when enabled.
    const embedding = cfg.speakerEnabled ? await this.speakerId.embed(pcm).catch(() => null) : null;
    // Surface (once) if speaker recognition is on but the voice model isn't usable.
    if (cfg.speakerEnabled && !this.speakerId.available && !this.speakerWarned) {
      this.speakerWarned = true;
      activityLog.record({
        kind: 'error',
        status: 'failed',
        title: 'Voice recognition unavailable',
        detail: "Speaker model failed to load — Yuri can't tell speakers apart this session. She'll still respond normally.",
      });
    }
    const personId = this.resolveSpeaker(ws, session, embedding);

    // OPEN MIC: gate disabled → respond to every utterance, no wake/classifier API call.
    if (!cfg.gateEnabled) {
      this.respondToUtterance(ws, session, base64Pcm, personId);
      return;
    }

    const now = Date.now();
    const engaged = now < this.engagedUntilMs;
    // Same speaker if: no one holds the conversation yet, we have no voiceprint
    // (can't tell people apart → assume one), or the voiceprint matches.
    const sameSpeaker = !this.engagedPersonId || !embedding || personId === this.engagedPersonId;

    // FAST PATH: mid-conversation with the same speaker → just respond. No Gemini
    // call, which saves both latency AND daily API quota.
    if (engaged && sameSpeaker) {
      this.respondToUtterance(ws, session, base64Pcm, personId);
      return;
    }

    // WAKE-WORD MODE: don't run the heavy classifier — only the wake phrase
    // re-engages Yuri. This is the cheapest, most predictable gate.
    if (cfg.gateMode === 'wakeword') {
      const detected = await this.checkWakeWord(base64Pcm);
      if (detected) {
        this.respondToUtterance(ws, session, base64Pcm, personId);
      } else {
        this.send(ws, { type: 'engagement', state: 'passive' });
      }
      return;
    }

    // CLASSIFIER MODE: decide whether this utterance is addressed to Yuri.
    // If the classifier's daily quota is exhausted, degrade to wake-word gating (a SEPARATE quota
    // bucket) instead of fail-opening on every utterance — so Yuri answers only "Hey Yuri" rather
    // than all ambient speech/silence while the classifier is down.
    if (this.isCoolingDown(cfg.classifierModel)) {
      const detected = await this.checkWakeWord(base64Pcm);
      if (detected) this.respondToUtterance(ws, session, base64Pcm, personId);
      else this.send(ws, { type: 'engagement', state: 'passive' });
      return;
    }

    const cls = await this.classifyUtterance(base64Pcm);

    // No speech recognized at all → ignore. (When the classifier errored we have
    // no transcript but must NOT drop the turn — fall through and fail open.)
    if (!cls.transcript && !cls.wakePhrase && !cls.errored) return;

    // Addressed if: the classifier was unreachable (FAIL OPEN — better to answer
    // than to go mute during an outage), explicitly woken, or judged directed at Yuri.
    const addressed = cls.errored || cls.wakePhrase || cls.addressed;
    if (cls.errored) {
      console.warn('[YURI:daemon] Classifier unavailable — responding anyway (fail-open).');
    }

    if (addressed) {
      this.respondToUtterance(ws, session, base64Pcm, personId);
      return;
    }

    // Passive: heard but not for Yuri. Surface it to the UI and (optionally) remember it.
    this.send(ws, { type: 'engagement', state: 'passive' });
    this.send(ws, { type: 'user_transcription', text: cls.transcript, passive: true });
    if (cfg.capturePassive && cls.transcript && this.currentConversationId) {
      try {
        const emb = await embedText(cls.transcript);
        this.conversationStore.addMessage(this.currentConversationId, 'user', cls.transcript, {
          embedding: emb,
          personId: personId ?? null,
          meta: { passive: true },
        });
      } catch (err) {
        console.error('[YURI:daemon] Failed to persist passive turn:', err);
      }
    }
  }

  /** Forwards an addressed utterance to Live (with current screen frame) so Yuri
   *  answers, and (re)opens the engagement window. */
  private respondToUtterance(ws: WebSocket, session: any, base64Pcm: string, personId: string | undefined): void {
    const cfg = this.engagementCfg;
    this.engagedUntilMs = Date.now() + cfg.windowMs;
    this.engagedPersonId = personId ?? this.engagedPersonId;
    this.pendingUserPersonId = personId ?? null;
    this.send(ws, { type: 'engagement', state: 'engaged' });
    try {
      // Manual turn: open activity, attach the screen the user is currently
      // showing (if any), stream the clip, close activity → Yuri answers about it.
      session.sendRealtimeInput({ activityStart: {} });
      if (this.lastVideoFrame) {
        session.sendRealtimeInput({ video: { data: this.lastVideoFrame, mimeType: 'image/jpeg' } });
      }
      session.sendRealtimeInput({ audio: { data: base64Pcm, mimeType: 'audio/pcm;rate=16000' } });
      session.sendRealtimeInput({ activityEnd: {} });
    } catch (err) {
      console.error('[YURI:daemon] Failed to forward addressed utterance:', err);
    }
  }

  /**
   * Identifies the speaker of an utterance from its voice embedding and updates
   * the current-speaker context (loading their person.md + telling Yuri mid-
   * session when the voice changes). Returns the person_id, or undefined when
   * acoustic ID is unavailable.
   */
  private resolveSpeaker(ws: WebSocket, session: any, embedding: Float32Array | null): string | undefined {
    if (!embedding) return this.currentPerson?.id;

    const cfg = this.engagementCfg;
    const { person, isNew } = this.personStore.identify(embedding, cfg.knownPersonThreshold);
    this.personStore.updateCentroid(person.id, embedding);

    // First time we've heard this voice this session → note it (diarization).
    const firstThisSession = !this.sessionSpeakerIds.has(person.id);
    if (firstThisSession) {
      this.sessionSpeakerIds.add(person.id);
      if (this.sessionSpeakerIds.size > 1) {
        activityLog.record({
          kind: 'system', title: 'speaker · new voice', status: 'ok',
          detail: `Now ${this.sessionSpeakerIds.size} distinct speakers this session.`,
        });
      }
    }

    // Switched to a different person → reload context and tell Yuri who it is now.
    if (this.currentPerson?.id !== person.id) {
      this.currentPerson = { id: person.id, displayName: person.displayName, isNew };
      const personMd = this.readPersonFile(person.id);
      const block = buildPersonBlock(this.currentPerson, personMd);
      this.send(ws, { type: 'person', id: person.id, displayName: person.displayName, isNew });
      activityLog.record({
        kind: 'system', title: 'speaker · identified', status: 'ok',
        detail: person.displayName ? `Speaking with ${person.displayName}` : 'New / unrecognized voice',
      });
      try {
        // Inject the speaker context mid-session (system instruction is fixed at connect).
        session.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: `[system] ${block}` }] }],
          turnComplete: false,
        });
      } catch (err) {
        console.error('[YURI:daemon] Failed to inject speaker context:', err);
      }
    }

    return person.id;
  }

  /**
   * One-shot classification of a short clip: transcript + whether it's addressed
   * to Yuri. Generalizes the wake-word check. Retries transient (503/429) errors.
   * On final failure it returns `errored: true` so the caller can fail OPEN
   * (respond) rather than leaving Yuri mute during a Gemini outage.
   */
  private async classifyUtterance(
    base64Pcm16: string,
  ): Promise<{ transcript: string; addressed: boolean; wakePhrase: boolean; sideConversation: boolean; errored: boolean }> {
    const empty = { transcript: '', addressed: false, wakePhrase: false, sideConversation: false, errored: false };
    const apiKey = this.config.provider.gemini?.apiKey;
    if (!apiKey) return empty;
    const model = this.engagementCfg.classifierModel;
    // Quota cooldown: skip the call and report errored. The caller (handleUtterance) degrades to
    // wake-word gating rather than blindly fail-opening on every utterance.
    if (this.isCoolingDown(model)) return { ...empty, errored: true };

    const wavBase64 = pcm16ToWavBase64(base64Pcm16, 16000);
    const providerId = 'gemini';
    const prompt =
      'The audio is a short microphone clip that may contain speech from the user, ' +
      'another person, a TV/background, or silence. Transcribe any speech, then judge ' +
      'whether it is directed at a voice assistant named "Yuri".\n' +
      '- addressed=true if the speaker is talking TO the assistant (a question, command, ' +
      'or request to Yuri), or clearly says the wake phrase "Hey Yuri".\n' +
      '- wakePhrase=true only if it contains "Hey Yuri" / "Yuri" as a direct address.\n' +
      '- sideConversation=true if it is people talking to each other, background/TV ' +
      'speech, or thinking aloud — NOT directed at the assistant.\n' +
      'If unsure, prefer addressed=false. transcript should be the verbatim speech ("" if none).\n' +
      'Respond ONLY with JSON {"transcript": string, "addressed": boolean, "wakePhrase": boolean, "sideConversation": boolean}.';
    const schema = {
      type: 'object',
      properties: {
        transcript: { type: 'string' },
        addressed: { type: 'boolean' },
        wakePhrase: { type: 'boolean' },
        sideConversation: { type: 'boolean' },
      },
      required: ['transcript', 'addressed', 'wakePhrase', 'sideConversation'],
    };
    const MAX_ATTEMPTS = 3;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const parsed = await this.cheapAudioStructured(model, prompt, schema, wavBase64, 'classifier');
        if (!parsed) return empty;
        return {
          transcript: typeof parsed.transcript === 'string' ? parsed.transcript.trim() : '',
          addressed: parsed.addressed === true,
          wakePhrase: parsed.wakePhrase === true,
          sideConversation: parsed.sideConversation === true,
          errored: false,
        };
      } catch (err: any) {
        const message = err?.message || String(err);
        // Quota/rate-limit (429): retrying won't help — start a cooldown and fail open.
        if (/RESOURCE_EXHAUSTED|429/i.test(message)) {
          this.usageMeter.record(providerId, model, { error: true }, 'classifier');
          this.noteQuotaError(model, message);
          return { ...empty, errored: true };
        }
        const transient = /UNAVAILABLE|503|high demand|overloaded/i.test(message);
        if (transient && attempt < MAX_ATTEMPTS) {
          await new Promise((r) => setTimeout(r, 350 * attempt));
          continue;
        }
        console.error(`[YURI:daemon] Utterance classify error (attempt ${attempt}/${MAX_ATTEMPTS}):`, message);
        return { ...empty, errored: true };
      }
    }
    return { ...empty, errored: true };
  }

  /** Reads a person's profile markdown from ~/.yuri/people/<id>.md (undefined if none). */
  private readPersonFile(id: string): string | undefined {
    return this.readYuriFile(path.join('people', `${id}.md`));
  }

  /** Persist the just-completed turn (user + model text) with embeddings. */
  private async flushTurn(): Promise<void> {
    const convId = this.currentConversationId;
    if (!convId) return;
    const userText = this.userTurnBuffer.trim();
    const modelText = this.modelTurnBuffer.trim();
    const personId = this.pendingUserPersonId;
    this.userTurnBuffer = '';
    this.modelTurnBuffer = '';

    try {
      if (userText) {
        const emb = await embedText(userText);
        this.conversationStore.addMessage(convId, 'user', userText, { embedding: emb, personId });
      }
      if (modelText) {
        const emb = await embedText(modelText);
        this.conversationStore.addMessage(convId, 'assistant', modelText, { embedding: emb, personId });
      }
    } catch (err) {
      console.error('[YURI:daemon] Failed to persist turn:', err);
    }
  }

  /** On disconnect: flush any pending turn, summarize, and auto-extract memory. */
  private async finalizeConversation(): Promise<void> {
    const convId = this.currentConversationId;
    if (!convId) return;
    this.currentConversationId = undefined;

    try {
      await this.flushTurn();
      const transcript = this.conversationStore.getRecentMessages(convId, 200);
      const apiKey = this.config.provider.gemini?.apiKey;
      let summary = '';
      if (apiKey && transcript.length > 0) {
        // Memory/profiles go through the globally-selected provider (Gemini or OmniRoute).
        const { provider, model } = this.resolveTextProvider();
        const onMemoryUsage = (u: { tokensIn: number; tokensOut: number }) =>
          this.usageMeter.record(provider.id, model, u, 'memory');
        const result = await extractAndStoreMemories(provider, model, transcript, onMemoryUsage);
        summary = result.summary;
        console.log(
          `[YURI:daemon] Conversation summarized; +${result.factsAdded} facts, +${result.preferencesAdded} preferences`,
        );
        await this.updatePersonProfiles(provider, model, transcript, onMemoryUsage);
      }
      this.conversationStore.endConversation(convId, summary || undefined);
    } catch (err) {
      console.error('[YURI:daemon] Failed to finalize conversation:', err);
      try { this.conversationStore.endConversation(convId); } catch {}
    }
  }

  /**
   * For each distinct person heard this session, refresh their ~/.yuri/people/<id>.md
   * profile + stored summary from the turns they spoke in. Best-effort per person.
   */
  private async updatePersonProfiles(provider: TextProvider, model: string, transcript: StoredMessage[], onUsage?: (usage: { tokensIn: number; tokensOut: number }) => void): Promise<void> {
    for (const personId of this.sessionSpeakerIds) {
      try {
        const turns = transcript.filter((m) => m.personId === personId);
        if (turns.length === 0) continue;
        const person = this.personStore.get(personId);
        if (!person) continue;
        const existingMd = this.readPersonFile(personId);
        const profile = await extractPersonProfile(provider, model, {
          displayName: person.displayName,
          personId,
          existingMd,
          transcript: turns,
        }, onUsage);
        if (!profile) continue;
        this.writeYuriFile(path.join('people', `${personId}.md`), profile.profileMd);
        if (profile.summary) this.personStore.setSummary(personId, profile.summary);
        console.log(`[YURI:daemon] Updated profile for person ${person.displayName || personId}`);
      } catch (err) {
        console.error(`[YURI:daemon] Failed to update profile for ${personId}:`, err);
      }
    }
  }

  /** Writes a file under ~/.yuri/<name>, creating parent dirs as needed. */
  private writeYuriFile(name: string, contents: string): void {
    try {
      const p = path.join(os.homedir(), '.yuri', name);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, contents, 'utf-8');
    } catch (err) {
      console.error(`[YURI:daemon] Failed to write ~/.yuri/${name}:`, err);
    }
  }

  private async handleUpdateProjectDirs(ws: WebSocket, dirs: string[], session: any): Promise<void> {
    this.config.projectDirs = dirs;

    // Persist to ~/.yuri/config.json
    try {
      this.saveConfig({ projectDirs: dirs });
    } catch (err) {
      console.error('[YURI:daemon] Failed to persist project dirs:', err);
    }

    this.send(ws, { type: 'project_dirs_updated', dirs, success: true });

    // Notify the active live session so Yuri knows about the new dirs immediately
    if (session) {
      try {
        const list = dirs.length > 0
          ? dirs.map((d) => `- ${d}`).join('\n')
          : 'None configured yet.';
        session.sendClientContent({
          turns: [{
            role: 'user',
            parts: [{ text: `[System] Your project directories have been updated:\n${list}\n\nUse listDirectory, readFile, writeFile, searchFiles, and openPath within these directories to assist the user.` }],
          }],
          turnComplete: true,
        });
      } catch (e) {
        console.error('[YURI:daemon] Failed to notify live session of project dirs:', e);
      }
    }
  }

  private saveConfig(partial: Partial<YuriConfig>): void {
    const configPath = path.join(os.homedir(), '.yuri', 'config.json');
    let existing: Record<string, unknown> = {};
    try {
      if (fs.existsSync(configPath)) {
        existing = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      }
    } catch { /* ok */ }
    const merged = { ...existing, ...partial };
    fs.writeFileSync(configPath, JSON.stringify(merged, null, 2), 'utf-8');
  }

  stop(): void {
    this.closeSession();
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
  }
}
