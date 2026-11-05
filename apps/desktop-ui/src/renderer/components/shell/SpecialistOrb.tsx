import { useEffect, useRef } from 'react'
import { ORB_MAX_DPR } from '../../lib/orb'
import { createOrbRenderer } from '../../lib/orb-render'
import {
  MINI_ORB_POINTS, MINI_ORB_POINTS_REDUCED, orbStateForTone, type RunTone,
} from '../../lib/specialist-orb'
import { subscribeOrbTick } from '../../lib/orb-ticker'

const prefersReduced = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

/**
 * A specialist (or one of Yuri's runs) as a small orb: Yuri's particle renderer in its own colour. `hue` unset
 * draws in Yuri's own state colours, for her runs that are not a specialist's.
 *
 * Cleared, not faded, each frame: it sits on cards and panels whose background is not the page's `--bg`, and a
 * fade toward the wrong colour would leave a visible square.
 */
export default function SpecialistOrb({ hue, tone, size, className }: {
  hue?: string
  tone: RunTone
  size: number
  className?: string
}) {
  const cvRef = useRef<HTMLCanvasElement>(null)
  // Read by the frame callback, so a tone or colour change morphs the running orb instead of rebuilding it.
  const live = useRef({ hue, tone })
  live.current = { hue, tone }
  // Set only under reduced motion: the still to redraw when the tone or colour changes.
  const redrawStill = useRef<(() => void) | null>(null)

  // Keep the renderer instance persistent across size / resolution changes
  const orbRef = useRef<ReturnType<typeof createOrbRenderer> | null>(null)
  // Keep track of the current size for resize and tick draws
  const sizeRef = useRef(size)
  sizeRef.current = size

  // Setup renderer and ticker/intersection observer once per mount (or if prefers-reduced-motion changes)
  useEffect(() => {
    const cv = cvRef.current
    if (!cv) return
    const reduced = prefersReduced()
    if (!orbRef.current) {
      orbRef.current = createOrbRenderer(reduced ? MINI_ORB_POINTS_REDUCED : MINI_ORB_POINTS)
    }
    const orb = orbRef.current

    const applyScaleAndSize = () => {
      const cx = cv.getContext('2d')
      if (!cx) return
      const currentSize = sizeRef.current
      const dpr = Math.min(window.devicePixelRatio || 1, ORB_MAX_DPR)
      cv.width = Math.round(currentSize * dpr)
      cv.height = Math.round(currentSize * dpr)
      cx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }

    applyScaleAndSize()

    const draw = (t: number, dtFrames: number) => {
      const cx = cv.getContext('2d')
      if (!cx) return
      const currentSize = sizeRef.current
      cx.clearRect(0, 0, currentSize, currentSize)
      orb.draw(cx, {
        x: currentSize / 2, y: currentSize / 2, r: currentSize * 0.4,
        state: orbStateForTone(live.current.tone), amp: 0, t, dtFrames, muted: false, hue: live.current.hue,
      })
    }

    // Resolution change listener: matchMedia for current dppx, re-arming on each change
    let mediaQuery: MediaQueryList | null = null
    let activeHandler: (() => void) | null = null
    const attachMediaListener = () => {
      if (typeof window === 'undefined' || !window.matchMedia) return
      const currentDpr = window.devicePixelRatio || 1
      mediaQuery = window.matchMedia(`(resolution: ${currentDpr}dppx)`)
      const handleChange = () => {
        applyScaleAndSize()
        if (reduced) {
          draw(0, 120)
        }
        if (mediaQuery && activeHandler) {
          mediaQuery.removeEventListener('change', activeHandler)
        }
        attachMediaListener()
      }
      activeHandler = handleChange
      mediaQuery.addEventListener('change', handleChange)
    }
    attachMediaListener()

    const cleanupMediaListener = () => {
      if (mediaQuery && activeHandler) {
        mediaQuery.removeEventListener('change', activeHandler)
      }
      mediaQuery = null
      activeHandler = null
    }

    // Reduced motion: one settled still (a long dt lands every particle on its home), redrawn when the
    // tone or colour changes (see the effect below), never animated.
    if (reduced) {
      draw(0, 120)
      redrawStill.current = () => draw(0, 120)
      return () => {
        redrawStill.current = null
        cleanupMediaListener()
      }
    }

    // Off-screen orbs (a scrolled card list) skip their frames.
    let onScreen = true
    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => { onScreen = entries.some((e) => e.isIntersecting) })
      : null
    io?.observe(cv)
    const unsubscribe = subscribeOrbTick((t, dt) => { if (onScreen) draw(t, dt) })
    return () => {
      unsubscribe()
      io?.disconnect()
      cleanupMediaListener()
    }
  }, [])

  // On size change, only resize the canvas and re-apply scale, keeping the renderer and particle state
  useEffect(() => {
    const cv = cvRef.current
    const cx = cv?.getContext('2d')
    if (!cv || !cx) return
    const dpr = Math.min(window.devicePixelRatio || 1, ORB_MAX_DPR)
    cv.width = Math.round(size * dpr)
    cv.height = Math.round(size * dpr)
    cx.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (prefersReduced()) {
      redrawStill.current?.()
    }
  }, [size])

  useEffect(() => { redrawStill.current?.() }, [tone, hue])

  return (
    <canvas
      ref={cvRef}
      className={className ? `sp-orb ${className}` : 'sp-orb'}
      style={{ width: size, height: size }}
      aria-hidden="true"
    />
  )
}
