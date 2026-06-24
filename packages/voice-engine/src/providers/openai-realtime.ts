import WebSocket from 'ws';
import type { VoiceProvider, SendTextOptions } from '../provider';
import type { ProviderConfig, ProviderState, ProviderError, VoiceProviderEventMap } from '../types';
import { encodeBase64, decodeBase64, resample } from '../audio-utils';

type Handler = (...args: unknown[]) => void;

const INTERNAL_RATE = 16000;
const OPENAI_RATE = 24000;

export class OpenAIRealtimeProvider implements VoiceProvider {
  readonly name = 'openai';
  private ws: WebSocket | null = null;
  private state: ProviderState = 'connecting';
  private handlers = new Map<string, Set<Handler>>();
  private config: ProviderConfig | null = null;
  private audioBuffer: Uint8Array[] = [];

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
          console.error(`[OpenAI] Error in ${event} handler:`, error);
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

    const url = `wss://api.openai.com/v1/realtime?model=${config.model}`;

    return new Promise((resolve, reject) => {
      try {
        this.ws = new WebSocket(url, [], {
          headers: {
            Authorization: `Bearer ${config.apiKey}`,
            'OpenAI-Beta': 'realtime=v1',
          },
        });

        this.ws.onopen = () => {
          this.sendSessionUpdate();
          this.setState('ready');
          resolve();
        };

        this.ws.onmessage = (event) => {
          if (typeof event.data === 'string') {
            this.handleServerMessage(JSON.parse(event.data));
          }
        };

        this.ws.onerror = (err) => {
          const error: ProviderError = {
            code: 'CONNECTION_ERROR',
            message: `WebSocket error: ${err.message}`,
            recoverable: true,
          };
          this.setState('error');
          this.emit('error', error);
          reject(error);
        };

        this.ws.onclose = () => {
          if (this.state !== 'error') {
            this.setState('connecting');
          }
        };
      } catch (err) {
        const error: ProviderError = {
          code: 'CONNECTION_FAILED',
          message: `Failed to connect: ${err instanceof Error ? err.message : String(err)}`,
          recoverable: true,
        };
        this.setState('error');
        reject(error);
      }
    });
  }

  private sendSessionUpdate(): void {
    if (!this.ws || !this.config) return;

    const sessionUpdate = {
      type: 'session.update',
      session: {
        modalities: ['text', 'audio'],
        instructions: this.config.systemPrompt,
        voice: this.config.voice || 'alloy',
        input_audio_format: 'pcm16',
        output_audio_format: 'pcm16',
        input_audio_transcription: {
          enabled: true,
        },
      },
    };

    this.ws.send(JSON.stringify(sessionUpdate));
  }

  private handleServerMessage(data: Record<string, unknown>): void {
    const type = data.type as string;

    switch (type) {
      case 'error': {
        const err = data as Record<string, unknown>;
        const error: ProviderError = {
          code: 'API_ERROR',
          message: String((err.error as Record<string, string>)?.message || 'Unknown API error'),
          recoverable: false,
        };
        this.setState('error');
        this.emit('error', error);
        break;
      }

      case 'session.created': {
        break;
      }

      case 'session.updated': {
        break;
      }

      case 'response.audio.delta': {
        const delta = data as { delta?: string };
        if (delta.delta) {
          const audioData24k = decodeBase64(delta.delta);
          const int16Array = new Int16Array(audioData24k);
          const resampled = resample(int16Array, OPENAI_RATE, INTERNAL_RATE);
          this.setState('speaking');
          this.emit('audio', resampled.buffer as ArrayBuffer);
        }
        break;
      }

      case 'response.audio.done': {
        const done = data as { audio?: string };
        if (done.audio) {
          const audioData24k = decodeBase64(done.audio);
          const int16Array = new Int16Array(audioData24k);
          const resampled = resample(int16Array, OPENAI_RATE, INTERNAL_RATE);
          this.setState('speaking');
          this.emit('audio', resampled.buffer as ArrayBuffer);
        }
        break;
      }

      case 'response.audio_transcript.delta': {
        const transcript = data as { delta?: string };
        if (transcript.delta) {
          this.emit('text', transcript.delta, true);
        }
        break;
      }

      case 'response.audio_transcript.done': {
        const transcriptDone = data as { transcript?: string };
        if (transcriptDone.transcript) {
          this.emit('text', transcriptDone.transcript, false);
        }
        break;
      }

      case 'response.text.delta': {
        const textDelta = data as { delta?: string };
        if (textDelta.delta) {
          this.emit('text', textDelta.delta, true);
        }
        break;
      }

      case 'response.text.done': {
        const textDone = data as { text?: string };
        if (textDone.text) {
          this.emit('text', textDone.text, false);
        }
        break;
      }

      case 'conversation.item.created': {
        break;
      }

      case 'response.created':
      case 'response.in_progress':
      case 'response.output_item.added':
      case 'response.content_part.added':
      case 'response.content_part.done':
      case 'response.output_item.done':
      case 'response.done': {
        this.setState('processing');
        break;
      }

      case 'input_audio_buffer.speech_started': {
        this.setState('listening');
        break;
      }

      case 'input_audio_buffer.speech_stopped': {
        break;
      }

      default: {
        break;
      }
    }
  }

  sendAudio(chunk: ArrayBuffer): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const int16Array = new Int16Array(chunk);
    const resampled = resample(int16Array, INTERNAL_RATE, OPENAI_RATE);
    const base64 = encodeBase64(resampled.buffer as ArrayBuffer);

    const message = {
      type: 'input_audio_buffer.append',
      audio: base64,
    };

    this.ws.send(JSON.stringify(message));
  }

  async sendText(content: string, _options?: SendTextOptions): Promise<void> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const textMessage = {
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: content,
          },
        ],
      },
    };

    this.ws.send(JSON.stringify(textMessage));

    const responseCreate = {
      type: 'response.create',
    };

    this.ws.send(JSON.stringify(responseCreate));
  }

  interrupt(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;

    const cancel = {
      type: 'response.cancel',
    };

    this.ws.send(JSON.stringify(cancel));
  }

  async disconnect(): Promise<void> {
    if (this.ws) {
      this.ws.close(1000, 'Client disconnecting');
      this.ws = null;
    }
    this.setState('connecting');
  }
}