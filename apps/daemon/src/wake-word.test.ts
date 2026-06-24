import { describe, it, expect } from 'vitest';
import { pcm16ToWavBase64 } from './server';

describe('pcm16ToWavBase64', () => {
  it('wraps PCM samples in a valid 44-byte WAV header (mono, 16-bit)', () => {
    // Two 16-bit samples = 4 bytes of PCM.
    const pcm = Buffer.from(new Int16Array([1000, -1000]).buffer);
    const wav = Buffer.from(pcm16ToWavBase64(pcm.toString('base64'), 16000), 'base64');

    expect(wav.length).toBe(44 + pcm.length);
    expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
    expect(wav.toString('ascii', 8, 12)).toBe('WAVE');
    expect(wav.toString('ascii', 12, 16)).toBe('fmt ');
    expect(wav.toString('ascii', 36, 40)).toBe('data');

    expect(wav.readUInt32LE(4)).toBe(36 + pcm.length); // RIFF chunk size
    expect(wav.readUInt16LE(20)).toBe(1); // PCM format
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    expect(wav.readUInt32LE(24)).toBe(16000); // sample rate
    expect(wav.readUInt32LE(28)).toBe(16000 * 2); // byte rate
    expect(wav.readUInt16LE(32)).toBe(2); // block align
    expect(wav.readUInt16LE(34)).toBe(16); // bits per sample
    expect(wav.readUInt32LE(40)).toBe(pcm.length); // data chunk size

    // PCM payload must be preserved byte-for-byte after the header.
    expect(wav.subarray(44).equals(pcm)).toBe(true);
  });

  it('scales the data + RIFF sizes with the sample rate and payload', () => {
    const pcm = Buffer.from(new Int16Array(160).buffer); // 320 bytes
    const wav = Buffer.from(pcm16ToWavBase64(pcm.toString('base64'), 8000), 'base64');
    expect(wav.readUInt32LE(24)).toBe(8000);
    expect(wav.readUInt32LE(40)).toBe(320);
    expect(wav.length).toBe(44 + 320);
  });
});
