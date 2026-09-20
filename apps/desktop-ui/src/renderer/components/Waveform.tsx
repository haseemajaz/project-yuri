import { useEffect, useRef } from 'react'
import { useConnectionStore } from '../stores/connection'
import { useAudioStore } from '../stores/audio'
import { isWindowVisible, onWindowVisibilityChange } from '../lib/visibility'

/**
 * The voice meter under the composer: layered sine waves whose amplitude is the
 * live analyser peak — her output while she speaks, the mic otherwise.
 *
 * Every colour is read from the CSS tokens at mount rather than hardcoded, so
 * the strip cannot drift from the rest of the palette the day a token changes.
 * That is also why there is no colour-per-state here: the orb carries state,
 * and a second thing shouting it in different colours was the old UI's problem.
 */
function token(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}

/** `#rrggbb` → `rgba(r,g,b,a)`. The tokens are hex; the canvas needs alpha. */
function withAlpha(hex: string, alpha: number): string {
  const h = hex.replace('#', '')
  const r = parseInt(h.slice(0, 2), 16)
  const g = parseInt(h.slice(2, 4), 16)
  const b = parseInt(h.slice(4, 6), 16)
  return `rgba(${r},${g},${b},${alpha})`
}

export default function Waveform() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rafRef = useRef(0)
  const phaseRef = useRef(0)

  const status = useConnectionStore((s) => s.status)
  const daemonState = useConnectionStore((s) => s.daemonState)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const acc = token('--acc', '#dd8a6a')
    const dim = token('--dim', '#6f6a61')

    let w = 0, h = 0
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const rect = canvas.getBoundingClientRect()
      w = rect.width
      h = rect.height
      canvas.width = Math.max(1, Math.round(w * dpr))
      canvas.height = Math.max(1, Math.round(h * dpr))
      // setTransform, not scale: scale() compounds on every resize, and the
      // wave would creep off the canvas after a few window drags.
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
    resize()
    window.addEventListener('resize', resize)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null
    ro?.observe(canvas)

    const render = () => {
      ctx.clearRect(0, 0, w, h)
      phaseRef.current += reduced ? 0.02 : 0.08

      const audio = useAudioStore.getState()
      const conn = useConnectionStore.getState()
      const live = conn.status === 'connected'
      const speaking = conn.daemonState === 'speaking'
      // Muted, the strip flatlines on purpose: it is telling the truth about
      // what is reaching Yuri, and dock.css labels it so it cannot be misread
      // as a broken meter.
      const silent = audio.micMuted && !speaking

      const data = audio.analyserData
      let peak = 0
      if (live && !silent && data.length > 0) {
        for (let i = 0; i < data.length; i++) if (data[i] > peak) peak = data[i]
      }
      const level = Math.min(1, peak / 190)

      let amplitude: number
      let waveCount: number
      let base: string
      if (!live || silent) {
        amplitude = 0.02
        waveCount = 2
        base = dim
      } else if (conn.status === 'connecting') {
        amplitude = 0.12 + Math.sin(phaseRef.current * 0.4) * 0.05
        waveCount = 3
        base = dim
      } else {
        amplitude = Math.min(1, 0.05 + level * (speaking ? 0.8 : 0.6))
        waveCount = 5
        base = acc
      }

      ctx.save()
      ctx.translate(0, h / 2)
      // Back to front, so the brightest line is drawn last and reads as the
      // near edge of a stack rather than one of five equal strokes.
      for (let i = waveCount - 1; i >= 0; i--) {
        ctx.beginPath()
        const layerSign = i % 2 === 0 ? 1 : -1
        const currentPhase = phaseRef.current * (1 - i * 0.15) * layerSign
        const waveFreq = 0.012 + i * 0.004
        const waveAmp = amplitude * (h * 0.4) * (1 - i * 0.22)

        for (let x = 0; x < w; x++) {
          // A half-sine envelope pins both ends to the centre line, so the wave
          // never appears to be cut off by the edge of the box.
          const envelope = Math.sin((x / w) * Math.PI)
          const y = Math.sin(x * waveFreq + currentPhase) * waveAmp * envelope
          if (x === 0) ctx.moveTo(x, y)
          else ctx.lineTo(x, y)
        }

        ctx.strokeStyle = withAlpha(base, Math.max(0.06, 0.85 - i * 0.19))
        ctx.lineWidth = i === 0 ? 2 : 1.1
        ctx.stroke()
      }
      ctx.restore()

      rafRef.current = requestAnimationFrame(render)
    }

    // Same reason as the orb: a never-shown window calls itself visible, so
    // `document.hidden` would leave this drawing into the tray window forever.
    const visibility = (visible: boolean) => {
      cancelAnimationFrame(rafRef.current)
      if (visible) rafRef.current = requestAnimationFrame(render)
    }
    const unsubscribe = onWindowVisibilityChange(visibility)
    if (isWindowVisible()) rafRef.current = requestAnimationFrame(render)

    return () => {
      cancelAnimationFrame(rafRef.current)
      window.removeEventListener('resize', resize)
      ro?.disconnect()
      unsubscribe()
    }
    // status/daemonState are read through getState() inside the loop; they are
    // listed so a reconnect re-reads the tokens, but the loop never restarts
    // mid-wave because of a state tick.
  }, [status, daemonState])

  return <canvas ref={canvasRef} aria-hidden="true" />
}
