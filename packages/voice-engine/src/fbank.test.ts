import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeFbank, WESPEAKER_FBANK } from './fbank';

const here = path.dirname(fileURLToPath(import.meta.url));
const knf = JSON.parse(fs.readFileSync(path.join(here, '__fixtures__', 'fbank-knf.json'), 'utf8')) as {
  frames: number;
  rows: Record<string, number[]>;
};

// The same signal the fixture was computed from (see its `source`).
function signal(): Float32Array {
  const x = new Float32Array(8000);
  for (let i = 0; i < x.length; i++) {
    x[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / 16000)
      + 0.2 * Math.sin((2 * Math.PI * 1234 * i) / 16000)
      + 0.05 * Math.sin((2 * Math.PI * 3100 * i) / 16000)
      + (0.01 * (((i * 7919) % 101) - 50)) / 50;
  }
  return x;
}

describe('computeFbank', () => {
  it('matches kaldi-native-fbank with WeSpeaker settings', () => {
    const { data, frames } = computeFbank(signal(), { ...WESPEAKER_FBANK, cmn: false });
    expect(frames).toBe(knf.frames);
    for (const [row, ref] of Object.entries(knf.rows)) {
      const got = data.subarray(Number(row) * 80, Number(row) * 80 + 80);
      for (let b = 0; b < 80; b++) expect(got[b]).toBeCloseTo(ref[b], 2);
    }
  });

  it('subtracts each bin\'s mean with CMN on', () => {
    const { data, frames } = computeFbank(signal());
    for (let b = 0; b < 80; b++) {
      let m = 0;
      for (let f = 0; f < frames; f++) m += data[f * 80 + b];
      expect(Math.abs(m / frames)).toBeLessThan(1e-4);
    }
  });

  it('returns no frames for a clip shorter than one frame', () => {
    expect(computeFbank(new Float32Array(100)).frames).toBe(0);
  });
});
