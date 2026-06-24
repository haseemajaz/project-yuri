import type { ProviderConfig, ProviderState, ProviderError, VoiceProviderEventMap } from './types';

export interface SendTextOptions {
  tools?: unknown[];
  screenImage?: string;
}

export interface VoiceProvider {
  readonly name: string;
  connect(config: ProviderConfig): Promise<void>;
  disconnect(): Promise<void>;
  sendAudio(chunk: ArrayBuffer): void;
  sendText(content: string, options?: SendTextOptions): Promise<void>;
  sendToolResponse?(id: string, result: unknown): Promise<void>;
  interrupt(): void;
  on<K extends keyof VoiceProviderEventMap>(event: K, handler: VoiceProviderEventMap[K]): void;
  off<K extends keyof VoiceProviderEventMap>(event: K, handler: VoiceProviderEventMap[K]): void;
  getState(): ProviderState;
}