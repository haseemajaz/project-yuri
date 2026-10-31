import { useEffect, useRef } from 'react'
import { readOrbLive } from '../../lib/presence'
import { satellites, type Satellite } from '../../lib/satellites'
import { useBrainTasksStore } from '../../stores/brainTasks'
import { useRunDrawerStore } from '../../stores/runDrawer'
import { tetherActive } from '../../lib/team/tether'
import { ORB_MAX_DPR, FRAME_MS } from '../../lib/orb'
import { createOrbRenderer } from '../../lib/orb-render'
import { MINI_ORB_POINTS, MINI_ORB_POINTS_REDUCED, MINI_ORB_FPS, orbStateForTone, type RunTone } from '../../lib/specialist-orb'
import { stageLabel } from '../../lib/brain-progress'
import { useSpecialistsStore } from '../../stores/specialists'
import { useConnectionStore } from '../../stores/connection'
import { useUIStore } from '../../stores/ui'
import { isWindowVisible, onWindowVisibilityChange } from '../../lib/visibility'

const SVGNS = 'http://www.w3.org/2000/svg'

/**
 * Satellites overlay around Yuri's orb or Mochi avatar (spec §7.2).
 * Reads live orb position (--orb-live-x/-y/-r) from .stage and tasks/specialists,
 * rendering up to 6 orbiting specialist dots + an overflow dot via rAF.
 */
export default function Satellites() {
  const hostRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const dotsHostRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let animId: number
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    // Each satellite is a small orb drawn in this same loop (one loop for the lot), keyed by task id.
    const orbs = new Map<string, {
      draw: ReturnType<typeof createOrbRenderer>['draw']
      cx: CanvasRenderingContext2D
      cv: HTMLCanvasElement
      size: number
      lastTone?: RunTone
      lastHue?: string
      drawnOnce?: boolean
    }>()
    const dpr = Math.min(window.devicePixelRatio || 1, ORB_MAX_DPR)
    let lastDraw = 0

    const frame = (t: number) => {
      // Hidden: stop; the visibility listener starts exactly one loop again.
      if (!isWindowVisible()) return

      const host = hostRef.current
      const svg = svgRef.current
      const dotsHost = dotsHostRef.current
      if (!host || !svg || !dotsHost) {
        animId = requestAnimationFrame(frame)
        return
      }

      const stageEl = host.closest('.stage') as HTMLElement | null
      const orbLive = readOrbLive(stageEl)
      if (!orbLive) {
        animId = requestAnimationFrame(frame)
        return
      }

      const tasks = useBrainTasksStore.getState().tasks
      const specialists = useSpecialistsStore.getState().specialists
      const conn = useConnectionStore.getState()
      const speaking = conn.daemonState === 'speaking'
      const view = useUIStore.getState().view
      const corner = view !== 'home'

      const { dots, overflow } = satellites({
        tasks,
        specialists,
        orb: orbLive,
        t,
        speaking,
        reduced,
        corner,
      })

      // Update SVG dimensions
      const stageW = stageEl ? stageEl.clientWidth : 800
      const stageH = stageEl ? stageEl.clientHeight : 600
      svg.setAttribute('viewBox', `0 0 ${stageW} ${stageH}`)

      // Render tethers in SVG
      const activeKeys = new Set<string>()
      dots.forEach((dot) => {
        activeKeys.add(dot.id)
        let line = svg.querySelector(`[data-teth="${dot.id}"]`) as SVGLineElement | null
        if (!line) {
          line = document.createElementNS(SVGNS, 'line')
          line.setAttribute('data-teth', dot.id)
          line.setAttribute('aria-hidden', 'true')
          line.classList.add('sat-teth')
          svg.appendChild(line)
        }
        line.setAttribute('x1', String(Math.round(orbLive.x)))
        line.setAttribute('y1', String(Math.round(orbLive.y)))
        line.setAttribute('x2', String(Math.round(dot.x)))
        line.setAttribute('y2', String(Math.round(dot.y)))
        line.setAttribute('data-tone', dot.tone)

        // Only while Yuri is dealing with the run directly (handing over, deciding a request); hidden otherwise.
        const run = tasks.find((task) => task.taskId === dot.id)
        line.classList.toggle('sat-teth-on', !!run && tetherActive(run, useSpecialistsStore.getState().liveDecisions, Date.now()))
      })

      // Remove stale tethers
      Array.from(svg.querySelectorAll('.sat-teth')).forEach((el) => {
        const id = el.getAttribute('data-teth')
        if (id && !activeKeys.has(id)) {
          el.remove()
        }
      })

      // Throttle mini orb draws to MINI_ORB_FPS (30fps) with clock-based dtFrames
      const now = performance.now()
      const shouldDrawDynamic = now - lastDraw >= 1000 / MINI_ORB_FPS - 1
      const dtFrames = lastDraw ? Math.min((now - lastDraw) / FRAME_MS, 4) : 1
      if (shouldDrawDynamic && !reduced) {
        lastDraw = now
      }

      // Render satellite dots
      dots.forEach((dot) => {
        const run = tasks.find((task) => task.taskId === dot.id)
        const stage = run ? stageLabel(run) : dot.tone
        const label = `${dot.title} · ${stage}`

        let btn = dotsHost.querySelector(`[data-sat="${dot.id}"]`) as HTMLButtonElement | null
        if (!btn) {
          btn = document.createElement('button')
          btn.type = 'button'
          btn.setAttribute('data-sat', dot.id)
          btn.classList.add('sat')
          btn.onclick = () => {
            useRunDrawerStore.getState().open(dot.id)
          }
          btn.setAttribute('aria-label', label)
          const cv = document.createElement('canvas')
          cv.className = 'sat-orb'
          cv.setAttribute('aria-hidden', 'true')
          btn.appendChild(cv)
          const cx = cv.getContext('2d')
          if (cx) orbs.set(dot.id, { draw: createOrbRenderer(reduced ? MINI_ORB_POINTS_REDUCED : MINI_ORB_POINTS).draw, cx, cv, size: 0 })
          dotsHost.appendChild(btn)
        } else {
          btn.setAttribute('aria-label', label)
        }

        // The size follows her radius (she shrinks while runs are out, the window resizes): resize the button
        // and its canvas only when it actually changed, since a canvas resize clears it.
        const orb = orbs.get(dot.id)
        let sizeChanged = false
        if (orb && orb.size !== dot.size) {
          orb.size = dot.size
          orb.cv.width = Math.round(dot.size * dpr)
          orb.cv.height = Math.round(dot.size * dpr)
          orb.cx.setTransform(dpr, 0, 0, dpr, 0, 0)
          btn.style.setProperty('--sat-size', `${dot.size}px`)
          sizeChanged = true
        }

        if (orb) {
          if (reduced) {
            const propsChanged = sizeChanged || orb.lastTone !== dot.tone || orb.lastHue !== dot.hue || !orb.drawnOnce
            if (propsChanged) {
              orb.cx.clearRect(0, 0, dot.size, dot.size)
              orb.draw(orb.cx, {
                x: dot.size / 2, y: dot.size / 2, r: dot.size * 0.4,
                state: orbStateForTone(dot.tone), amp: 0, t: 0, dtFrames: 120,
                muted: false, hue: dot.hue,
              })
              orb.lastTone = dot.tone
              orb.lastHue = dot.hue
              orb.drawnOnce = true
            }
          } else if (shouldDrawDynamic || sizeChanged) {
            orb.cx.clearRect(0, 0, dot.size, dot.size)
            orb.draw(orb.cx, {
              x: dot.size / 2, y: dot.size / 2, r: dot.size * 0.4,
              state: orbStateForTone(dot.tone), amp: 0, t: t / FRAME_MS, dtFrames,
              muted: false, hue: dot.hue,
            })
          }
        }

        btn.style.left = `${Math.round(dot.x)}px`
        btn.style.top = `${Math.round(dot.y)}px`
        btn.setAttribute('data-tone', dot.tone)
        btn.title = dot.title

        const isPulse = Date.now() - dot.pulseAt < 600
        btn.classList.toggle('pulse', isPulse)
      })

      // Overflow dot (+N)
      let ofBtn = dotsHost.querySelector('[data-sat="overflow"]') as HTMLButtonElement | null
      if (overflow > 0 && dots.length > 0) {
        if (!ofBtn) {
          ofBtn = document.createElement('button')
          ofBtn.type = 'button'
          ofBtn.setAttribute('data-sat', 'overflow')
          ofBtn.classList.add('sat', 'sat-overflow')
          ofBtn.onclick = () => {
            useUIStore.getState().setView('team')
          }
          dotsHost.appendChild(ofBtn)
        }
        const lastDot = dots[dots.length - 1]
        // Place near the last dot or offset slightly
        ofBtn.style.left = `${Math.round(lastDot.x + 22)}px`
        ofBtn.style.top = `${Math.round(lastDot.y)}px`
        ofBtn.title = `${overflow} more running tasks`
        ofBtn.setAttribute('aria-label', `${overflow} more running tasks`)
        ofBtn.textContent = `+${overflow}`
      } else if (ofBtn) {
        ofBtn.remove()
      }

      // Remove stale dots
      Array.from(dotsHost.querySelectorAll('.sat')).forEach((el) => {
        const id = el.getAttribute('data-sat')
        if (id && id !== 'overflow' && !activeKeys.has(id)) {
          el.remove()
          orbs.delete(id)
        }
      })

      animId = requestAnimationFrame(frame)
    }

    animId = requestAnimationFrame(frame)

    const unsubVis = onWindowVisibilityChange((visible) => {
      cancelAnimationFrame(animId)
      lastDraw = 0
      if (visible) animId = requestAnimationFrame(frame)
    })

    return () => {
      cancelAnimationFrame(animId)
      unsubVis()
    }
  }, [])

  return (
    <div ref={hostRef} className="satellites-overlay">
      <svg ref={svgRef} className="satellites-svg" aria-hidden="true" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
      <div ref={dotsHostRef} className="satellites-dots" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} />
    </div>
  )
}
