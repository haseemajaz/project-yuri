import { describe, expect, it } from 'vitest'
import {
  CORNER, DOCK_W, EASE, HOME_COMPACT_BELOW, homeInset, easeFor, fadeAlpha, drift, look, orbState, persistence, pointCount,
  seeds, shapePoint, sphere, step, target, rng,
  ORB_HUE, ORB_HUE_SPEAKING, ORB_HUE_THINKING, RIBBONS,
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

describe('target with the home dashboard', () => {
  it('rests her in the span between the card column and the dock', () => {
    const t = target(1384, 900, false, true)
    expect(t.x).toBe(635)
    expect(t.r).toBe(198)
    expect(t.y).toBeCloseTo(900 * 0.42)
  })

  it('narrows the card column below the compact breakpoint', () => {
    expect(homeInset(1144)).toBe(322)
    expect(homeInset(HOME_COMPACT_BELOW)).toBe(354)
  })

  it('still yields to the corner when engaged', () => {
    expect(target(1384, 900, true, true)).toEqual(target(1384, 900, true))
  })

  it('leaves the plain target alone when the dashboard is off', () => {
    expect(target(1384, 900, false, false)).toEqual(target(1384, 900, false))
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

  it('only deforms while speaking', () => {
    expect(look('speaking', 0, 0.5).deform).toBeGreaterThan(0)
    for (const s of ['idle', 'listening', 'working', 'waiting'] as const) {
      expect(look(s, 0, 0.5).deform).toBe(0)
    }
  })

  it('gives listening, thinking and speaking each their own form and colour', () => {
    const l = look('listening', 0), w = look('working', 0), s = look('speaking', 0)
    expect([l.shape, w.shape, s.shape]).toEqual(['sphere', 'ribbons', 'blob'])
    expect(new Set([l.hue, w.hue, s.hue]).size).toBe(3)
    expect([l.hue, w.hue, s.hue]).toEqual([ORB_HUE, ORB_HUE_THINKING, ORB_HUE_SPEAKING])
  })

  it('heaves harder the louder she speaks', () => {
    expect(look('speaking', 0, 1).deform).toBeGreaterThan(look('speaking', 0, 0).deform)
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
    expect(pointCount(true, 16)).toBeLessThan(pointCount(false, 4))
    expect(pointCount(false, 4)).toBeLessThan(pointCount(false, 16))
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


describe('rng', () => {
  it('is deterministic for a seed and stays in [0, 1)', () => {
    const a = rng(7), b = rng(7)
    for (let i = 0; i < 500; i++) {
      const v = a()
      expect(v).toBe(b())
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThan(1)
    }
  })
})

describe('seeds', () => {
  it('gives every particle a valid ribbon and a shell inside the sphere', () => {
    for (const p of seeds(800)) {
      expect(p.rib).toBeGreaterThanOrEqual(0)
      expect(p.rib).toBeLessThan(RIBBONS.length)
      expect(Math.abs(p.v)).toBeLessThanOrEqual(1)
      expect(p.fuzz).toBeLessThan(0.05)
      expect(p.fuzz).toBeGreaterThan(-0.25)
    }
  })

  it('is the same cloud on every mount', () => {
    expect(seeds(50)).toEqual(seeds(50))
  })
})

describe('shapePoint', () => {
  const ps = seeds(600)
  const out = new Float32Array(3)
  const at = (shape: 'sphere' | 'ribbons' | 'blob', t: number, deform = 0) =>
    ps.map((p) => { shapePoint(shape, p, t, deform, out); return [out[0], out[1], out[2]] })

  it('keeps every shape finite and within her footprint', () => {
    for (const shape of ['sphere', 'ribbons', 'blob'] as const) {
      for (const t of [0, 123.4, 9999]) {
        for (const [x, y, z] of at(shape, t, 0.2)) {
          for (const v of [x, y, z]) expect(Number.isFinite(v)).toBe(true)
          expect(Math.hypot(x, y, z)).toBeLessThan(1.6)
        }
      }
    }
  })

  it('makes the sphere a shell of dust near the surface', () => {
    for (const [x, y, z] of at('sphere', 50)) {
      const r = Math.hypot(x, y, z)
      expect(r).toBeGreaterThan(0.75)
      expect(r).toBeLessThan(1.06)
    }
  })

  it('makes the blob a perfect sphere skin only when not deforming', () => {
    const still = at('blob', 50, 0).map(([x, y, z]) => Math.hypot(x, y, z))
    const heaving = at('blob', 50, 0.2).map(([x, y, z]) => Math.hypot(x, y, z))
    const spread = (rs: number[]) => Math.max(...rs) - Math.min(...rs)
    expect(spread(heaving)).toBeGreaterThan(spread(still) * 2)
  })

  it('streams the ribbons over time', () => {
    const a = at('ribbons', 0), b = at('ribbons', 60)
    const moved = a.filter((p, i) => Math.hypot(p[0] - b[i][0], p[1] - b[i][1], p[2] - b[i][2]) > 0.01)
    expect(moved.length).toBeGreaterThan(a.length * 0.9)
  })

  it('lays the ribbon tangle out wider than it is tall', () => {
    const pts = at('ribbons', 10)
    const span = (k: number) => Math.max(...pts.map((p) => p[k])) - Math.min(...pts.map((p) => p[k]))
    expect(span(0)).toBeGreaterThan(span(1))
  })

  it('draws in while her runs are out, except in the corner', () => {
    expect(target(1384, 900, false, true, 2).r).toBeLessThan(target(1384, 900, false, true, 0).r)
    expect(target(1384, 900, true, true, 2)).toEqual(target(1384, 900, true, true, 0))
  })
})
