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
}

export class AudioStreamer {
  private audioContext: AudioContext | null = null
  private stream: MediaStream | null = null
  private source: MediaStreamAudioSourceNode | null = null
  private processor: ScriptProcessorNode | null = null
  analyser: AnalyserNode | null = null
  private amplitudeValue = 0
  private active = false
  private silenceChunks = 0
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
    this.silenceChunks = 0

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

    this.processor = this.audioContext.createScriptProcessor(4096, 1, 1)

    this.processor.onaudioprocess = (event) => {
      if (!this.active) return
      const input = event.inputBuffer.getChannelData(0)
      const rms = Math.sqrt(input.reduce((sum, v) => sum + v * v, 0) / input.length)

      if (rms < 0.003) {
        this.silenceChunks++
        if (this.silenceChunks >= 4) {
          this.onSilence?.()
        }
      } else {
        this.silenceChunks = 0
      }

      const resampled = resampleBuffer(input, 16000, 16000)
      const pcm16 = floatToPCM16(resampled)
      const base64 = arrayBufferToBase64(pcm16.buffer)
      onAudioChunk(base64)
    }

    this.source.connect(this.processor)
    this.source.connect(this.analyser)
    this.processor.connect(this.audioContext.destination)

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
