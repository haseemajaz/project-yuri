import { GoogleGenAI } from '@google/genai';
import type { VoiceProvider, SendTextOptions } from '../provider';
import type { ProviderConfig, ProviderState, ProviderError, ToolCallInfo, VoiceProviderEventMap } from '../types';

type Handler = (...args: unknown[]) => void;

interface ConversationContent {
  role: string;
  parts: Record<string, unknown>[];
}

export class GeminiLiveProvider implements VoiceProvider {
  readonly name = 'gemini';
  private ai: GoogleGenAI | null = null;
  private state: ProviderState = 'connecting';
  private handlers = new Map<string, Set<Handler>>();
  private config: ProviderConfig | null = null;

  private conversationHistory: ConversationContent[] = [];
  private toolCallIdMap = new Map<string, string>();

  private setState(newState: ProviderState): void {
    this.state = newState;
    this.emit('state', newState);
  }

  private emit<K extends keyof VoiceProviderEventMap>(event: K, ...args: Parameters<VoiceProviderEventMap[K]>): void {
    const handlers = this.handlers.get(event);
    if (handlers) {
      for (const handler of handlers) {
        try {
          (handler as (...args: unknown[]) => void)(...args);
        } catch (error) {
          console.error(`[Gemini] Error in ${event} handler:`, error);
        }
      }
    }
  }

  on<K extends keyof VoiceProviderEventMap>(event: K, handler: VoiceProviderEventMap[K]): void {
    if (!this.handlers.has(event)) {
      this.handlers.set(event, new Set());
    }
    this.handlers.get(event)!.add(handler as Handler);
  }

  off<K extends keyof VoiceProviderEventMap>(event: K, handler: VoiceProviderEventMap[K]): void {
    const handlers = this.handlers.get(event);
    if (handlers) {
      handlers.delete(handler as Handler);
      if (handlers.size === 0) {
        this.handlers.delete(event);
      }
    }
  }

  getState(): ProviderState {
    return this.state;
  }

  async connect(config: ProviderConfig): Promise<void> {
    this.config = config;
    this.setState('connecting');

    try {
      this.ai = new GoogleGenAI({ apiKey: config.apiKey });
      console.log('[Gemini] Using generateContent API (model: ' + config.model + ')');
      this.setState('ready');
    } catch (err) {
      const error: ProviderError = {
        code: 'CONNECTION_FAILED',
        message: `Failed to initialize: ${err instanceof Error ? err.message : String(err)}`,
        recoverable: true,
      };
      console.error('[Gemini] Init failed:', error.message);
      this.setState('error');
      this.emit('error', error);
      throw error;
    }
  }

  async sendText(content: string, options?: SendTextOptions): Promise<void> {
    if (!this.ai || !this.config) {
      console.log('[Gemini] sendText skipped: not initialized');
      return;
    }

    try {
      this.setState('processing');

      const userParts: Record<string, unknown>[] = [{ text: content }];
      if (options?.screenImage) {
        userParts.push({
          inlineData: { mimeType: 'image/jpeg', data: options.screenImage },
        });
      }

      const userContent: ConversationContent = { role: 'user', parts: userParts };
      const requestContents = [...this.conversationHistory, userContent];

      const toolsConfig = options?.tools && options.tools.length > 0
        ? [{ functionDeclarations: options.tools }]
        : undefined;

      const response = await this.ai.models.generateContentStream({
        model: this.config.model,
        contents: requestContents as [],
        config: {
          systemInstruction: this.config.systemPrompt
            ? { parts: [{ text: this.config.systemPrompt }] }
            : undefined,
          tools: toolsConfig as [],
          temperature: 1.0,
        },
      });

      let fullText = '';
      const functionCalls: Array<{ name: string; args: Record<string, unknown> }> = [];

      for await (const chunk of response) {
        const candidates = (chunk as unknown as Record<string, unknown>).candidates as Array<{
          content?: { parts?: Array<Record<string, unknown>> };
        }> | undefined;

        let chunkText = '';
        let chunkHasFunctionCall = false;

        if (candidates) {
          for (const candidate of candidates) {
            const parts = candidate.content?.parts;
            if (parts) {
              for (const part of parts) {
                if (part.text) {
                  chunkText += part.text;
                  fullText += part.text;
                }
                if (part.functionCall) {
                  chunkHasFunctionCall = true;
                  const fc = part.functionCall as { name: string; args: Record<string, unknown> };
                  functionCalls.push({ name: fc.name, args: fc.args ?? {} });
                }
              }
            }
          }
        }

        if (chunkText && !chunkHasFunctionCall) {
          this.emit('text', chunkText, true);
        }
      }

      const modelParts: Record<string, unknown>[] = [];
      if (fullText) {
        modelParts.push({ text: fullText });
      }
      for (const fc of functionCalls) {
        modelParts.push({ functionCall: { name: fc.name, args: fc.args } });
      }

      if (modelParts.length > 0) {
        this.conversationHistory.push(userContent, { role: 'model', parts: modelParts });
      }

      if (functionCalls.length > 0) {
        this.setState('listening');
        for (const fc of functionCalls) {
          const id = crypto.randomUUID();
          this.toolCallIdMap.set(id, fc.name);
          this.emit('tool_call', { id, name: fc.name, args: fc.args });
        }
      } else if (fullText) {
        this.emit('text', fullText, false);
        this.setState('listening');
      } else {
        this.setState('listening');
      }
    } catch (err) {
      console.error('[Gemini] sendText error:', err);
      const error: ProviderError = {
        code: 'API_ERROR',
        message: `Generation failed: ${err instanceof Error ? err.message : String(err)}`,
        recoverable: true,
      };
      this.emit('error', error);
      this.setState('error');
    }
  }

  async sendToolResponse(id: string, result: unknown): Promise<void> {
    if (!this.ai || !this.config) {
      console.log('[Gemini] sendToolResponse skipped: not initialized');
      return;
    }

    const functionName = this.toolCallIdMap.get(id);
    if (!functionName) {
      console.error(`[Gemini] Unknown tool call id: ${id}`);
      return;
    }

    try {
      this.setState('processing');

      const functionResponse: ConversationContent = {
        role: 'user',
        parts: [{
          functionResponse: {
            name: functionName,
            response: { result },
          },
        }],
      };

      this.conversationHistory.push(functionResponse);

      const response = await this.ai.models.generateContentStream({
        model: this.config.model,
        contents: this.conversationHistory as [],
        config: {
          systemInstruction: this.config.systemPrompt
            ? { parts: [{ text: this.config.systemPrompt }] }
            : undefined,
          temperature: 1.0,
        },
      });

      let fullText = '';
      const functionCalls: Array<{ name: string; args: Record<string, unknown> }> = [];

      for await (const chunk of response) {
        const candidates = (chunk as unknown as Record<string, unknown>).candidates as Array<{
          content?: { parts?: Array<Record<string, unknown>> };
        }> | undefined;

        let chunkText = '';
        let chunkHasFunctionCall = false;

        if (candidates) {
          for (const candidate of candidates) {
            const parts = candidate.content?.parts;
            if (parts) {
              for (const part of parts) {
                if (part.text) {
                  chunkText += part.text;
                  fullText += part.text;
                }
                if (part.functionCall) {
                  chunkHasFunctionCall = true;
                  const fc = part.functionCall as { name: string; args: Record<string, unknown> };
                  functionCalls.push({ name: fc.name, args: fc.args ?? {} });
                }
              }
            }
          }
        }

        if (chunkText && !chunkHasFunctionCall) {
          this.emit('text', chunkText, true);
        }
      }

      const modelParts: Record<string, unknown>[] = [];
      if (fullText) {
        modelParts.push({ text: fullText });
      }
      for (const fc of functionCalls) {
        modelParts.push({ functionCall: { name: fc.name, args: fc.args } });
      }

      if (modelParts.length > 0) {
        this.conversationHistory.push({ role: 'model', parts: modelParts });
      }

      if (functionCalls.length > 0) {
        this.setState('listening');
        for (const fc of functionCalls) {
          const newId = crypto.randomUUID();
          this.toolCallIdMap.set(newId, fc.name);
          this.emit('tool_call', { id: newId, name: fc.name, args: fc.args });
        }
      } else if (fullText) {
        this.emit('text', fullText, false);
        this.setState('listening');
      } else {
        this.setState('listening');
      }
    } catch (err) {
      console.error('[Gemini] sendToolResponse error:', err);
      const error: ProviderError = {
        code: 'API_ERROR',
        message: `Tool response failed: ${err instanceof Error ? err.message : String(err)}`,
        recoverable: true,
      };
      this.emit('error', error);
      this.setState('error');
    }
  }

  sendAudio(_chunk: ArrayBuffer): void {
    console.warn('[Gemini] Audio input not supported via generateContent API');
  }

  interrupt(): void {
    console.log('[Gemini] Interrupt requested (no-op for generateContent)');
  }

  async disconnect(): Promise<void> {
    this.ai = null;
    this.conversationHistory = [];
    this.toolCallIdMap.clear();
    this.setState('connecting');
  }
}
