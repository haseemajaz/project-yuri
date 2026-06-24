import { useState, useRef, useEffect, useCallback } from 'react'

export function useScreenShare() {
  const [screenStream, setScreenStream] = useState<MediaStream | null>(null)
  const [screenSharingActive, setScreenSharingActive] = useState(false)
  const [screenAnalysisPaused, setScreenAnalysisPaused] = useState(false)
  const [visionProcessing, setVisionProcessing] = useState(false)

  const hiddenVideoRef = useRef<HTMLVideoElement | null>(null)
  const hiddenCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const previousImageDataRef = useRef<ImageData | null>(null)
  const streamRef = useRef<MediaStream | null>(null)

  const startScreenShare = useCallback(async () => {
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

      const track = stream.getVideoTracks()[0]
      if (track) {
        track.onended = () => {
          stopScreenShare()
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      console.error('[ScreenShare] Failed to start screen capture:', msg)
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
    hiddenVideoRef,
    hiddenCanvasRef,
    previousImageDataRef,
    startScreenShare,
    stopScreenShare,
    setScreenAnalysisPaused,
    setVisionProcessing,
  }
}
