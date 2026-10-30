import { useEffect, useRef } from 'react'
import { readOrbLive } from '../../lib/presence'
import { satellites, type Satellite } from '../../lib/satellites'
import { useBrainTasksStore } from '../../stores/brainTasks'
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

  // Track previous pulse timestamps for tethers / dots
  const prevPulsesRef = useRef<Record<string, number>>({})

  useEffect(() => {
    let animId: number
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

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
          line.classList.add('sat-teth')
          svg.appendChild(line)
        }
        line.setAttribute('x1', String(Math.round(orbLive.x)))
        line.setAttribute('y1', String(Math.round(orbLive.y)))
        line.setAttribute('x2', String(Math.round(dot.x)))
        line.setAttribute('y2', String(Math.round(dot.y)))
        line.setAttribute('data-tone', dot.tone)

        // Pulse tether if step updated recently (< 600 ms)
        const isPulse = Date.now() - dot.pulseAt < 600
        line.classList.toggle('pulse', isPulse)
      })

      // Remove stale tethers
      Array.from(svg.querySelectorAll('.sat-teth')).forEach((el) => {
        const id = el.getAttribute('data-teth')
        if (id && !activeKeys.has(id)) {
          el.remove()
        }
      })

      // Render satellite dots
      dots.forEach((dot) => {
        let btn = dotsHost.querySelector(`[data-sat="${dot.id}"]`) as HTMLButtonElement | null
        if (!btn) {
          btn = document.createElement('button')
          btn.type = 'button'
          btn.setAttribute('data-sat', dot.id)
          btn.classList.add('sat')
          btn.onclick = () => {
            useUIStore.getState().setView('team')
            useSpecialistsStore.getState().selectTask(dot.id)
          }
          dotsHost.appendChild(btn)
        }

        btn.style.left = `${Math.round(dot.x)}px`
        btn.style.top = `${Math.round(dot.y)}px`
        btn.setAttribute('data-tone', dot.tone)
        btn.title = dot.title
        btn.textContent = dot.initials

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
        ofBtn.textContent = `+${overflow}`
      } else if (ofBtn) {
        ofBtn.remove()
      }

      // Remove stale dots
      Array.from(dotsHost.querySelectorAll('.sat')).forEach((el) => {
        const id = el.getAttribute('data-sat')
        if (id && id !== 'overflow' && !activeKeys.has(id)) {
          el.remove()
        }
      })

      animId = requestAnimationFrame(frame)
    }

    animId = requestAnimationFrame(frame)

    const unsubVis = onWindowVisibilityChange((visible) => {
      cancelAnimationFrame(animId)
      if (visible) animId = requestAnimationFrame(frame)
    })

    return () => {
      cancelAnimationFrame(animId)
      unsubVis()
    }
  }, [])

  return (
    <div ref={hostRef} className="satellites-overlay" aria-hidden="true">
      <svg ref={svgRef} className="satellites-svg" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
      <div ref={dotsHostRef} className="satellites-dots" style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }} />
    </div>
  )
}
