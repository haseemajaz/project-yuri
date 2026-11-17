/**
 * Kaldi-compatible log mel filterbank features, the input WeSpeaker / 3D-Speaker
 * speaker-embedding models (ResNet, CAM++, ECAPA) were trained on. Ported from
 * kaldi's `compute-fbank-feats` defaults as WeSpeaker uses them: 25 ms frames, 10 ms
 * shift, snip edges, DC removal, 0.97 pre-emphasis, power spectrum, no dither, no
 * energy column, samples scaled to the int16 range, hamming window and per-clip CMN as
 * WeSpeaker's own infer_onnx.py (sherpa-onnx's defaults differ — povey, no CMN — so it is
 * no reference). Checked against kaldi-native-fbank in fbank.test.ts: the model must see
 * exactly what it was trained on, or its scores mean nothing.
 */

export interface FbankOptions {
  sampleRate: number;
  numMelBins: number;
  frameLengthMs: number;
  frameShiftMs: number;
  lowFreq: number;
  /** <= 0 is relative to Nyquist, as in kaldi. */
  highFreq: number;
  preemph: number;
  window: 'hamming' | 'povey';
  /** Subtract each bin's mean over the clip (WeSpeaker's CMN). */
  cmn: boolean;
}

export const WESPEAKER_FBANK: FbankOptions = {
  sampleRate: 16000,
  numMelBins: 80,
  frameLengthMs: 25,
  frameShiftMs: 10,
  lowFreq: 20,
  highFreq: 0,
  preemph: 0.97,
  window: 'hamming',
  cmn: true,
};

const FLT_EPSILON = 1.1920928955078125e-7;

function nextPow2(n: number): number {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/** In-place iterative radix-2 complex FFT. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len / 2;
    const ang = (-2 * Math.PI) / len;
    const wRe = Math.cos(ang);
    const wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cRe = 1;
      let cIm = 0;
      for (let k = 0; k < half; k++) {
        const aRe = re[i + k];
        const aIm = im[i + k];
        const bRe = re[i + k + half] * cRe - im[i + k + half] * cIm;
        const bIm = re[i + k + half] * cIm + im[i + k + half] * cRe;
        re[i + k] = aRe + bRe;
        im[i + k] = aIm + bIm;
        re[i + k + half] = aRe - bRe;
        im[i + k + half] = aIm - bIm;
        const nRe = cRe * wRe - cIm * wIm;
        cIm = cRe * wIm + cIm * wRe;
        cRe = nRe;
      }
    }
  }
}

const mel = (f: number) => 1127 * Math.log(1 + f / 700);

/** Triangular mel weights over FFT bins [0, paddedLen/2), as kaldi's MelBanks. */
function melBanks(opts: FbankOptions, paddedLen: number): Float64Array[] {
  const nyquist = opts.sampleRate / 2;
  const high = opts.highFreq > 0 ? opts.highFreq : nyquist + opts.highFreq;
  const numFftBins = paddedLen / 2;
  const fftBinWidth = opts.sampleRate / paddedLen;
  const melLow = mel(opts.lowFreq);
  const melDelta = (mel(high) - melLow) / (opts.numMelBins + 1);
  const banks: Float64Array[] = [];
  for (let b = 0; b < opts.numMelBins; b++) {
    const left = melLow + b * melDelta;
    const center = left + melDelta;
    const right = center + melDelta;
    const w = new Float64Array(numFftBins);
    for (let i = 0; i < numFftBins; i++) {
      const m = mel(fftBinWidth * i);
      if (m > left && m < right) w[i] = m <= center ? (m - left) / (center - left) : (right - m) / (right - center);
    }
    banks.push(w);
  }
  return banks;
}

const bankCache = new Map<string, Float64Array[]>();

/**
 * @param samples mono PCM in [-1, 1) at `opts.sampleRate`
 * @returns frames × numMelBins, row-major; no frames when the clip is shorter than one frame
 */
export function computeFbank(samples: Float32Array, opts: FbankOptions = WESPEAKER_FBANK): { data: Float32Array; frames: number } {
  const frameLen = Math.round((opts.sampleRate * opts.frameLengthMs) / 1000);
  const shift = Math.round((opts.sampleRate * opts.frameShiftMs) / 1000);
  if (samples.length < frameLen) return { data: new Float32Array(0), frames: 0 };
  const frames = 1 + Math.floor((samples.length - frameLen) / shift);
  const padded = nextPow2(frameLen);
  const key = `${opts.sampleRate}:${opts.numMelBins}:${opts.lowFreq}:${opts.highFreq}:${padded}`;
  let banks = bankCache.get(key);
  if (!banks) bankCache.set(key, (banks = melBanks(opts, padded)));

  const win = new Float64Array(frameLen);
  for (let i = 0; i < frameLen; i++) {
    const a = (2 * Math.PI * i) / (frameLen - 1);
    win[i] = opts.window === 'hamming' ? 0.54 - 0.46 * Math.cos(a) : Math.pow(0.5 - 0.5 * Math.cos(a), 0.85);
  }

  const out = new Float32Array(frames * opts.numMelBins);
  const re = new Float64Array(padded);
  const im = new Float64Array(padded);
  const power = new Float64Array(padded / 2);
  for (let f = 0; f < frames; f++) {
    re.fill(0);
    im.fill(0);
    let mean = 0;
    for (let i = 0; i < frameLen; i++) {
      re[i] = samples[f * shift + i] * 32768;
      mean += re[i];
    }
    mean /= frameLen;
    for (let i = 0; i < frameLen; i++) re[i] -= mean;
    for (let i = frameLen - 1; i > 0; i--) re[i] -= opts.preemph * re[i - 1];
    re[0] -= opts.preemph * re[0];
    for (let i = 0; i < frameLen; i++) re[i] *= win[i];
    fft(re, im);
    for (let i = 0; i < padded / 2; i++) power[i] = re[i] * re[i] + im[i] * im[i];
    for (let b = 0; b < opts.numMelBins; b++) {
      const w = banks[b];
      let e = 0;
      for (let i = 0; i < w.length; i++) if (w[i] !== 0) e += w[i] * power[i];
      out[f * opts.numMelBins + b] = Math.log(Math.max(e, FLT_EPSILON));
    }
  }

  if (opts.cmn) {
    for (let b = 0; b < opts.numMelBins; b++) {
      let m = 0;
      for (let f = 0; f < frames; f++) m += out[f * opts.numMelBins + b];
      m /= frames;
      for (let f = 0; f < frames; f++) out[f * opts.numMelBins + b] -= m;
    }
  }
  return { data: out, frames };
}
