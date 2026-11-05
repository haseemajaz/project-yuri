import { useEffect, useRef } from 'react'
import { useAudioStore } from '../stores/audio'
import { floatToPCM16, arrayBufferToBase64 } from '../lib/audio'
import { daemonUrl } from '../lib/link'

/**
 * Offline-light "Hey Yuri" wake word.
 *
 * Replaces the old `webkitSpeechRecognition` implementation, which cannot work in
 * Electron (Chromium's Web Speech API needs Google's cloud backend + the API key baked
 * into official Chrome; in Electron it grabs the mic, instantly errors, and restarts in a
 * loop — the flickering mic indicator you saw).
 *
 * To keep the CPU footprint tiny, the heavy lifting (recognising the phrase) is done by
 * the Gemini daemon you already run — not on this machine. The renderer only:
 *   1. holds the mic and computes a cheap RMS energy level per frame (near-zero CPU),
 *   2. buffers audio while you are actually speaking,
 *   3. ships that short clip to the daemon's `?mode=wake` endpoint when you stop,
 *   4. wakes if the daemon reports the phrase was heard.
 *
 * Audio only leaves the machine in short bursts while you speak — never continuously.
 */

const SAMPLE_RATE = 16000
const FRAME_SIZE = 4096
const FRAME_MS = (FRAME_SIZE / SAMPLE_RATE) * 1000 // ~256ms
const SPEECH_RMS = 0.018 // energy above which a frame counts as speech
const PREROLL_FRAMES = 2 // ~0.5s captured before speech crosses the threshold
const SILENCE_HANGOVER_MS = 600 // trailing silence that ends an utterance
const MIN_UTTERANCE_MS = 350 // ignore blips shorter than this
const MAX_UTTERANCE_MS = 2500 // cap clip length (the phrase is short) to bound cost
const COOLDOWN_MS = 1200 // wait after a check before listening for the next utterance

export function useWakeWord(enabled: boolean, port: number, onWake: () => void) {
  const setWakeWordStatus = useAudioStore((s) => s.setWakeWordStatus)
  const setWakeWordError = useAudioStore((s) => s.setWakeWordError)

  const onWakeRef = useRef(onWake)
  onWakeRef.current = onWake

  useEffect(() => {
    if (!enabled) {
      setWakeWordStatus('idle')
      setWakeWordError(null)
      return
    }

    let cancelled = false
    let stream: MediaStream | null = null
    let audioContext: AudioContext | null = null
    let source: MediaStreamAudioSourceNode | null = null
    let processor: ScriptProcessorNode | null = null
    let ws: WebSocket | null = null

    // VAD state
    const preroll: Int16Array[] = []
    let utterance: Int16Array[] = []
    let speaking = false
    let silenceMs = 0
    let utteranceMs = 0
    let cooldownUntilMs = 0
    let clock = 0 // monotonic ms accumulated from processed frames (Date.now is unavailable concerns aside, this avoids timers)

    setWakeWordStatus('loading')
    setWakeWordError(null)

    const sendUtterance = () => {
      const frames = utterance
      utterance = []
      const total = frames.reduce((n, f) => n + f.length, 0)
      if (total === 0) return
      const merged = new Int16Array(total)
      let offset = 0
      for (const f of frames) {
        merged.set(f, offset)
        offset += f.length
      }
      const base64 = arrayBufferToBase64(merged.buffer)
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'wake_check', data: base64 }))
      }
    }

    const onFrame = (input: Float32Array) => {
      if (cancelled) return
      clock += FRAME_MS

      const pcm = floatToPCM16(input)
      let sum = 0
      for (let i = 0; i < input.length; i++) sum += input[i] * input[i]
      const rms = Math.sqrt(sum / input.length)
      const isSpeech = rms >= SPEECH_RMS

      if (clock < cooldownUntilMs) return

      if (!speaking) {
        // Maintain a short pre-roll so the start of the phrase isn't clipped.
        preroll.push(pcm)
        if (preroll.length > PREROLL_FRAMES) preroll.shift()
        if (isSpeech) {
          speaking = true
          utterance = [...preroll]
          utteranceMs = preroll.length * FRAME_MS
          preroll.length = 0
          silenceMs = 0
        }
        return
      }

      // Currently capturing an utterance.
      utterance.push(pcm)
      utteranceMs += FRAME_MS
      silenceMs = isSpeech ? 0 : silenceMs + FRAME_MS

      const ended = silenceMs >= SILENCE_HANGOVER_MS
      const tooLong = utteranceMs >= MAX_UTTERANCE_MS
      if (ended || tooLong) {
        const longEnough = utteranceMs - silenceMs >= MIN_UTTERANCE_MS
        if (longEnough) sendUtterance()
        else utterance = []
        speaking = false
        silenceMs = 0
        utteranceMs = 0
        cooldownUntilMs = clock + COOLDOWN_MS
      }
    }

    ;(async () => {
      try {
        // Lightweight WS to the daemon's wake endpoint — no Gemini Live session is opened.
        ws = new WebSocket(daemonUrl(port, { mode: 'wake', enabled: 'true' }))
        ws.onmessage = (event) => {
          if (cancelled) return
          try {
            const msg = JSON.parse(event.data)
            if (msg.type === 'wake_result' && msg.detected) {
              onWakeRef.current()
            }
          } catch {}
        }
        ws.onerror = () => {
          if (cancelled) return
          setWakeWordStatus('error')
          setWakeWordError('Wake word needs the Yuri daemon running.')
        }

        // No echo cancellation: this listener only runs while voice is off, when Yuri plays
        // nothing, so there is no echo to cancel, and Chromium's echo canceller was the
        // biggest steady cost of the always-open mic (in its audio service process). Noise
        // suppression stays: without it background noise would trip the RMS gate and send
        // more wake checks, each one a call against the wake model's daily quota.
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { sampleRate: SAMPLE_RATE, channelCount: 1, echoCancellation: false, noiseSuppression: true },
        })
        if (cancelled) return

        audioContext = new AudioContext({ sampleRate: SAMPLE_RATE })
        source = audioContext.createMediaStreamSource(stream)
        processor = audioContext.createScriptProcessor(FRAME_SIZE, 1, 1)
        processor.onaudioprocess = (e) => onFrame(e.inputBuffer.getChannelData(0))
        source.connect(processor)
        processor.connect(audioContext.destination)

        setWakeWordStatus('listening')
        setWakeWordError(null)
      } catch (error) {
        if (cancelled) return
        const message = error instanceof Error ? error.message : String(error)
        setWakeWordStatus('error')
        setWakeWordError(`Wake word failed to start: ${message}`)
      }
    })()

    return () => {
      cancelled = true
      processor?.disconnect()
      source?.disconnect()
      audioContext?.close().catch(() => {})
      stream?.getTracks().forEach((t) => t.stop())
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) ws.close()
      setWakeWordStatus('idle')
    }
  }, [enabled, port, setWakeWordStatus, setWakeWordError])
}
