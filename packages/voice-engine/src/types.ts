export interface ProviderConfig {
  apiKey: string;
  model: string;
  systemPrompt: string;
  voice?: string;
}

export type ProviderState = 'connecting' | 'ready' | 'processing' | 'speaking' | 'listening' | 'error';

export interface ProviderError {
  code: string;
  message: string;
  recoverable: boolean;
}

export interface ToolCallInfo {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export type VoiceProviderEventMap = {
  audio: (chunk: ArrayBuffer) => void;
  text: (text: string, partial: boolean) => void;
  user_transcription: (text: string) => void;
  interrupted: () => void;
  tool_call: (call: ToolCallInfo) => void;
  turn_complete: () => void;
  state: (state: ProviderState) => void;
  error: (error: ProviderError) => void;
};