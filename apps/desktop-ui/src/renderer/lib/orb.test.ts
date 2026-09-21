import { describe, expect, it } from 'vitest'
import {
  CORNER, DOCK_W, EASE, easeFor, fadeAlpha, drift, look, orbState, persistence, pointCount,
  sphere, step, target,
} from './orb'

describe('target', () => {
  it('parks her in the corner when engaged, at a flat size', () => {
    const t = target(1600, 900, true)
    expect(t).toEqual({ x: 1600 - CORNER.dx, y: CORNER.y, r: CORNER.r })
    // Chrome should not grow with the window: the same corner size at any width.
    expect(target(900, 600, true).r).toBe(CORNER.r)
  })

  it('centres her at home on a wide window', () => {
    const t = target(1600, 900, false)
    expect(t.x).toBe(800)
    expect(t.y).toBeCloseTo(900 * 0.47)
  })

  it('never lets the dock cover her on a narrow window', () => {
    // The regression this clamp exists for: at a plain 0.5 she would sit under
    // the dock, and a presence you cannot see is not a presence.
    const w = 900
    const t = target(w, 700, false)
    expect(t.x + t.r).toBeLessThanOrEqual(Math.max(w - DOCK_W, w * 0.5))
  })

  it('keeps her fully on screen even when clamped left', () => {
    const t = target(820, 640, false)
    expect(t.x - t.r).toBeGreaterThan(0)
  })
})

describe('step', () => {
  it('eases position and radius together', () => {
    const from = { x: 0, y: 0, r: 10 }
    const to = { x: 100, y: 200, r: 50 }
    const next = step(from, to, 0.5)
    expect(next).toEqual({ x: 50, y: 100, r: 30 })
  })

  it('converges without overshooting', () => {
    let pos = { x: 0, y: 0, r: 10 }
    const to = { x: 100, y: 100, r: 40 }
    for (let i = 0; i < 400; i++) pos = step(pos, to)
    expect(pos.x).toBeCloseTo(100, 3)
    expect(pos.r).toBeCloseTo(40, 3)
  })
})

describe('sphere', () => {
  it('puts every point on the unit sphere', () => {
    for (const [x, y, z] of sphere(200)) {
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 6)
    }
  })

  it('handles n = 1 without dividing by zero', () => {
    expect(sphere(1)).toEqual([[1, 0, 0]])
  })
})

describe('look', () => {
  it('treats a NaN amplitude as silence rather than vanishing', () => {
    // Math.max(0, Math.min(1, NaN)) is NaN, which would propagate into every
    // coordinate and draw nothing at all — she would simply disappear.
    const l = look('speaking', 10, NaN)
    expect(Number.isFinite(l.scale)).toBe(true)
    expect(Number.isFinite(l.alpha)).toBe(true)
  })

  it('clamps amplitude out of range', () => {
    expect(look('speaking', 10, 5).scale).toBe(look('speaking', 10, 1).scale)
    expect(look('speaking', 10, -3).scale).toBe(look('speaking', 10, 0).scale)
  })

  it('swells when speaking and tightens when listening', () => {
    // The opposite gesture, so the two states can never be confused.
    expect(look('speaking', 0, 0.8).scale).toBeGreaterThan(1)
    expect(look('listening', 0, 0.8).scale).toBeLessThan(1)
  })

  it('only ripples while speaking', () => {
    expect(look('speaking', 0, 0.5).wave).toBeGreaterThan(0)
    for (const s of ['idle', 'listening', 'working', 'waiting'] as const) {
      expect(look(s, 0, 0.5).wave).toBe(0)
    }
  })

  it('keeps alpha on screen for every state and amplitude', () => {
    for (const s of ['idle', 'listening', 'working', 'waiting', 'speaking'] as const) {
      for (const a of [0, 0.5, 1]) {
        const { alpha } = look(s, 37, a)
        expect(alpha).toBeGreaterThan(0)
        expect(alpha).toBeLessThanOrEqual(1)
      }
    }
  })

  it('never floors speaking alpha to invisible mid-sentence', () => {
    expect(look('speaking', 0, 0).alpha).toBeGreaterThan(0.8)
  })
})

describe('orbState', () => {
  it('lets a problem outrank everything — it is the only state that costs time', () => {
    expect(orbState('speaking', 3, true)).toBe('waiting')
  })

  it('puts her own speech above work in flight', () => {
    expect(orbState('speaking', 2, false)).toBe('speaking')
  })

  it('shows work when tools are running', () => {
    expect(orbState('listening', 1, false)).toBe('working')
  })

  it('treats connecting as work, not as rest', () => {
    expect(orbState('connecting', 0, false)).toBe('working')
  })

  it('shows listening for both listening and watching', () => {
    expect(orbState('listening', 0, false)).toBe('listening')
    expect(orbState('watching', 0, false)).toBe('listening')
  })

  it('rests only when disconnected and nothing is happening', () => {
    expect(orbState('disconnected', 0, false)).toBe('idle')
  })
})

describe('pointCount', () => {
  it('drops the cloud for reduced motion and for a weak machine', () => {
    expect(pointCount(true, 16)).toBe(500)
    expect(pointCount(false, 4)).toBe(600)
    expect(pointCount(false, 16)).toBe(1500)
  })
})

describe('drift', () => {
  it('scales with her radius, so the corner does not twitch', () => {
    const big = drift(100, 260)
    const small = drift(100, 54)
    expect(Math.abs(big.dx)).toBeGreaterThan(Math.abs(small.dx))
  })

  it('stays tiny — a held breath, not something to point at', () => {
    for (let t = 0; t < 2000; t += 7) {
      const { dx, dy } = drift(t, 200)
      expect(Math.abs(dx)).toBeLessThan(200 * 0.06)
      expect(Math.abs(dy)).toBeLessThan(200 * 0.06)
    }
  })
})

describe('persistence', () => {
  it('keeps the waiting pulse crisp and the speaking trail long', () => {
    expect(persistence('waiting')).toBeLessThan(persistence('idle'))
    expect(persistence('speaking')).toBeGreaterThan(persistence('idle'))
  })

  it('is a valid fade fraction for every state', () => {
    for (const s of ['idle', 'listening', 'working', 'waiting', 'speaking'] as const) {
      expect(persistence(s)).toBeGreaterThan(0)
      expect(persistence(s)).toBeLessThan(1)
    }
  })
})

describe('fadeAlpha', () => {
  it('matches the raw per-frame wash when exactly one 60Hz frame elapsed', () => {
    for (const st of ['idle', 'listening', 'working', 'waiting', 'speaking'] as const) {
      expect(fadeAlpha(st, 1)).toBeCloseTo(1 - persistence(st), 10)
    }
  })

  it('leaves the SAME trail after a given time whatever the frame rate', () => {
    // Two 60Hz frames must decay the wake exactly as far as one 30Hz frame:
    // that equality is the whole point of the correction.
    for (const st of ['idle', 'speaking'] as const) {
      const survives = (alpha: number) => 1 - alpha
      const twoAt60 = survives(fadeAlpha(st, 1)) ** 2
      const oneAt30 = survives(fadeAlpha(st, 2))
      expect(oneAt30).toBeCloseTo(twoAt60, 10)
    }
  })

  it('stays a valid alpha across plausible and stalled frame gaps', () => {
    for (const st of ['idle', 'listening', 'working', 'waiting', 'speaking'] as const) {
      for (const dt of [0.5, 1, 2, 4, 20]) {
        const a = fadeAlpha(st, dt)
        expect(a).toBeGreaterThan(0)
        expect(a).toBeLessThanOrEqual(1)
      }
    }
  })

  it('fades harder the longer the frame took', () => {
    expect(fadeAlpha('speaking', 2)).toBeGreaterThan(fadeAlpha('speaking', 1))
  })
})

describe('easeFor', () => {
  it('is the plain ease constant at one 60Hz frame', () => {
    expect(easeFor(1)).toBeCloseTo(EASE, 10)
  })

  it('glides the same distance per unit time at any frame rate', () => {
    // Remaining distance after two 60Hz steps === after one 30Hz step.
    const twoAt60 = (1 - easeFor(1)) ** 2
    const oneAt30 = 1 - easeFor(2)
    expect(oneAt30).toBeCloseTo(twoAt60, 10)
  })

  it('never overshoots the target, even after a long stall', () => {
    for (const dt of [0.5, 1, 2, 4, 60]) {
      expect(easeFor(dt)).toBeGreaterThan(0)
      expect(easeFor(dt)).toBeLessThanOrEqual(1)
    }
  })
})

