import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { computeFbank, WESPEAKER_FBANK } from './fbank';

/**
 * The embedding model behind every voiceprint Yuri stores. Only WeSpeaker ResNet34 since
 * 2026-11-17: it beat WavLM-base-plus-sv on every measure (EER 0.5% vs 3.2% on 26
 * LibriSpeech speakers, 1.4% vs 4.4% on the 13 higher-pitched ones), at 26 MB instead of
 * 384 MB and about twice the speed. Voiceprints made by WavLM are tagged 'wavlm' (or NULL)
 * in yuri.db and are never compared with these.
 */
export type SpeakerModelId = 'resnet34';

/**
 * Produces a fixed-length "voiceprint" embedding for a short speech clip so the
 * daemon can tell speakers apart and recognise a returning person across sessions.
 * `embed` returns null when no acoustic ID is available, in which case the caller
 * keeps whoever it already believes is speaking.
 */
export interface SpeakerIdentifier {
  /** @param pcm16 little-endian 16-bit mono PCM at `sampleRate` (default 16kHz). */
  embed(pcm16: Buffer, sampleRate?: number): Promise<Float32Array | null>;
  readonly available: boolean;
  /** The model behind `embed`, stored with every voiceprint ('none' when off). */
  readonly modelId: SpeakerModelId | 'none';
  /** Fetch the model ahead of first use. False when identification is off or the
   *  model could not be loaded. */
  prefetch(): Promise<boolean>;
}

export interface SpeakerIdOptions {
  /** Directory holding a vendored model (`<dir>/speaker/<file>`); wins over cacheDir. */
  localModelPath?: string;
  /**
   * Where the downloaded model is kept (the daemon passes `~/.yuri/models`). Never
   * inside the app bundle, which is read-only once installed.
   */
  cacheDir?: string;
  /** Called while the model is fetched, 0-100, so setup can show progress. */
  onProgress?: (percent: number) => void;
}

/**
 * Minimum speech length to attempt speaker identification. Below this the embedding
 * reflects *what* was said more than *who* said it, which poisons both matching and
 * the stored voiceprints.
 */
const MIN_SECONDS_FOR_ID = 1.5;

/** L2-normalize in place so cosine similarity is a plain dot product. */
function normalize(v: Float32Array): Float32Array {
  let norm = 0;
  for (let i = 0; i < v.length; i++) norm += v[i] * v[i];
  norm = Math.sqrt(norm);
  if (norm > 0) for (let i = 0; i < v.length; i++) v[i] /= norm;
  return v;
}

/** Reinterpret a little-endian int16 PCM Buffer as an Int16Array (handles odd offsets). */
function bufferToInt16(buf: Buffer): Int16Array {
  const copy = Buffer.from(buf);
  return new Int16Array(copy.buffer, copy.byteOffset, Math.floor(copy.byteLength / 2));
}

/** No-op identifier: always returns null, so the caller keeps the current speaker. */
export class NullSpeakerIdentifier implements SpeakerIdentifier {
  readonly available = false;
  readonly modelId = 'none' as const;
  async embed(): Promise<Float32Array | null> {
    return null;
  }
  /** Nothing to fetch: with identification off there is no model to download. */
  async prefetch(): Promise<boolean> {
    return false;
  }
}

/**
 * Builds the configured identifier. Returns a Null identifier when disabled, so
 * call sites never branch on availability themselves.
 */
export function createSpeakerIdentifier(
  opts: SpeakerIdOptions & { enabled?: boolean } = {},
): SpeakerIdentifier {
  if (opts.enabled === false) return new NullSpeakerIdentifier();
  return new WespeakerSpeakerIdentifier(opts);
}

/**
 * WeSpeaker ResNet34 trained on VoxCeleb2 (6.6M params, 256-dim), 26 MB instead of
 * WavLM's 384 MB. ONNX export hosted by sherpa-onnx, pinned to one commit and checked by
 * sha256; weights CC-BY-4.0 (VoxCeleb). Runs on onnxruntime-node (N-API, so the packaged
 * daemon under Electron's Node loads it too).
 *
 * Not CAM++: on 26 LibriSpeech speakers (2026-11-17, speaker-eval) both CAM++ exports
 * scored 27–42% EER — with sherpa-onnx's own pipeline too — while this scored ~3.5%.
 */
export const RESNET34_MODEL = {
  file: 'wespeaker_en_voxceleb_resnet34.onnx',
  url: 'https://huggingface.co/csukuangfj/speaker-embedding-models/resolve/0743f301363dec56491a490f6d6cbc9d67f9a3bf/wespeaker_en_voxceleb_resnet34.onnx',
  sha256: '5ef208a9da1453335308a6b6f4e6dfbd7e183a38b604de0a57664f45d257fe94',
  bytes: 26_534_365,
};

/** Download `url` to `dest` (atomically), checking size and sha256. Throws on any mismatch. */
async function downloadVerified(url: string, dest: string, sha256: string, onProgress?: (p: number) => void): Promise<void> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const ctrl = new AbortController();
  const overall = setTimeout(() => ctrl.abort(), 10 * 60_000);
  const tmp = `${dest}.${process.pid}.part`;
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok || !res.body) throw new Error(`speaker model download failed: HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length')) || RESNET34_MODEL.bytes;
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(tmp, { mode: 0o644 });
    let got = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      got += value.length;
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()));
      onProgress?.(Math.min(99, (got / total) * 100));
    }
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    const digest = hash.digest('hex');
    if (digest !== sha256) throw new Error(`speaker model checksum mismatch (${digest.slice(0, 12)}…)`);
    fs.renameSync(tmp, dest);
    onProgress?.(100);
  } finally {
    clearTimeout(overall);
    fs.rmSync(tmp, { force: true });
  }
}

export class WespeakerSpeakerIdentifier implements SpeakerIdentifier {
  readonly modelId = 'resnet34' as const;
  private dir: string;
  private onProgress?: (percent: number) => void;
  private loadPromise: Promise<{ ort: any; session: any } | null> | null = null;
  private failed = false;

  constructor(opts: SpeakerIdOptions = {}) {
    this.dir = path.join(opts.localModelPath ?? opts.cacheDir ?? '.', 'speaker');
    this.onProgress = opts.onProgress;
  }

  get available(): boolean {
    return !this.failed;
  }

  async prefetch(): Promise<boolean> {
    return (await this.load()) !== null;
  }

  private load(): Promise<{ ort: any; session: any } | null> {
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      try {
        const file = path.join(this.dir, RESNET34_MODEL.file);
        if (!fs.existsSync(file)) {
          await downloadVerified(RESNET34_MODEL.url, file, RESNET34_MODEL.sha256, this.onProgress);
        } else {
          this.onProgress?.(100);
        }
        const ort: any = await import('onnxruntime-node');
        const session = await (ort.InferenceSession ?? ort.default.InferenceSession).create(file, { intraOpNumThreads: 1 });
        return { ort: ort.Tensor ? ort : ort.default, session };
      } catch (err) {
        console.error('[voice-engine] ResNet34 speaker model failed to load; disabling voice ID:', err);
        this.failed = true;
        return null;
      }
    })();
    return this.loadPromise;
  }

  async embed(pcm16: Buffer, sampleRate = 16000): Promise<Float32Array | null> {
    const loaded = await this.load();
    if (!loaded) return null;
    try {
      // Exactly /32768: the features scale back by 32768, as WeSpeaker's training did.
      const samples = Float32Array.from(bufferToInt16(pcm16), (x) => x / 32768);
      if (samples.length / sampleRate < MIN_SECONDS_FOR_ID) return null;
      if (sampleRate !== WESPEAKER_FBANK.sampleRate) return null;
      const { data, frames } = computeFbank(samples);
      if (frames === 0) return null;
      const out = await loaded.session.run({ feats: new loaded.ort.Tensor('float32', data, [1, frames, WESPEAKER_FBANK.numMelBins]) });
      const emb: Float32Array | undefined = out?.embs?.data;
      if (!emb || emb.length === 0) return null;
      return normalize(Float32Array.from(emb));
    } catch (err) {
      console.error('[voice-engine] ResNet34 embed failed:', err);
      return null;
    }
  }
}
