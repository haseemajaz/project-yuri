import { useState, useRef, useEffect, useCallback } from 'react'

export function useScreenShare(onPermissionError?: () => void) {
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null)
  const [screenSharingActive, setScreenSharingActive] = useState(false)
  const [screenAnalysisPaused, setScreenAnalysisPaused] = useState(false)
  const [visionProcessing, setVisionProcessing] = useState(false)
  const [screenShareError, setScreenShareError] = useState<string | null>(null)

  const hiddenVideoRef = useRef<HTMLVideoElement | null>(null)
  const hiddenCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const previousImageDataRef = useRef<ImageData | null>(null)
  const streamRef = useRef<MediaStream | null>(null)

  const startScreenShare = useCallback(async () => {
    console.log('[ScreenShare] Start requested — calling getDisplayMedia…')
    setScreenShareError(null)
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: 1024, max: 1280 },
          height: { ideal: 576, max: 720 },
          frameRate: { ideal: 3, max: 5 },
        },
        audio: false,
      })

      streamRef.current = stream
      setScreenStream(stream)
      setScreenSharingActive(true)
      setScreenAnalysisPaused(false)
      console.log('[ScreenShare] Screen capture started')

      const track = stream.getVideoTracks()[0]
      if (track) {
        track.onended = () => {
          stopScreenShare()
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[ScreenShare] Failed to start screen capture:', msg)
      if (err instanceof Error && err.name === 'NotAllowedError') {
        onPermissionError?.()
      }
      // Surface it so the user isn't left wondering why nothing happened. On macOS this
      // is usually a missing Screen Recording permission (System Settings → Privacy).
      setScreenShareError(
        /denied|permission|not allowed/i.test(msg)
          ? 'Screen capture was blocked. On macOS, enable Screen Recording for Yuri in System Settings → Privacy & Security, then retry.'
          : `Couldn't start screen share: ${msg}`,
      )
    }
  }, [])

  const stopScreenShare = useCallback(() => {
    const s = streamRef.current
    if (s) {
      s.getTracks().forEach((track) => {
        try { track.stop() } catch {}
      })
    }
    streamRef.current = null
    setScreenStream(null)
    setScreenSharingActive(false)
    setScreenAnalysisPaused(false)
    setVisionProcessing(false)
    setScreenShareError(null)
    hiddenVideoRef.current = null
    hiddenCanvasRef.current = null
    previousImageDataRef.current = null
  }, [])

  useEffect(() => {
    if (screenStream) {
      const video = document.createElement('video')
      video.srcObject = screenStream
      video.muted = true
      video.playsInline = true
      video.play().catch(() => {})
      hiddenVideoRef.current = video

      const canvas = document.createElement('canvas')
      hiddenCanvasRef.current = canvas
    } else {
      hiddenVideoRef.current = null
      hiddenCanvasRef.current = null
      previousImageDataRef.current = null
    }
  }, [screenStream])

  return {
    screenStream,
    screenSharingActive,
    screenAnalysisPaused,
    visionProcessing,
    screenShareError,
    hiddenVideoRef,
    hiddenCanvasRef,
    previousImageDataRef,
    startScreenShare,
    stopScreenShare,
    setScreenAnalysisPaused,
    setVisionProcessing,
  }
}
