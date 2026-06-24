export interface AudioFormat {
  sampleRate: number;
  channels: number;
  bitDepth: number;
  encoding: 'pcm';
}

export const INTERNAL_AUDIO_FORMAT: AudioFormat = {
  sampleRate: 16000,
  channels: 1,
  bitDepth: 16,
  encoding: 'pcm',
};

export const GEMINI_AUDIO_FORMAT: AudioFormat = {
  sampleRate: 16000,
  channels: 1,
  bitDepth: 16,
  encoding: 'pcm',
};

export const OPENAI_AUDIO_FORMAT: AudioFormat = {
  sampleRate: 24000,
  channels: 1,
  bitDepth: 16,
  encoding: 'pcm',
};

export type AudioChunk = Int16Array | Float32Array | ArrayBuffer;

export interface AudioBuffer {
  data: Int16Array;
  format: AudioFormat;
  timestamp: number;
}

export function createAudioBuffer(data: Int16Array, format: AudioFormat = INTERNAL_AUDIO_FORMAT): AudioBuffer {
  return {
    data,
    format,
    timestamp: Date.now(),
  };
}

export function getBytesPerSample(format: AudioFormat): number {
  return format.bitDepth / 8;
}

export function getChunkSize(format: AudioFormat, durationMs: number): number {
  return Math.floor((format.sampleRate * durationMs) / 1000);
}