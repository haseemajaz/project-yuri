export type { VoiceProvider, SendTextOptions } from './provider';
export { ProviderRegistry, providerRegistry } from './provider-registry';
export { GeminiLiveProvider } from './providers/gemini-live';
export { OpenAIRealtimeProvider } from './providers/openai-realtime';
export * as audioUtils from './audio-utils';
export {
  NullSpeakerIdentifier,
  WespeakerSpeakerIdentifier,
  RESNET34_MODEL,
  createSpeakerIdentifier,
} from './speaker-id';
export type { SpeakerIdentifier, SpeakerIdOptions, SpeakerModelId } from './speaker-id';
export { computeFbank, WESPEAKER_FBANK } from './fbank';
export type { FbankOptions } from './fbank';
export type { ProviderConfig, ProviderState, ProviderError, VoiceProviderEventMap, ToolCallInfo } from './types';