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

  useEffect(() => {
    const cv = cvRef.current
    const cx = cv?.getContext('2d')
    if (!cv || !cx) return
    const reduced = prefersReduced()
    const orb = createOrbRenderer(reduced ? MINI_ORB_POINTS_REDUCED : MINI_ORB_POINTS)
    const dpr = Math.min(window.devicePixelRatio || 1, ORB_MAX_DPR)
    cv.width = Math.round(size * dpr)
    cv.height = Math.round(size * dpr)
    cx.setTransform(dpr, 0, 0, dpr, 0, 0)

    const draw = (t: number, dtFrames: number) => {
      cx.clearRect(0, 0, size, size)
      orb.draw(cx, {
        x: size / 2, y: size / 2, r: size * 0.4,
        state: orbStateForTone(live.current.tone), amp: 0, t, dtFrames, muted: false, hue: live.current.hue,
      })
    }

    // Reduced motion: one settled still (a long dt lands every particle on its home), redrawn when the
    // tone or colour changes (see the effect below), never animated.
    if (reduced) {
      draw(0, 120)
      redrawStill.current = () => draw(0, 120)
      return () => { redrawStill.current = null }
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
