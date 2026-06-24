import { useRef, useCallback } from 'react'
import { useAudioStore } from '../stores/audio'
import { float32ToInt16 } from '../lib/audio-utils'

export function useAudioCapture(
  onAudioChunk: (chunk: ArrayBuffer) => void,
  onAudioStart?: () => void,
  onAudioStop?: () => void
) {
  const audioContextRef = useRef<AudioContext | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null)
  const processorRef = useRef<ScriptProcessorNode | null>(null)
  const isCapturingRef = useRef(false)

  const setMicActive = useAudioStore((s) => s.setMicActive)

  const startCapture = useCallback(async () => {
    if (isCapturingRef.current) return

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          sampleRate: 16000,
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      })

      streamRef.current = stream

      const audioContext = new AudioContext({ sampleRate: 16000 })
      audioContextRef.current = audioContext

      const source = audioContext.createMediaStreamSource(stream)
      sourceRef.current = source

      const processor = audioContext.createScriptProcessor(4096, 1, 1)
      processorRef.current = processor

      processor.onaudioprocess = (event) => {
        if (!isCapturingRef.current) return

        const input = event.inputBuffer.getChannelData(0)
        const int16 = float32ToInt16(input)
        onAudioChunk(int16.buffer)
      }

      source.connect(processor)
      processor.connect(audioContext.destination)

      isCapturingRef.current = true
      setMicActive(true)
      onAudioStart?.()
    } catch (error) {
      console.error('[AudioCapture] Failed to start capture:', error)
    }
  }, [onAudioChunk, onAudioStart, setMicActive])

  const stopCapture = useCallback(() => {
    if (!isCapturingRef.current) return

    isCapturingRef.current = false
    setMicActive(false)
    onAudioStop?.()

    if (processorRef.current) {
      processorRef.current.disconnect()
      processorRef.current = null
    }

    if (sourceRef.current) {
      sourceRef.current.disconnect()
      sourceRef.current = null
    }

    if (audioContextRef.current) {
      audioContextRef.current.close()
      audioContextRef.current = null
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop())
      streamRef.current = null
    }
  }, [onAudioStop, setMicActive])

  return {
    startCapture,
    stopCapture,
    isCapturing: isCapturingRef.current,
  }
}