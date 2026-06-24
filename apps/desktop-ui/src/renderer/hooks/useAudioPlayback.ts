import { useRef, useCallback } from 'react'
import { int16ToFloat32 } from '../lib/audio-utils'
import { useAudioStore } from '../stores/audio'

export function useAudioPlayback() {
  const audioContextRef = useRef<AudioContext | null>(null)
  const queueRef = useRef<AudioBuffer[]>([])
  let isPlaying = false
  let nextScheduledTime = 0

  const setPlaying = useAudioStore((s) => s.setPlaying)

  const ensureContext = useCallback(() => {
    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContext({ sampleRate: 16000 })
    }
    return audioContextRef.current
  }, [])

  const enqueueAudio = useCallback((data: ArrayBuffer) => {
    const ctx = ensureContext()
    const float32 = int16ToFloat32(new Int16Array(data))

    const audioBuffer = ctx.createBuffer(1, float32.length, 16000)
    audioBuffer.getChannelData(0).set(float32)

    queueRef.current.push(audioBuffer)

    if (!isPlaying) {
      scheduleNext()
    }
  }, [ensureContext])

  const scheduleNext = useCallback(() => {
    const ctx = audioContextRef.current
    if (!ctx || queueRef.current.length === 0) {
      isPlaying = false
      setPlaying(false)
      return
    }

    isPlaying = true
    setPlaying(true)

    const buffer = queueRef.current.shift()!
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(ctx.destination)

    const now = ctx.currentTime
    const scheduleTime = Math.max(now, nextScheduledTime)
    source.start(scheduleTime)
    nextScheduledTime = scheduleTime + buffer.duration

    source.onended = () => {
      scheduleNext()
    }
  }, [setPlaying])

  const stopPlayback = useCallback(() => {
    if (audioContextRef.current) {
      audioContextRef.current.close()
      audioContextRef.current = null
    }
    queueRef.current = []
    isPlaying = false
    nextScheduledTime = 0
    setPlaying(false)
  }, [setPlaying])

  return {
    enqueueAudio,
    stopPlayback,
    isPlaying,
  }
}