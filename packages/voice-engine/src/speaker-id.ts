import { int16ToFloat32 } from './audio-utils';

/**
 * Produces a fixed-length "voiceprint" embedding for a short speech clip so the
 * daemon can tell speakers apart (in-session diarization) and recognize a
 * returning person across sessions (cosine match against stored centroids).
 *
 * Implementations are interchangeable behind this interface; the daemon depends
 * only on `embed()`. `embed` returns null when no acoustic ID is available, in
 * which case the caller falls back to name-based identification.
 */
export interface SpeakerIdentifier {
  /** @param pcm16 little-endian 16-bit mono PCM at `sampleRate` (default 16kHz). */
  embed(pcm16: Buffer, sampleRate?: number): Promise<Float32Array | null>;
  readonly available: boolean;
}

export interface SpeakerIdOptions {
  /**
   * transformers.js model id, or an absolute local path to a vendored model dir.
   * Defaults to a WavLM speaker-verification model.
   */
  model?: string;
  /** Directory holding vendored models; when set, remote downloads are disabled. */
  localModelPath?: string;
  /**
   * Where the downloaded model is cached.
   *
   * transformers.js defaults this to a `.cache` directory INSIDE its own
   * node_modules, which is fatal once the app is installed: everything under a
   * `.app` bundle is read-only, so the very first speaker-ID attempt failed to
   * write and voice recognition never worked in a packaged build. Point it at
   * somewhere the user owns (the daemon passes `~/.yuri/models`).
   */
  cacheDir?: string;
}

const DEFAULT_MODEL = 'Xenova/wavlm-base-plus-sv';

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

/**
 * Speaker embeddings via transformers.js (onnxruntime-web / WASM). No native
 * binary — pure npm. The model + onnxruntime are loaded lazily on first use so
 * importing this module is cheap and never throws.
 */
export class WasmSpeakerIdentifier implements SpeakerIdentifier {
  private model: string;
  private localModelPath?: string;
  private cacheDir?: string;
  private loadPromise: Promise<{ processor: any; model: any } | null> | null = null;
  private failed = false;

  constructor(opts: SpeakerIdOptions = {}) {
    this.model = opts.model ?? DEFAULT_MODEL;
    this.localModelPath = opts.localModelPath;
  }

  get available(): boolean {
    return !this.failed;
  }

  private async load(): Promise<{ processor: any; model: any } | null> {
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      try {
        const tf: any = await import('@huggingface/transformers');
        const { AutoProcessor, AutoModel, env } = tf;
        // Set BEFORE from_pretrained — transformers.js reads env at call time.
        if (this.cacheDir) env.cacheDir = this.cacheDir;
        if (this.localModelPath) {
          env.localModelPath = this.localModelPath;
          env.allowRemoteModels = false;
        }
        const processor = await AutoProcessor.from_pretrained(this.model);
        const model = await AutoModel.from_pretrained(this.model);
        return { processor, model };
      } catch (err) {
        console.error('[voice-engine] Speaker model failed to load; disabling voice ID:', err);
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
      const { processor, model } = loaded;
      // transformers.js audio models expect Float32 PCM at 16kHz.
      const float = int16ToFloat32(bufferToInt16(pcm16));

      // Speaker verification needs enough speech to be meaningful. Embeddings from
      // very short clips ("yes", "okay") are dominated by phonetic content rather
      // than voice identity — enrolling or matching on them is what made the same
      // person stop matching themselves. Skip them entirely.
      const seconds = float.length / sampleRate;
      if (seconds < MIN_SECONDS_FOR_ID) return null;
      const inputs = await processor(float, { sampling_rate: sampleRate });
      const output = await model(inputs);
      // WavLM-sv exposes `embeddings`; fall back to the first tensor otherwise.
      const tensor = output?.embeddings ?? output?.logits ?? Object.values(output ?? {})[0];
      const data: Float32Array | undefined = tensor?.data;
      if (!data || data.length === 0) return null;
      return normalize(Float32Array.from(data));
    } catch (err) {
      console.error('[voice-engine] Speaker embed failed:', err);
      return null;
    }
  }
}

/** No-op identifier: always returns null so the caller uses name-based identification. */
export class NullSpeakerIdentifier implements SpeakerIdentifier {
  readonly available = false;
  async embed(): Promise<Float32Array | null> {
    return null;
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
  return new WasmSpeakerIdentifier(opts);
}
