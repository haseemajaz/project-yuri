export function float32ToInt16(float32: Float32Array): Int16Array {
  const int16 = new Int16Array(float32.length)
  for (let i = 0; i < float32.length; i++) {
    const val = Math.max(-1, Math.min(1, float32[i]))
    int16[i] = val < 0 ? val * 0x8000 : val * 0x7fff
  }
  return int16
}

export function int16ToFloat32(int16: Int16Array): Float32Array {
  const float32 = new Float32Array(int16.length)
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / (int16[i] < 0 ? 0x8000 : 0x7fff)
  }
  return float32
}

export function createAudioWorkletProcessor(): string {
  return `
    class PCMProcessor extends AudioWorkletProcessor {
      process(inputs) {
        const input = inputs[0]
        if (input && input[0]) {
          const channel = input[0]
          this.port.postMessage(channel.slice(0), [channel.buffer])
        }
        return true
      }
    }
    registerProcessor('pcm-processor', PCMProcessor)
  `
}

export function getAudioWorkletBlobUrl(): string {
  const blob = new Blob([createAudioWorkletProcessor()], {
    type: 'application/javascript',
  })
  return URL.createObjectURL(blob)
}