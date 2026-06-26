import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Modality } from '@google/genai';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import type { YuriConfig, MCPServerEntry } from '@yuri/shared-types';
import type { ToolAgent } from './agents/tool-agent';
import type { MCPServerManager } from './mcp/server-manager';
import { persistentMemory, ConversationStore } from '@yuri/memory-engine';
import { activityLog } from './activity-log';
import { buildActiveMemoryBlock, buildRecentConversationsBlock, buildProjectDirsBlock, buildSystemInstruction } from './system-instruction';
import { configureRecall, embedText } from './brain/recall';
import { extractAndStoreMemories } from './brain/extract-memory';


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
  private currentConversationId: string | undefined;
  private userTurnBuffer = '';
  private modelTurnBuffer = '';

  constructor(config: YuriConfig, toolAgent: ToolAgent, mcpManager: MCPServerManager) {
    this.config = config;
    this.toolAgent = toolAgent;
    this.mcpManager = mcpManager;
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
    configureRecall({
      apiKey,
      conversationStore: this.conversationStore,
      getConversationId: () => this.currentConversationId,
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
          },
          systemInstruction,
          inputAudioTranscription: {},
          outputAudioTranscription: {},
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

    if (!this.wakeAi) {
      this.wakeAi = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'yuri-daemon' } },
      });
    }

    const wavBase64 = pcm16ToWavBase64(base64Pcm16, 16000);
    const model = this.config.provider.gemini?.wakeModel || 'gemini-2.5-flash';
    const MAX_ATTEMPTS = 2;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        const response = await this.wakeAi.models.generateContent({
          model,
          contents: [
            {
              role: 'user',
              parts: [
                { inlineData: { mimeType: 'audio/wav', data: wavBase64 } },
                {
                  text:
                    'You are a strict wake-word detector. The audio is a short microphone clip. ' +
                    'Respond detected=true ONLY if the speaker clearly says the wake phrase "Hey Yuri" ' +
                    '(also accept very close variants: "hey yuri", "ok yuri", "okay yuri", "hello yuri", "hi yuri", "wake up yuri"). ' +
                    'If you are unsure, or it is background speech/noise, respond detected=false.',
                },
              ],
            },
          ],
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'object',
              properties: { detected: { type: 'boolean' } },
              required: ['detected'],
            },
            temperature: 0,
          },
        });

        const text = response.text;
        if (!text) return false;
        const parsed = JSON.parse(text);
        return parsed?.detected === true;
      } catch (err: any) {
        const message = err?.message || String(err);
        // 503 UNAVAILABLE / 429 spikes are transient — retry once before giving up.
        const transient = /UNAVAILABLE|503|RESOURCE_EXHAUSTED|429|high demand/i.test(message);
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

      case 'video':
        if (!session) return;
        if (payload.data) {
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

      case 'update_project_dirs':
        this.handleUpdateProjectDirs(ws, payload.dirs, session);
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
      this.config.mcpServers = [...(this.config.mcpServers || []), config];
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

  /** Persist the just-completed turn (user + model text) with embeddings. */
  private async flushTurn(): Promise<void> {
    const convId = this.currentConversationId;
    if (!convId) return;
    const userText = this.userTurnBuffer.trim();
    const modelText = this.modelTurnBuffer.trim();
    this.userTurnBuffer = '';
    this.modelTurnBuffer = '';

    try {
      if (userText) {
        const emb = await embedText(userText);
        this.conversationStore.addMessage(convId, 'user', userText, { embedding: emb });
      }
      if (modelText) {
        const emb = await embedText(modelText);
        this.conversationStore.addMessage(convId, 'assistant', modelText, { embedding: emb });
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
        const ai = new GoogleGenAI({ apiKey, httpOptions: { headers: { 'User-Agent': 'yuri-daemon' } } });
        const model = this.config.provider.gemini?.wakeModel || 'gemini-2.5-flash';
        const result = await extractAndStoreMemories(ai, model, transcript);
        summary = result.summary;
        console.log(
          `[YURI:daemon] Conversation summarized; +${result.factsAdded} facts, +${result.preferencesAdded} preferences`,
        );
      }
      this.conversationStore.endConversation(convId, summary || undefined);
    } catch (err) {
      console.error('[YURI:daemon] Failed to finalize conversation:', err);
      try { this.conversationStore.endConversation(convId); } catch {}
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
