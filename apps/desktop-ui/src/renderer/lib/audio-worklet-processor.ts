// Runs on the audio rendering thread, not the UI thread. Loaded by AudioStreamer
// through `?worker&url`, so Vite compiles it to its own file.
//
// The ScriptProcessorNode it replaces ran on the main thread with a 4096-sample
// buffer (~256 ms at 16 kHz): every frame waited a quarter second, and a busy
// React render could make it drop audio outright. Here we post a small PCM16
// chunk the moment it fills, with the rendering thread doing the conversion.

// AudioWorkletGlobalScope is not in the DOM lib this file is checked against.
declare function registerProcessor(name: string, ctor: unknown): void
declare class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor(options?: unknown)
}

/** 512 samples = 32 ms at 16 kHz. Small enough for snappy VAD hangover, large
 *  enough that continuous streaming is ~31 messages a second, not hundreds. */
const CHUNK_SAMPLES = 512

class PcmCaptureProcessor extends AudioWorkletProcessor {
  private buf = new Int16Array(CHUNK_SAMPLES)
  private fill = 0
  private sumSq = 0

  process(inputs: Float32Array[][]): boolean {
    const channel = inputs[0]?.[0]
    // No input yet (device still opening) — stay alive.
    if (!channel) return true
    for (let i = 0; i < channel.length; i++) {
      const v = Math.max(-1, Math.min(1, channel[i]))
      this.sumSq += v * v
      this.buf[this.fill++] = v < 0 ? v * 0x8000 : v * 0x7fff
      if (this.fill === CHUNK_SAMPLES) {
        const rms = Math.sqrt(this.sumSq / CHUNK_SAMPLES)
        // Transfer, not copy: the next chunk gets a fresh buffer.
        this.port.postMessage({ pcm: this.buf.buffer, rms }, [this.buf.buffer])
        this.buf = new Int16Array(CHUNK_SAMPLES)
        this.fill = 0
        this.sumSq = 0
      }
    }
    return true
  }
}

registerProcessor('pcm-capture', PcmCaptureProcessor)

// A module, so the worklet-scope declarations above stay out of the renderer's globals.
export {}
