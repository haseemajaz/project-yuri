import { useEffect, useRef } from 'react'
import { useConnectionStore } from '../stores/connection'
import { useAudioStore } from '../stores/audio'

export default function Waveform() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const animationRef = useRef<number>(0)
  const phaseRef = useRef(0)

  const status = useConnectionStore((s) => s.status)
  const daemonState = useConnectionStore((s) => s.daemonState)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = window.devicePixelRatio || 1

    const resizeCanvas = () => {
      const rect = canvas.getBoundingClientRect()
      canvas.width = rect.width * dpr
      canvas.height = rect.height * dpr
      ctx.scale(dpr, dpr)
    }

    resizeCanvas()
    window.addEventListener('resize', resizeCanvas)

    const render = () => {
      const width = canvas.width / dpr
      const height = canvas.height / dpr

      ctx.clearRect(0, 0, width, height)

      phaseRef.current += 0.08

      let amplitude = 0
      let waveCount = 4
      let colors: string[] = []

      const isConnected = status !== 'disconnected'
      const analyserData = useAudioStore.getState().analyserData

      if (!isConnected) {
        amplitude = 0.02 + Math.sin(phaseRef.current * 0.2) * 0.005
        colors = [
          'rgba(75, 85, 99, 0.4)',
          'rgba(107, 114, 128, 0.2)',
          'rgba(156, 163, 175, 0.1)',
          'rgba(255, 255, 255, 0.02)',
        ]
        waveCount = 2
      } else if (status === 'connecting') {
        amplitude = 0.15 + Math.sin(phaseRef.current * 0.4) * 0.08
        colors = [
          'rgba(245, 158, 11, 0.7)',
          'rgba(239, 68, 68, 0.4)',
          'rgba(245, 158, 11, 0.2)',
          'rgba(251, 191, 36, 0.1)',
        ]
        waveCount = 3
      } else if (daemonState === 'speaking') {
        const amp = analyserData.length > 0
          ? Math.min(1, Math.max(...analyserData) / 128)
          : 0.1 + Math.sin(phaseRef.current * 3) * 0.05
        amplitude = Math.min(1.0, 0.1 + amp * 0.8)
        colors = [
          'rgba(168, 85, 247, 0.9)',
          'rgba(236, 72, 153, 0.6)',
          'rgba(139, 92, 246, 0.4)',
          'rgba(168, 85, 247, 0.1)',
        ]
        waveCount = 5
      } else {
        const amp = analyserData.length > 0
          ? Math.min(1, Math.max(...analyserData) / 128)
          : 0.05 + Math.sin(phaseRef.current * 2) * 0.03
        amplitude = Math.min(1.0, 0.05 + amp * 0.6)
        colors = [
          'rgba(6, 182, 212, 0.8)',
          'rgba(59, 130, 246, 0.5)',
          'rgba(14, 165, 233, 0.3)',
          'rgba(6, 182, 212, 0.1)',
        ]
        waveCount = 5
      }

      ctx.save()
      ctx.translate(0, height / 2)

      for (let i = waveCount - 1; i >= 0; i--) {
        ctx.beginPath()

        const layerSign = i % 2 === 0 ? 1 : -1
        const speedMultiplier = 1.0 - i * 0.15
        const currentPhase = phaseRef.current * speedMultiplier * layerSign
        const waveFreq = 0.012 + i * 0.004
        const waveAmp = amplitude * (height * 0.4) * (1.0 - i * 0.22)

        for (let x = 0; x < width; x++) {
          const envelope = Math.sin((x / width) * Math.PI)
          const y = Math.sin(x * waveFreq + currentPhase) * waveAmp * envelope
          if (x === 0) {
            ctx.moveTo(x, y)
          } else {
            ctx.lineTo(x, y)
          }
        }

        ctx.strokeStyle = colors[i] || colors[0]
        ctx.lineWidth = i === 0 ? 2.5 : 1.2

        if (i === 0 && isConnected) {
          ctx.shadowColor = colors[0]
          ctx.shadowBlur = 12
        } else {
          ctx.shadowBlur = 0
        }

        ctx.stroke()
      }

      ctx.restore()
      animationRef.current = requestAnimationFrame(render)
    }

    render()

    return () => {
      window.removeEventListener('resize', resizeCanvas)
      cancelAnimationFrame(animationRef.current)
    }
  }, [status, daemonState])

  return (
    <div className="relative w-full h-full overflow-hidden flex items-center justify-center rounded-2xl bg-slate-950/40 border border-slate-900 shadow-inner">
      <canvas ref={canvasRef} className="w-full h-full block" />
    </div>
  )
}
