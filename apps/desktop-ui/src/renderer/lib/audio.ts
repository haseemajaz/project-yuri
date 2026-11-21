import captureWorkletUrl from './audio-worklet-processor?worker&url'

const HEADPHONE_LABEL = /head(phone|set)|airpods|earpods|\bbuds|earbuds|earphone/i

/** Whether an output-device label names something worn on the head, not a speaker. */
export function isHeadphoneLabel(label: string): boolean {
  return HEADPHONE_LABEL.test(label) && !/speaker/i.test(label)
}

/**
 * Best guess at whether her voice is going to headphones. Barge-in depends on it:
 * through speakers her own voice reaches the mic and would "interrupt" her.
 * macOS gives no API for the active route, so this reads the label of the default
 * output device — labels are only populated once mic permission is granted, which
 * it is by the time anything calls this. Unknown → false (the safe answer).
 */
export async function detectHeadphones(): Promise<boolean> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    const outputs = devices.filter((d) => d.kind === 'audiooutput')
    const current = outputs.find((d) => d.deviceId === 'default') ?? outputs[0]
    return !!current && isHeadphoneLabel(current.label)
  } catch {
    return false
  }
}

export class PlaybackQueue {
  private ctx: AudioContext | null = null
  analyser: AnalyserNode | null = null
  private nextStartTime = 0
  private sources: AudioBufferSourceNode[] = []
  private gainNode: GainNode | null = null
  private _isPlaying = false

  init(ctx: AudioContext) {
    this.ctx = ctx
    this.analyser = ctx.createAnalyser()
    this.analyser.fftSize = 256
    this.gainNode = ctx.createGain()
    this.gainNode.gain.value = 1
    this.gainNode.connect(this.analyser)
    this.analyser.connect(ctx.destination)
    this.nextStartTime = ctx.currentTime
  }

  playChunk(base64Data: string) {
    if (!this.ctx || !this.gainNode) return

    const binaryStr = atob(base64Data)
    const bytes = new Uint8Array(binaryStr.length)
    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.charCodeAt(i)
    }

    const int16 = new Int16Array(bytes.buffer)
    const float32 = new Float32Array(int16.length)
    for (let i = 0; i < int16.length; i++) {
      float32[i] = int16[i] / (int16[i] < 0 ? 0x8000 : 0x7fff)
    }

    const audioBuffer = this.ctx.createBuffer(1, float32.length, 24000)
    audioBuffer.getChannelData(0).set(float32)

    const source = this.ctx.createBufferSource()
    source.buffer = audioBuffer
    source.connect(this.gainNode)

    const now = this.ctx.currentTime
    const scheduleTime = Math.max(now, this.nextStartTime)
    source.start(scheduleTime)
    this.nextStartTime = scheduleTime + audioBuffer.duration

    this.sources.push(source)
    this._isPlaying = true

    source.onended = () => {
      const idx = this.sources.indexOf(source)
      if (idx !== -1) this.sources.splice(idx, 1)
      if (this.sources.length === 0) this._isPlaying = false
    }
  }

  getAmplitude(): number {
    if (!this.analyser) return 0
    const data = new Uint8Array(this.analyser.frequencyBinCount)
    this.analyser.getByteFrequencyData(data)
    const sum = data.reduce((a, b) => a + b, 0)
    return sum / data.length / 255
  }

  stopAll() {
    for (const source of this.sources) {
      try {
        source.stop()
      } catch {}
      source.disconnect()
    }
    this.sources = []
    this.nextStartTime = this.ctx?.currentTime || 0
    this._isPlaying = false
  }

  get isPlaying() {
    return this._isPlaying
  }

  /** Stop and release the AudioContext. Voice creates a fresh queue (and
   *  context) on every Connect, so without this each Connect/Disconnect leaked
   *  one — and Chromium caps how many may be open at once. */
  close() {
    this.stopAll()
    const ctx = this.ctx
    this.ctx = null
    try { this.gainNode?.disconnect() } catch {}
    try { this.analyser?.disconnect() } catch {}
    this.gainNode = null
    this.analyser = null
    if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => {})
  }
}

/** Samples per chunk the capture worklet posts (see audio-worklet-processor.ts). */
export const CAPTURE_CHUNK_SAMPLES = 512

export class AudioStreamer {
  private audioContext: AudioContext | null = null
  private stream: MediaStream | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private processor: AudioWorkletNode | null = null
  analyser: AnalyserNode | null = null
  private amplitudeValue = 0
  private active = false
  private silenceMs = 0
  private onSilence: (() => void) | null = null

  async start(
    onAudioChunk: (base64: string) => void,
    options?: {
      echoCancellation?: boolean
      noiseSuppression?: boolean
      autoGainControl?: boolean
      onSilence?: () => void
    }
  ) {
    this.onSilence = options?.onSilence ?? null
    this.silenceMs = 0

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        sampleRate: 16000,
        channelCount: 1,
        echoCancellation: options?.echoCancellation ?? true,
        noiseSuppression: options?.noiseSuppression ?? true,
        autoGainControl: options?.autoGainControl ?? true,
      },
    })

    this.stream = stream
    this.audioContext = new AudioContext({ sampleRate: 16000 })
    this.source = this.audioContext.createMediaStreamSource(stream)

    this.analyser = this.audioContext.createAnalyser()
    this.analyser.fftSize = 256

    // Capture runs on the audio thread; we only receive finished PCM16 chunks.
    await this.audioContext.audioWorklet.addModule(captureWorkletUrl)
    this.processor = new AudioWorkletNode(this.audioContext, 'pcm-capture', {
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 1,
    })

    const chunkMs = (CAPTURE_CHUNK_SAMPLES / 16000) * 1000
    this.processor.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; rms: number }>) => {
      if (!this.active) return
      const { pcm, rms } = event.data

      if (rms < 0.003) {
        this.silenceMs += chunkMs
        // ~1 s of silence, as the old 4 × 4096-sample check measured it.
        if (this.silenceMs >= 1000) this.onSilence?.()
      } else {
        this.silenceMs = 0
      }

      onAudioChunk(arrayBufferToBase64(pcm))
    }

    this.source.connect(this.processor)
    this.source.connect(this.analyser)

    this.active = true

    const updateAmplitude = () => {
      if (!this.active || !this.analyser) return
      const data = new Uint8Array(this.analyser.frequencyBinCount)
      this.analyser.getByteFrequencyData(data)
      this.amplitudeValue = data.reduce((a, b) => a + b, 0) / data.length / 255
      if (this.active) requestAnimationFrame(updateAmplitude)
    }
    updateAmplitude()
  }

  getAmplitude(): number {
    return this.amplitudeValue
  }

  stop() {
    this.active = false
    if (this.processor) {
      this.processor.port.onmessage = null
      this.processor.disconnect()
      this.processor = null
    }
    if (this.source) {
      this.source.disconnect()
      this.source = null
    }
    if (this.analyser) {
      this.analyser.disconnect()
      this.analyser = null
    }
    if (this.audioContext) {
      this.audioContext.close()
      this.audioContext = null
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop())
      this.stream = null
    }
    this.amplitudeValue = 0
    this.onSilence = null
  }
}

/**
 * Segments a stream of base64 PCM16 frames into discrete utterances using cheap
 * RMS voice-activity detection (same approach as the wake-word path). Feed it
 * the frames AudioStreamer already produces; it calls `onUtterance` with the
 * concatenated base64 PCM16 clip each time someone finishes speaking.
 *
 * This is what lets the daemon gate responses per-utterance ("is this for Yuri?")
 * instead of streaming continuous audio that Gemini would auto-answer.
 */
export interface UtteranceMeta {
  /**
   * Some of the clip was captured while her own voice was playing. Through speakers
   * that means it holds her voice (all of it, or mixed under a barge-in), so the
   * daemon must not identify a speaker from it. Learned 2026-11-21: with barge-in
   * "Always" on speakers, her announcements became two new "people".
   */
  herVoice: boolean
}

export class UtteranceSegmenter {
  private readonly frameMs: number
  // VAD tunables (mirror useWakeWord).
  private readonly speechRms = 0.018
  /** Kept in ms, not frames: frames shrank 8× with the worklet, and two of the
   *  old 256 ms frames is the onset padding the classifier was tuned against. */
  private readonly prerollFrames: number
  private readonly silenceHangoverMs = 600
  private readonly minUtteranceMs = 350
  /** Voiced audio an utterance must actually contain. minUtteranceMs alone counts
   *  the pre-roll, so after any silence a single keystroke or tap passed it — and
   *  the near-silent clip it produced came back from Gemini's ASR as a stock
   *  hallucination ("I'm going to go to the store."), which she then answered. */
  private readonly minVoicedMs = 150
  private readonly maxUtteranceMs = 15000

  private preroll: Int16Array[] = []
  /** Per pre-roll frame: captured while her voice was playing. */
  private prerollHers: boolean[] = []
  private utterance: Int16Array[] = []
  /** Some frame of this utterance (pre-roll included) was captured while she spoke. */
  private utteranceHers = false
  private speaking = false
  private silenceMs = 0
  private utteranceMs = 0

  /**
   * Called once per utterance, as soon as it has ~200 ms of voiced audio — well
   * before it ends. The barge-in signal: a single loud frame (a key click, a cough)
   * must not cut her off, so it waits for something that sounds like speech.
   */
  onSpeechStart: (() => void) | null = null
  private readonly bargeInVoicedMs = 200
  private voicedMs = 0
  private speechAnnounced = false

  constructor(
    private onUtterance: (base64Pcm16: string, meta: UtteranceMeta) => void,
    frameSize = CAPTURE_CHUNK_SAMPLES,
    sampleRate = 16000,
  ) {
    this.frameMs = (frameSize / sampleRate) * 1000
    this.prerollFrames = Math.max(1, Math.round(512 / this.frameMs))
  }

  /**
   * Feed one base64-encoded PCM16 frame (as emitted by AudioStreamer).
   * `herVoice`: her playback was audible when this frame was captured.
   */
  push(base64Frame: string, herVoice = false): void {
    const pcm = base64ToInt16(base64Frame)
    if (pcm.length === 0) return

    let sum = 0
    for (let i = 0; i < pcm.length; i++) {
      const v = pcm[i] / 32768
      sum += v * v
    }
    const rms = Math.sqrt(sum / pcm.length)
    const isSpeech = rms >= this.speechRms

    if (!this.speaking) {
      this.preroll.push(pcm)
      this.prerollHers.push(herVoice)
      if (this.preroll.length > this.prerollFrames) {
        this.preroll.shift()
        this.prerollHers.shift()
      }
      if (isSpeech) {
        this.speaking = true
        this.utterance = [...this.preroll]
        this.utteranceHers = this.prerollHers.some(Boolean)
        this.utteranceMs = this.preroll.length * this.frameMs
        this.preroll.length = 0
        this.prerollHers.length = 0
        this.silenceMs = 0
        this.voicedMs = this.frameMs
        this.speechAnnounced = false
      }
      return
    }

    this.utterance.push(pcm)
    if (herVoice) this.utteranceHers = true
    this.utteranceMs += this.frameMs
    this.silenceMs = isSpeech ? 0 : this.silenceMs + this.frameMs
    if (isSpeech) this.voicedMs += this.frameMs
    if (!this.speechAnnounced && this.voicedMs >= this.bargeInVoicedMs) {
      this.speechAnnounced = true
      this.onSpeechStart?.()
    }

    const ended = this.silenceMs >= this.silenceHangoverMs
    const tooLong = this.utteranceMs >= this.maxUtteranceMs
    if (ended || tooLong) {
      const longEnough = this.utteranceMs - this.silenceMs >= this.minUtteranceMs
      const voicedEnough = this.voicedMs >= this.minVoicedMs
      if (longEnough && voicedEnough) this.flush()
      this.utterance = []
      this.utteranceHers = false
      this.speaking = false
      this.silenceMs = 0
      this.utteranceMs = 0
    }
  }

  private flush(): void {
    const total = this.utterance.reduce((n, f) => n + f.length, 0)
    if (total === 0) return
    const merged = new Int16Array(total)
    let offset = 0
    for (const f of this.utterance) {
      merged.set(f, offset)
      offset += f.length
    }
    this.onUtterance(arrayBufferToBase64(merged.buffer), { herVoice: this.utteranceHers })
  }

  /** Drop any in-progress utterance (e.g. on disconnect). */
  reset(): void {
    this.preroll = []
    this.prerollHers = []
    this.utterance = []
    this.utteranceHers = false
    this.speaking = false
    this.silenceMs = 0
    this.utteranceMs = 0
    this.voicedMs = 0
    this.speechAnnounced = false
  }
}

export function base64ToInt16(base64: string): Int16Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2))
}

export function floatToPCM16(float32: Float32Array): Int16Array {
  const int16 = new Int16Array(float32.length)
  for (let i = 0; i < float32.length; i++) {
    const val = Math.max(-1, Math.min(1, float32[i]))
    int16[i] = val < 0 ? val * 0x8000 : val * 0x7fff
  }
  return int16
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary)
}

export function resampleBuffer(
  input: Float32Array,
  inputSampleRate: number,
  outputSampleRate: number
): Float32Array {
  if (inputSampleRate === outputSampleRate) return input
  const ratio = inputSampleRate / outputSampleRate
  const outputLength = Math.round(input.length / ratio)
  const output = new Float32Array(outputLength)
  for (let i = 0; i < outputLength; i++) {
    const idx = i * ratio
    const low = Math.floor(idx)
    const high = Math.min(low + 1, input.length - 1)
    const frac = idx - low
    output[i] = input[low] * (1 - frac) + input[high] * frac
  }
  return output
}
